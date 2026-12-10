// In-frame HUD: drawn with canvas 2D into an ink layer and a darkening layer, then composited into the
// HDR image (before bloom and grain), so it behaves like light in the scene.
//
//   const hud = new HudLayer( { width, height, dpr } );   // after GPU.init
//   hud.draw( state );                                     // every frame, cheap when nothing changed
//   const view = hud.composite( encoder, hdrView );        // rgba16float view to feed the post chain
//
// state = { mode, hidden, tags: [ { x, y, r, name, sub, selected, dim } ] ( explore, and the ship views when labels are on ),
//           ship: { speedC, radiusM, rHorizon, rPhoton, rIsco, thrust, shipClock, outsideClock,
//                   nearest: { name, dist } | null, bearingDeg, course?: { name, bearingDeg }, tide?: { tau, stretchNose, noseAheadM, tideGPerM, toSingularityS } | null, warn: 'none' | 'photon' | 'horizon', forecast?: 'free' | 'afterburner' | 'none' ( escape forecast, only inside 15 M ), fpm?: { x, y }, cockpit?: true: only the reticle and the course cue, no shade } }
// Coordinates are CSS pixels. resize( width, height, dpr ) sets the canvas size to width * dpr.
import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { RenderTarget, StorageBuffer, Texture } from '../engine/gpu/Texture.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { formatTod, formatRatio } from '../flight/earthClock.js';
import { TagLayer, TAG_WGSL } from './TagLayer.js';
import { LinePass } from '../nav/LinePass.js';
import { NavBall } from '../nav/NavBall.js';

const INK = [ 246, 243, 236 ];
const DANGER = [ 255, 74, 61 ];
const AMBER = [ 224, 160, 64 ];
const rgba = ( c, a ) => ( { css: `rgba(${ c[ 0 ] },${ c[ 1 ] },${ c[ 2 ] },${ a })`, a } );
const LBL_FONT = ( s ) => `400 ${ 10.5 * s }px 'Michroma', sans-serif`;
const MID_FONT = ( s ) => `300 ${ 15 * s }px 'Martian Mono', monospace`;
const BIG_FONT = ( s ) => `300 ${ 30 * s }px 'Martian Mono', monospace`;
const UNIT_FONT = ( s ) => `400 ${ 16 * s }px 'Barlow', sans-serif`;

const DRAW_MS = 125; // the ink layer is redrawn at most this often ( 8 Hz ) unless something jumps
const SHADE_MS = 800; // the blurred underlay is rebuilt at most this often
const NOTAGS = [];
const SNAP_PX = 24; // a tag that moved this far redraws at once ( a whip pan )

// Display list: built each frame, rendered twice (ink, then black underlay)
class Rec {

	constructor( mctx ) {

		this.ops = [];
		this.rects = []; // [ name, x0, y0, x1, y1 ] in CSS px: the text and the tapes of this pass ( HudLayer.rects )
		this.m = mctx;

	}

	// a named area the pass occupies that is not text ( a tape )
	area( name, x0, y0, x1, y1 ) {

		this.rects.push( [ name, x0, y0, x1, y1 ] );

	}

	line( pts, col, lw = 1, dash = null ) {

		this.ops.push( { k: 'line', pts, col, lw, dash } );

	}

	poly( pts, col ) {

		this.ops.push( { k: 'poly', pts, col } );

	}

	circle( x, y, r, col, lw = 1, fill = null ) {

		this.ops.push( { k: 'circle', x, y, r, col, lw, fill } );

	}

	// the measured width of a text line, the same arithmetic as text()
	width( runs ) {

		let w = 0;
		for ( const r of runs ) { this.m.font = r.font; this.m.letterSpacing = ( r.ls || 0 ) + 'px'; w += this.m.measureText( r.s ).width; }
		return w;

	}

	// runs: [ { s, font, col, ls } ]; align 'left' | 'center' | 'right'; y is the middle of the line
	text( runs, x, y, align = 'left' ) {

		let w = 0;
		for ( const r of runs ) {

			this.m.font = r.font;
			this.m.letterSpacing = ( r.ls || 0 ) + 'px';
			r.w = this.m.measureText( r.s ).width;
			w += r.w;

		}

		let cx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
		for ( const r of runs ) { r.x = cx; cx += r.w; }
		this.ops.push( { k: 'text', runs, y } );
		const px = Math.max( ...runs.map( ( r ) => parseFloat( /([\d.]+)px/.exec( r.font )[ 1 ] ) ) );
		this.rects.push( [ runs.map( ( r ) => r.s ).join( '' ), runs[ 0 ].x, y - 0.6 * px, cx, y + 0.6 * px ] );

	}

}

const SHADER = TAG_WGSL + /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let uv = in.uv;
	let hdr = textureSampleLevel( hudIn, smpLinearClamp, uv, 0.0 );
	let sh = textureSampleLevel( hudShade, smpLinearClamp, uv, 0.0 ).a;
	let px = vec2f( 0.6, 0.0 ) / vec2f( textureDimensions( hudLight ) );
	let lc = textureSampleLevel( hudLight, smpLinearClamp, uv, 0.0 );
	let lr = textureSampleLevel( hudLight, smpLinearClamp, uv - px, 0.0 );
	let lb = textureSampleLevel( hudLight, smpLinearClamp, uv + px, 0.0 );
	let gain = clamp( 1.0 / max( hudExp[ 0 ], 1e-4 ), 1.0, 12.0 );
	var boost = 1.0;
	if ( lc.r > 0.9 && lc.g < 0.4 ) { boost = hud.redBoost; }
	var add = vec3f( lr.r * lr.a, lc.g * lc.a, lb.b * lb.a ) * hud.k * boost * gain;
	var shade = sh;
	if ( tagData[ 0 ].x > 0.5 ) {
		let tg = tagEval( uv * tagData[ 0 ].yz );
		add += tg.ink * hud.k * gain;
		shade = 1.0 - ( 1.0 - shade ) * ( 1.0 - tg.sh );
	}
	return vec4f( hdr.rgb * ( 1.0 - shade * hud.shadeAmt ) + add, hdr.a );
}
`;

export class HudLayer {

	// exposure: the post chain's adapted-exposure buffer; the ink is scaled by its inverse so it stays readable when a bright disk pulls the exposure down
	constructor( { width = 1280, height = 720, dpr = 1, exposure = null } = {} ) {

		this.width = width;
		this.height = height;
		this.dpr = dpr;
		this.hidden = false;
		this.hull = null; // [ x0, y0, x1, y1 ] CSS px, set by orbital navigation while the ball is up in the chase view: the craft on screen
		this.keepOut = null; // the same, for the keys legend: the tapes and readouts stay clear of it
		this._rects = [];
		this._sig = null; // mode of what is drawn ( null: redraw everything )
		this._lastDraw = 0;
		this._lastShade = 0;
		this._lastShipKey = null;
		this._shadeKeyLast = null;
		this._shadePending = false;
		this._ops = null;
		this._lt = []; // the tags as last drawn, rounded ( pooled )
		this._ltN = 0;
		this._lc = null;
		this._drawn = false; // something is in the layers
		this.reduced = typeof matchMedia === 'function' && matchMedia( '(prefers-reduced-motion: reduce)' ).matches;

		const mk = () => typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas( 1, 1 ) : document.createElement( 'canvas' );
		this.light = mk();
		this.shadeRaw = mk();
		this.shade = mk();
		this.lctx = this.light.getContext( '2d' );
		this.rctx = this.shadeRaw.getContext( '2d' );
		this.sctx = this.shade.getContext( '2d' );
		this.sctx.filter = 'blur(1px)';
		this.hasFilter = this.sctx.filter === 'blur(1px)';
		this.sctx.filter = 'none';
		this.rec = new Rec( this.lctx );
		this.tagLayer = new TagLayer( { width, height, dpr } ); // the planet tags: drawn on the GPU every frame
		this.exposure = exposure || new StorageBuffer( { label: 'hud exposure', count: 1, type: 'f32', data: new Float32Array( [ 1 ] ) } );

		// orbital navigation: the predicted path and orbits ( world space, rewritten when a prediction arrives ), the markers ( screen space, per frame ) and the attitude ball
		this.navLines = new LinePass( { capacity: 8192, exposure: this.exposure, label: 'nav path' } );
		this.navMarks = new LinePass( { capacity: 3072, exposure: this.exposure, label: 'nav marks' } );
		this.navBall = new NavBall( { exposure: this.exposure } );

		const pw = Math.max( 1, Math.round( width * dpr ) ), ph = Math.max( 1, Math.round( height * dpr ) );
		const usage = [ 'sample', 'copyDst', 'render' ];
		this.lightTex = new Texture( { label: 'hud light', width: pw, height: ph, format: 'rgba8unorm', usage } );
		this.shadeTex = new Texture( { label: 'hud shade', width: pw, height: ph, format: 'rgba8unorm', usage } );
		this.target = new RenderTarget( pw, ph, { colors: [ 'rgba16float' ], label: 'hud composite' } );
		this.lightTex.getGPU(); this.shadeTex.getGPU(); this.target.texture.getGPU();

		this.uniforms = new UniformBlock( 'HudParams', {
			k: [ 'f32', 1.6 ], // ink gain over the HDR scene
			shadeAmt: [ 'f32', 0.85 ], // darkening under the shade layer
			redBoost: [ 'f32', 1.5 ], // danger red lands at k * redBoost = 2.4
			pad: [ 'f32', 0 ],
		}, { label: 'hud' } );
		this.params = this.uniforms.fields;

		// the input is handed in as a view each frame: a stand-in Texture carries it into the bind group
		this._in = {
			isTexture: true, label: 'hud input', defaultViewDimension: '2d', sampleType: 'float', sampleCount: 1, isDepth: false, format: 'rgba16float',
			version: 0, _v: null, getGPU() { return this._v; }, view() { return this._v; }, wgslType() { return 'texture_2d<f32>'; },
		};
		this.pass = new FullscreenPass( {
			label: 'hud composite', colorFormats: [ 'rgba16float' ],
			bindings: { hud: { uniform: this.uniforms }, hudIn: { texture: this._in }, hudLight: { texture: () => this.lightTex }, hudShade: { texture: () => this.shadeTex }, hudExp: { storage: this.exposure, access: 'read' },
				tagData: { storage: this.tagLayer.buffer, access: 'read' }, tagInk: { texture: () => this.tagLayer.atlasInk }, tagShade: { texture: () => this.tagLayer.atlasShade } },
			code: SHADER,
		} );

		this._setCanvasSize( pw, ph );
		if ( document.fonts && document.fonts.load ) {

			this.fontsReady = Promise.all( [ "600 13px 'Barlow'", "400 13px 'Barlow'", "300 15px 'Martian Mono'", "400 11px 'Martian Mono'", "400 10px 'Michroma'" ].map( ( f ) => document.fonts.load( f ) ) )
				.then( () => { this._sig = null; } ).catch( () => {} );

		} else this.fontsReady = Promise.resolve();

	}

	_setCanvasSize( pw, ph ) {

		for ( const c of [ this.light, this.shadeRaw, this.shade ] ) { c.width = pw; c.height = ph; }

	}

	resize( width, height, dpr = this.dpr ) {

		this.width = width; this.height = height; this.dpr = dpr;
		const pw = Math.max( 1, Math.round( width * dpr ) ), ph = Math.max( 1, Math.round( height * dpr ) );
		this._setCanvasSize( pw, ph );
		this.tagLayer.resize( width, height, dpr );
		this.lightTex.resize( pw, ph );
		this.shadeTex.resize( pw, ph );
		this.target.setSize( pw, ph );
		this._sig = null;

	}

	// ------------------------------------------------------------------ drawing

	// Redraws are gated so a steady flight does not rasterise and upload two full-screen canvases every frame:
	//  ship HUD: at most every DRAW_MS, and only when a displayed (rounded) value changed
	//  explore tags: when anything but a position changed, or a tag moved a whole CSS px (at most every DRAW_MS unless it moved
	//    SNAP_PX or more, so a fast whip pan keeps the labels on their bodies)
	// The blurred shade (the dark underlay) is rebuilt and uploaded only when the layout changed, at most every SHADE_MS.
	draw( state ) {

		const wantHidden = !! ( state.hidden || this.hidden );
		const ship = state.mode === 'ship' && state.ship;
		// the tags go to the GPU layer every frame ( the layers below carry the rest of the HUD at their own pace )
		this.tagLayer.update( wantHidden || ship || state.mode === 'explore' ? state.tags || [] : NOTAGS );
		state = { ...state, tags: NOTAGS };
		const now = typeof performance !== 'undefined' ? performance.now() : 0;
		const cockpit = !! ( ship && state.ship.cockpit );
		const modeSig = wantHidden ? 'hidden' : cockpit ? 'cockpit' : ship ? 'ship' : state.mode;
		this.params.shadeAmt.value = cockpit ? 0 : 0.85; // no dark underlay over the cockpit's screens
		let shipKey = null;
		const exact = !! state.exact; // driven by hand ( tests, captures ): every call draws what it is given, nothing is held back
		if ( this._sig === modeSig ) {

			let go = false;
			if ( wantHidden ) {

				// interface hidden: only the planet labels ( key L ) can be on screen
				const d = this._tagDelta( state.tags || [], null );
				go = exact || d >= SNAP_PX || ( d !== 0 && now - this._lastDraw >= DRAW_MS );

			} else if ( exact ) { go = true; if ( ship ) shipKey = this._shipKey( state.ship, now / 1000 ); }
			else if ( ship ) {

				const d = this._tagDelta( state.tags || [], null );
				const tagGo = d >= SNAP_PX || ( d !== 0 && now - this._lastDraw >= DRAW_MS );
				if ( now - this._lastDraw >= DRAW_MS ) {

					shipKey = this._shipKey( state.ship, now / 1000 );
					go = tagGo || shipKey !== this._lastShipKey;

				} else go = tagGo;

			} else if ( state.mode === 'explore' ) {

				const d = this._tagDelta( state.tags || [], state.chevron );
				go = d >= SNAP_PX || ( d !== 0 && now - this._lastDraw >= DRAW_MS ); // a tag appearing or a selection change waits at most DRAW_MS

			}

			if ( ! go ) { this._flushShade( now ); return; }

		} else {

			this._shadeKeyLast = null; // a mode change, resize or font load: everything is rebuilt
			if ( ship ) shipKey = this._shipKey( state.ship, now / 1000 );

		}

		this._sig = modeSig;
		this._lastDraw = now;
		if ( ship && shipKey === null ) shipKey = this._shipKey( state.ship, now / 1000 );
		this._lastShipKey = shipKey;
		const t = now / 1000;
		const rec = this.rec;
		rec.ops = [];
		rec.rects = [];
		if ( wantHidden ) { this._tags( rec, state.tags || [] ); this._tagSnapshot( state.tags || [], null ); } else {

			if ( state.mode === 'explore' ) { this._tags( rec, state.tags || [] ); if ( state.chevron ) this._chevron( rec, state.chevron ); this._tagSnapshot( state.tags || [], state.chevron ); }
			else if ( ship ) { this._tags( rec, state.tags || [] ); this._tagSnapshot( state.tags || [], null ); this._ship( rec, state.ship, t ); }

		}

		if ( ! rec.ops.length && ! this._drawn ) return;
		this._ops = rec.ops;
		this._rects = rec.rects;
		this._renderLight( rec.ops );
		this._drawn = rec.ops.length > 0;
		this._drawnHidden = wantHidden; // only labels in the layers: they may composite while the interface is hidden
		this.empty = ! this._drawn;
		const shade = this._shadeDue( now, exact );
		if ( shade ) this._renderShade( rec.ops );
		this._upload( true, shade );

	}

	// the shade follows a layout change, but not more often than SHADE_MS; a change held back is applied once the time is up, even when
	// nothing else is drawn by then
	_shadeDue( now, immediate ) {

		const key = this._shadeKeyOf( this._ops || [] );
		if ( key === this._shadeKeyLast ) { this._shadePending = false; return false; }
		if ( ! immediate && this._shadeKeyLast !== null && now - this._lastShade < SHADE_MS ) { this._shadePending = true; return false; }
		this._shadeKeyLast = key;
		this._shadePending = false;
		this._lastShade = now;
		return true;

	}

	_flushShade( now ) {

		if ( ! this._shadePending || now - this._lastShade < SHADE_MS || ! this._ops ) return;
		if ( ! this._shadeDue( now, false ) ) return;
		this._renderShade( this._ops );
		this._upload( false, true );

	}

	// layout of the display list: kinds and geometry on a coarse grid, text by its position and measured width and not its characters
	_shadeKeyOf( ops ) {

		let k = '';
		for ( const op of ops ) {

			if ( op.k === 'text' ) { k += 't' + Math.round( op.y / 4 ); for ( const r of op.runs ) k += ',' + Math.round( r.x / 8 ) + ':' + Math.round( r.w / 8 ); }
			else if ( op.k === 'circle' ) k += 'c' + Math.round( op.x / 4 ) + ',' + Math.round( op.y / 4 ) + ',' + Math.round( op.r );
			else { k += op.k[ 0 ]; for ( const q of op.pts ) k += Math.round( q[ 0 ] / 4 ) + ',' + Math.round( q[ 1 ] / 4 ) + ' '; }
			k += ';';

		}

		return k;

	}

	// the text and tape rects ( [ name, x0, y0, x1, y1 ], CSS px ) of the last ship HUD pass; the layout tests read them
	rects() {

		return this._rects;

	}

	// what the ship HUD shows, as displayed ( rounded the way the readouts and tapes round it )
	_shipKey( sh, t ) {

		const f = sh.fpm;
		const pulse = sh.warn === 'photon' && ! this.reduced ? Math.round( t * 8 ) : 0;
		if ( sh.cockpit ) return 'c|' + ( sh.forecast || '' ) + '|' + ( sh.course ? sh.course.name + Math.round( ( sh.course.bearingDeg || 0 ) * 4 ) : '' );
		return [
			( sh.speedC || 0 ).toFixed( 3 ), ( sh.radiusM || 0 ).toFixed( 2 ), sh.rIsco.toFixed( 2 ), sh.rPhoton.toFixed( 2 ), sh.rHorizon.toFixed( 2 ),
			Math.round( ( sh.thrust || 0 ) * 100 ), formatTod( sh.shipClock ), formatTod( sh.outsideClock ), formatRatio( sh.earthRatio ),
			sh.nearest ? sh.nearest.name + sh.nearest.dist.toFixed( 1 ) : '', Math.round( ( sh.bearingDeg || 0 ) * 4 ),
			sh.tide ? sh.tide.tau.toFixed( 1 ) + sh.tide.stretchNose.toFixed( 1 ) + Math.round( sh.tide.noseAheadM ) + sh.tide.toSingularityS.toFixed( 1 ) : '',
			sh.course ? sh.course.name + Math.round( ( sh.course.bearingDeg || 0 ) * 4 ) : '',
			f ? Math.round( f.x ) + ',' + Math.round( f.y ) : '', sh.warn, pulse, sh.forecast || '',
			this.hull ? this.hull.map( Math.round ).join( ',' ) : '', this.keepOut ? this.keepOut.map( Math.round ).join( ',' ) : '',
		].join( '|' );

	}

	// 0: nothing differs; -1: something other than a position ( a tag added or removed, a label, selection, size, the chevron's text );
	// otherwise the largest move of a tag in whole CSS px
	_tagDelta( tags, chev ) {

		const L = this._lt;
		if ( tags.length !== this._ltN || ( !! chev ) !== ( !! this._lc ) ) return - 1;
		let disp = 0;
		for ( let i = 0; i < tags.length; i ++ ) {

			const t = tags[ i ], q = L[ i ];
			if ( t.name !== q.name || t.sub !== q.sub || !! t.selected !== q.selected || !! t.dim !== q.dim || ( t.dir || 0 ) !== q.dir || ( t.dy || 0 ) !== q.dy ) return - 1;
			const dx = Math.abs( Math.round( t.x ) - q.x ), dy = Math.abs( Math.round( t.y ) - q.y );
			if ( dx > disp ) disp = dx;
			if ( dy > disp ) disp = dy;
			if ( Math.round( Math.min( 40, Math.max( 5, t.r || 9 ) ) ) !== q.r ) disp = Math.max( disp, 1 ); // the ring grows with the body: a move, not a layout change

		}

		if ( chev ) {

			const c = this._lc;
			if ( chev.name !== c.name || chev.side !== c.side ) return - 1;
			const dx = Math.abs( Math.round( chev.x ) - c.x ), dy = Math.abs( Math.round( chev.y ) - c.y );
			disp = Math.max( disp, dx, dy, Math.abs( Math.round( chev.ax * 20 ) - c.ax ) + Math.abs( Math.round( chev.ay * 20 ) - c.ay ) > 0 ? 1 : 0 );

		}

		return disp;

	}

	_tagSnapshot( tags, chev ) {

		const L = this._lt;
		this._ltN = tags.length;
		for ( let i = 0; i < tags.length; i ++ ) {

			const t = tags[ i ];
			const q = L[ i ] || ( L[ i ] = {} );
			q.name = t.name; q.sub = t.sub; q.selected = !! t.selected; q.dim = !! t.dim; q.dir = t.dir || 0; q.dy = t.dy || 0; q.r = Math.round( Math.min( 40, Math.max( 5, t.r || 9 ) ) );
			q.x = Math.round( t.x ); q.y = Math.round( t.y );

		}

		if ( chev ) {

			const c = this._lc || ( this._lc = {} );
			c.name = chev.name; c.side = chev.side; c.x = Math.round( chev.x ); c.y = Math.round( chev.y ); c.ax = Math.round( chev.ax * 20 ); c.ay = Math.round( chev.ay * 20 );

		} else this._lc = null;

	}

	_renderLight( ops ) {

		const { dpr } = this;
		const L = this.lctx;
		const pw = this.light.width, ph = this.light.height;
		L.setTransform( 1, 0, 0, 1, 0, 0 ); L.clearRect( 0, 0, pw, ph );
		L.setTransform( dpr, 0, 0, dpr, 0, 0 );
		L.lineJoin = 'round'; L.lineCap = 'butt';
		for ( const op of ops ) this._op( L, op, false );

	}

	_renderShade( ops ) {

		const { dpr } = this;
		const R = this.rctx, S = this.sctx;
		const pw = this.light.width, ph = this.light.height;
		R.setTransform( 1, 0, 0, 1, 0, 0 ); R.clearRect( 0, 0, pw, ph );
		S.setTransform( 1, 0, 0, 1, 0, 0 ); S.clearRect( 0, 0, pw, ph );
		R.setTransform( dpr, 0, 0, dpr, 0, 0 );
		R.lineJoin = 'round'; R.lineCap = 'butt';
		for ( const op of ops ) this._op( R, op, true );
		S.save();
		if ( this.hasFilter ) S.filter = `blur(${ 5 * dpr }px)`;
		S.drawImage( this.shadeRaw, 0, 0 );
		S.restore();

	}

	_op( ctx, op, shade ) {

		const sc = ( col ) => shade ? `rgba(0,0,0,${ Math.min( 1, col.a * 2.2 ).toFixed( 3 ) })` : col.css;
		const grow = shade ? 5 : 0;
		if ( op.k === 'line' || op.k === 'poly' ) {

			ctx.beginPath();
			op.pts.forEach( ( p, i ) => i ? ctx.lineTo( p[ 0 ], p[ 1 ] ) : ctx.moveTo( p[ 0 ], p[ 1 ] ) );
			if ( op.k === 'poly' ) { ctx.closePath(); ctx.fillStyle = sc( op.col ); ctx.fill(); if ( shade ) { ctx.strokeStyle = sc( op.col ); ctx.lineWidth = 4; ctx.stroke(); } return; }
			ctx.setLineDash( op.dash || [] );
			ctx.strokeStyle = sc( op.col );
			ctx.lineWidth = op.lw + grow;
			ctx.stroke();
			ctx.setLineDash( [] );
			return;

		}

		if ( op.k === 'circle' ) {

			ctx.beginPath();
			ctx.arc( op.x, op.y, op.r, 0, Math.PI * 2 );
			if ( op.fill ) { ctx.fillStyle = shade ? sc( op.col ) : op.fill.css; ctx.fill(); }
			ctx.strokeStyle = sc( op.col );
			ctx.lineWidth = op.lw + grow;
			ctx.stroke();
			return;

		}

		ctx.textBaseline = 'middle';
		ctx.textAlign = 'left';
		for ( const r of op.runs ) {

			ctx.font = r.font;
			ctx.letterSpacing = ( r.ls || 0 ) + 'px';
			if ( shade ) {

				ctx.strokeStyle = sc( r.col ); ctx.lineWidth = 6; ctx.lineJoin = 'round';
				ctx.strokeText( r.s, r.x, op.y );
				ctx.fillStyle = sc( r.col );

			} else ctx.fillStyle = r.col.css;

			ctx.fillText( r.s, r.x, op.y );

		}

		ctx.letterSpacing = '0px';

	}

	_upload( light, shade ) {

		const w = this.light.width, h = this.light.height;
		if ( light ) GPU.queue.copyExternalImageToTexture( { source: this.light }, { texture: this.lightTex.getGPU() }, [ w, h ] );
		if ( shade ) GPU.queue.copyExternalImageToTexture( { source: this.shade }, { texture: this.shadeTex.getGPU() }, [ w, h ] );

	}

	// ------------------------------------------------------------------ explore tags

	_tags( rec, tags ) {

		for ( const t of tags ) {

			const rr = Math.min( 40, Math.max( 5, t.r || 9 ) );
			const sel = !! t.selected, dim = !! t.dim;
			const ringA = sel ? 0.95 : dim ? 0.45 : 0.6, leadA = sel ? 0.7 : dim ? 0.3 : 0.4;
			rec.circle( t.x, t.y, rr, rgba( INK, ringA ), 1 );
			if ( sel ) {

				const a = rgba( INK, 0.95 );
				rec.line( [ [ t.x, t.y - rr - 4 ], [ t.x, t.y - rr - 12 ] ], a );
				rec.line( [ [ t.x, t.y + rr + 4 ], [ t.x, t.y + rr + 12 ] ], a );
				rec.line( [ [ t.x - rr - 4, t.y ], [ t.x - rr - 12, t.y ] ], a );
				rec.line( [ [ t.x + rr + 4, t.y ], [ t.x + rr + 12, t.y ] ], a );

			}

			const d = sel ? 26 : 20, run = sel ? 32 : 26, k = Math.SQRT1_2;
			const nameRun = [ { s: t.name, font: `${ dim ? 400 : 600 } 13px 'Barlow', sans-serif`, col: dim ? rgba( [ 242, 241, 238 ], 0.62 ) : rgba( INK, 1 ) } ];
			const subRun = t.sub ? [ { s: t.sub, font: "400 11px 'Martian Mono', monospace", col: dim ? rgba( [ 242, 241, 238 ], 0.38 ) : rgba( [ 242, 241, 238 ], 0.75 ) } ] : null;
			const tw = Math.max( rec.width( nameRun ), subRun ? rec.width( subRun ) : 0 );
			// the label goes right of the ring; flipped left when it would cross the viewport margin
			const edge = this.width < 640 ? 14 : 32;
			const over = ( dir ) => dir > 0 ? Math.max( 0, t.x + rr * k + d + run + 6 + tw - ( this.width - edge ) ) : Math.max( 0, edge - ( t.x - rr * k - d - run - 6 - tw ) );
			const dir = t.dir || ( over( 1 ) > 0 && over( - 1 ) < over( 1 ) ? - 1 : 1 );
			const s = [ t.x + dir * rr * k, t.y - rr * k ], e = [ s[ 0 ] + dir * d, s[ 1 ] - d + ( t.dy || 0 ) ], end = [ e[ 0 ] + dir * run, e[ 1 ] ];
			rec.line( [ s, e, end ], rgba( INK, leadA ), 1 );
			const top = end[ 1 ] - 16, lx = end[ 0 ] + dir * 6, al = dir > 0 ? 'left' : 'right';
			rec.text( nameRun, lx, top + 8, al );
			if ( subRun ) rec.text( subRun, lx, top + 23.5, al );

		}

	}

	// the selected body is off screen or under a panel: a chevron on the edge of the free area points to it, named
	_chevron( rec, c ) {

		const a = rgba( INK, 0.95 ), px = - c.ay, py = c.ax; // the tip leads along ( ax, ay ), the wings sweep back
		const tip = [ c.x + c.ax * 7, c.y + c.ay * 7 ];
		const w1 = [ c.x - c.ax * 6 + px * 8, c.y - c.ay * 6 + py * 8 ], w2 = [ c.x - c.ax * 6 - px * 8, c.y - c.ay * 6 - py * 8 ];
		rec.line( [ w1, tip, w2 ], a, 1.5 );
		const run = [ { s: c.name, font: "600 13px 'Barlow', sans-serif", col: rgba( INK, 1 ) } ];
		if ( c.side === 'left' ) rec.text( run, c.x + 18, c.y, 'left' );
		else if ( c.side === 'right' ) rec.text( run, c.x - 18, c.y, 'right' );
		else rec.text( run, c.x, c.y + ( c.side === 'top' ? 22 : - 22 ), 'center' );

	}

	// ------------------------------------------------------------------ ship HUD

	_ship( rec, sh, time ) {

		const W = this.width, H = this.height;
		const s = Math.min( 1.25, Math.max( 0.62, Math.min( W / 1440, H / 900 ) ) );
		const cx = W / 2, cy = H / 2;
		const hx = Math.min( 420 * s, cx - 90 );
		const phone = W < 640, hull = this.hull, keep = this.keepOut;
		const ink = ( a ) => rgba( INK, a );
		const warn = sh.warn === 'photon' || sh.warn === 'horizon';
		const dng = rgba( DANGER, 1 );
		const lbl = ( str, x, y, align = 'left' ) => rec.text( [ { s: str, font: LBL_FONT( s ), col: ink( 0.55 ), ls: 0.63 * s } ], x, y, align );
		const mid = ( str, x, y, align = 'left', col = ink( 0.92 ) ) => rec.text( [ { s: str, font: MID_FONT( s ), col } ], x, y, align );
		const big = ( num, unit, x, y, align, col ) => rec.text( [ { s: num, font: BIG_FONT( s ), col }, { s: unit, font: UNIT_FONT( s ), col: warn && col === dng ? dng : ink( 0.6 ) } ], x, y, align );

		// the tapes: at the edges on a phone, otherwise a margin in from the keys legend on the left, and as far right as the critical-radii
		// labels need to stand clear of the hull
		const critStr = [ sh.rIsco, sh.rPhoton, sh.rHorizon ].map( ( v, i ) => `${ ( phone ? [ 'ISCO', 'photon', 'horizon' ] : [ 'innermost stable orbit', 'photon orbit', 'event horizon' ] )[ i ] } ${ v.toFixed( 2 ) }` );
		let L = cx - hx, R = cx + hx;
		let tpC = cy, tpH = 220 * s; // the tapes' centre row and half length: a phone shortens them into the band above the hull
		let Lb = L, thrustRight = false; // the thrust bar's left edge; it moves to the right of the hull when there is no room on the left
		const critW = Math.max( ...critStr.map( ( t ) => rec.width( [ { s: t, font: MID_FONT( s ) } ] ) ) );
		if ( phone ) {

			L = Lb = 16; R = W - 16;
			if ( hull ) {

				// the craft fills the middle of a phone, so there is no beside: both tapes sit in the band between the heading tape and the hull
				const top = cy - 275 * s, bot = hull[ 1 ] - 12;
				tpH = Math.max( 40 * s, ( bot - top ) / 2 );
				tpC = Math.min( ( bot + top ) / 2, bot - tpH );

			}

		} else {

			const lo = keep ? keep[ 2 ] + 16 : 16; // clear of the keys legend
			if ( keep ) L = Math.max( L, lo );
			Lb = L;
			if ( hull ) {

				// the velocity tape stands left of the hull when it fits between the legend and the hull, else to its right ( the radius tape follows )
				const wV = 36 * s + rec.width( [ { s: '0.160', font: BIG_FONT( s ) }, { s: ' c', font: UNIT_FONT( s ) } ] ) + 8;
				const wR = Math.max( 20 * s + critW, 30 * s + rec.width( [ { s: '100.00', font: BIG_FONT( s ) }, { s: ' M', font: UNIT_FONT( s ) } ] ) ) + 8;
				let bound = hull[ 2 ] + 8;
				if ( hull[ 0 ] - 12 - wV >= lo ) L = Math.max( lo, Math.min( L, hull[ 0 ] - 12 - wV ) );
				else { L = hull[ 2 ] + 16; Lb = lo; bound = L + wV + 16; }
				R = Math.min( W - 24, Math.max( R, bound + wR ) );
				if ( L < hull[ 2 ] ) Lb = L;
				thrustRight = hull[ 0 ] - 12 - Lb < 90 * s;

			}

		}

		// the cockpit has its own screens: only the small centre reticle and, with a course set, a heading cue
		if ( sh.cockpit ) {

			const a = ink( 0.7 );
			rec.line( [ [ cx - 5 * s, cy ], [ cx - 12 * s, cy ] ], a );
			rec.line( [ [ cx + 5 * s, cy ], [ cx + 12 * s, cy ] ], a );
			rec.line( [ [ cx, cy - 5 * s ], [ cx, cy - 12 * s ] ], a );
			rec.line( [ [ cx, cy + 5 * s ], [ cx, cy + 12 * s ] ], a );
			if ( sh.forecast ) this._forecast( rec, sh.forecast, cx, cy - 90 * s, s );
			if ( sh.course ) {

				const cb = ( ( sh.course.bearingDeg || 0 ) % 360 + 540 ) % 360 - 180;
				const off = Math.abs( cb ) > 63;
				const ty2 = cy - 150 * s, px = cx + Math.max( - 63, Math.min( 63, cb ) ) * 3.17 * s, d = 5 * s;
				rec.line( [ [ cx - 200 * s, ty2 + d + 6 * s ], [ cx + 200 * s, ty2 + d + 6 * s ] ], ink( 0.25 ) );
				rec.poly( [ [ cx, ty2 + d + 12 * s ], [ cx - 4 * s, ty2 + d + 19 * s ], [ cx + 4 * s, ty2 + d + 19 * s ] ], ink( 0.8 ) );
				rec.line( [ [ px, ty2 - d ], [ px + d, ty2 ], [ px, ty2 + d ], [ px - d, ty2 ], [ px, ty2 - d ] ], ink( 0.95 ), 1.5 );
				const tag = `course ${ sh.course.name }${ off ? ( cb < 0 ? '  <' : '  >' ) : '' }`;
				if ( px > cx + 140 * s ) mid( tag, px - 12 * s, ty2, 'right' );
				else mid( tag, px + 12 * s, ty2 );

			}

			return;

		}

		// boresight, flight path marker, pitch rungs
		rec.line( [ [ cx - 8 * s, cy ], [ cx - 18 * s, cy ] ], ink( 0.6 ) );
		rec.line( [ [ cx + 8 * s, cy ], [ cx + 18 * s, cy ] ], ink( 0.6 ) );
		rec.line( [ [ cx, cy - 8 * s ], [ cx, cy - 18 * s ] ], ink( 0.6 ) );
		const f = sh.fpm || { x: cx, y: cy };
		rec.circle( f.x, f.y, 7 * s, ink( 0.9 ), 1 );
		rec.line( [ [ f.x - 7 * s, f.y ], [ f.x - 23 * s, f.y ] ], ink( 0.9 ) );
		rec.line( [ [ f.x + 7 * s, f.y ], [ f.x + 23 * s, f.y ] ], ink( 0.9 ) );
		rec.line( [ [ f.x, f.y - 7 * s ], [ f.x, f.y - 15 * s ] ], ink( 0.9 ) );
		for ( const [ dy, dash ] of [ [ - 70, null ], [ 70, [ 6, 5 ] ] ] ) {

			rec.line( [ [ cx - 120 * s, cy + dy * s ], [ cx - 50 * s, cy + dy * s ] ], ink( 0.45 ), 1, dash );
			rec.line( [ [ cx + 50 * s, cy + dy * s ], [ cx + 120 * s, cy + dy * s ] ], ink( 0.45 ), 1, dash );

		}

		// heading tape with the bearing marker of the hole
		const ty = cy - 358 * s;
		rec.line( [ [ cx - 200 * s, ty ], [ cx + 200 * s, ty ] ], ink( 0.35 ) );
		rec.area( 'heading tape', cx - 200 * s, ty - 2, cx + 200 * s, ty + 8 * s );
		for ( let i = 0; i < 10; i ++ ) {

			const x = cx + ( - 180 + i * 40 ) * s;
			rec.line( [ [ x, ty ], [ x, ty + ( i % 2 ? 5 : 8 ) * s ] ], ink( 0.7 ) );

		}

		rec.poly( [ [ cx, ty + 12 * s ], [ cx - 5 * s, ty + 20 * s ], [ cx + 5 * s, ty + 20 * s ] ], ink( 0.9 ) );
		lbl( 'Heading', cx, ty + 33 * s, 'center' );
		let b = ( ( sh.bearingDeg || 0 ) % 360 + 540 ) % 360 - 180;
		const mx = cx + Math.max( - 63, Math.min( 63, b ) ) * 3.17 * s;
		rec.circle( mx, ty - 12 * s, 5 * s, ink( 0.9 ), 1, rgba( [ 0, 0, 0 ], 1 ) );
		const bear = String( Math.round( ( ( sh.bearingDeg || 0 ) % 360 + 360 ) % 360 ) % 360 ).padStart( 3, '0' );
		if ( mx > cx + 140 * s ) mid( `hole ${ bear }°`, mx - 12 * s, ty - 12 * s, 'right' );
		else mid( `hole ${ bear }°`, mx + 12 * s, ty - 12 * s );

		// the laid-in course: a diamond on the same tape, the body's name under it, an edge arrow when it is off the tape
		if ( sh.course ) {

			const cb = ( ( sh.course.bearingDeg || 0 ) % 360 + 540 ) % 360 - 180;
			const off = Math.abs( cb ) > 63;
			const px = cx + Math.max( - 63, Math.min( 63, cb ) ) * 3.17 * s, py = ty - 34 * s;
			const d = 5 * s;
			rec.line( [ [ px, py - d ], [ px + d, py ], [ px, py + d ], [ px - d, py ], [ px, py - d ] ], ink( 0.95 ), 1.5 );
			const tag = `course ${ sh.course.name }${ off ? ( cb < 0 ? '  <' : '  >' ) : '' }`;
			if ( px > cx + 140 * s ) mid( tag, px - 12 * s, py, 'right' );
			else mid( tag, px + 12 * s, py );

		}

		// the spaghettification readout, while the hull stretches: tau, stretch factor, nose reach, tide, time to the singularity
		if ( sh.tide ) {

			const t = sh.tide, y0 = ty + 66 * s, dy = 24 * s;
			const len = ( m ) => ( m >= 1000 ? ( m / 1000 ).toFixed( 2 ) + ' km' : m.toFixed( m < 100 ? 1 : 0 ) + ' m' );
			const g = ( v ) => ( ! Number.isFinite( v ) ? '--' : Math.abs( v ) >= 100 ? v.toFixed( 0 ) : Math.abs( v ) >= 1 ? v.toFixed( 2 ) : Math.abs( v ) >= 0.001 || v === 0 ? v.toFixed( 3 ) : v.toExponential( 1 ) );
			const rows = [ [ 'Tau', `${ t.tau.toFixed( 2 ) } s` ], [ 'Stretch', `x ${ t.stretchNose < 100 ? t.stretchNose.toFixed( 2 ) : t.stretchNose.toFixed( 0 ) }` ], [ 'Nose ahead', len( t.noseAheadM ) ],
				[ 'Tide', `${ g( t.tideGPerM ) } g/m` ], [ 'Singularity', `${ t.toSingularityS.toFixed( 1 ) } s` ] ];
			rows.forEach( ( [ l, v ], i ) => { lbl( l, cx - 12 * s, y0 + i * dy, 'right' ); mid( v, cx + 12 * s, y0 + i * dy, 'left', i === 4 ? dng : ink( 0.92 ) ); } );

		}

		// velocity tape (left), ticks scroll with speed
		const v0 = sh.speedC || 0;
		const PXC = 2000 * s;
		rec.line( [ [ L, tpC - tpH ], [ L, tpC + tpH ] ], ink( 0.35 ) );
		rec.area( 'velocity tape', L - 2, tpC - tpH, L + 12 * s, tpC + tpH );
		lbl( 'Velocity', L, tpC - tpH - 25 * s );
		const first = Math.ceil( Math.max( 0, v0 - ( tpH - 10 * s ) / PXC ) / 0.025 - 1e-9 );
		for ( let n = first; n * 0.025 <= v0 + ( tpH - 10 * s ) / PXC; n ++ ) {

			const v = n * 0.025, y = tpC - ( v - v0 ) * PXC;
			if ( Math.abs( y - tpC ) < 6 * s || Math.abs( y - tpC ) > tpH - 10 * s ) continue;
			const major = n % 2 === 0;
			rec.line( [ [ L, y ], [ L + ( major ? 10 : 6 ) * s, y ] ], ink( 0.7 ) );
			if ( major && Math.abs( y - tpC ) > 28 * s ) mid( v.toFixed( 2 ), L + 20 * s, y, 'left', ink( 0.5 ) );

		}

		rec.poly( [ [ L + 14 * s, tpC ], [ L + 24 * s, tpC - 8 * s ], [ L + 24 * s, tpC + 8 * s ] ], ink( 0.9 ) );
		big( v0.toFixed( 3 ), ' c', L + 36 * s, tpC, 'left', ink( 0.92 ) );

		// radius tape (right), log scale
		const rad = Math.max( 1e-3, sh.radiusM || 1 );
		const K = 110 * s;
		const ptr = warn ? dng : ink( 0.9 );
		rec.line( [ [ R, tpC - tpH ], [ R, tpC + tpH ] ], ink( 0.35 ) );
		rec.area( 'radius tape', R - 12 * s, tpC - tpH, R + 2, tpC + tpH );
		lbl( 'Radius', R, tpC - tpH - 25 * s, 'right' );
		for ( let n = - 4; n < 30; n ++ ) {

			const y = tpC + K * Math.log( rad / Math.pow( 1.5, n ) );
			if ( Math.abs( y - tpC ) < 8 * s || Math.abs( y - tpC ) > tpH - 10 * s ) continue;
			rec.line( [ [ R, y ], [ R - ( n % 2 ? 6 : 10 ) * s, y ] ], ink( 0.7 ) );

		}

		rec.poly( [ [ R - 14 * s, tpC ], [ R - 24 * s, tpC - 8 * s ], [ R - 24 * s, tpC + 8 * s ] ], ptr );
		big( rad.toFixed( 2 ), ' M', R - 30 * s, tpC, 'right', warn ? dng : ink( 0.92 ) );

		// critical radii ladder
		const crit = [ [ 'innermost stable orbit', sh.rIsco, ink( 0.6 ), ink( 0.9 ), 1 ], [ 'photon orbit', sh.rPhoton, rgba( DANGER, 0.8 ), rgba( DANGER, 0.75 ), 1.5 ], [ 'event horizon', sh.rHorizon, dng, dng, 2 ] ];
		const ys = crit.map( ( c ) => tpC + K * Math.log( rad / c[ 1 ] ) );
		const gap = tpH < 220 * s ? 20 * s : 32 * s; // a short tape packs the ladder closer
		ys[ 0 ] = Math.max( ys[ 0 ], tpC + ( tpH < 220 * s ? 26 * s : 100 * s ) );
		ys[ 1 ] = Math.max( ys[ 1 ], ys[ 0 ] + gap );
		ys[ 2 ] = Math.max( ys[ 2 ], ys[ 1 ] + gap );
		const cap = tpC + tpH - 10 * s;
		if ( ys[ 2 ] > cap ) { ys[ 2 ] = cap; ys[ 1 ] = Math.min( ys[ 1 ], cap - gap ); ys[ 0 ] = Math.min( ys[ 0 ], ys[ 1 ] - gap ); }
		crit.forEach( ( c, i ) => {

			mid( critStr[ i ], R - 20 * s, ys[ i ], 'right', c[ 2 ] );
			const half = ( i === 2 ? 12 : 8 ) * s;
			rec.line( [ [ R - half, ys[ i ] ], [ R + half, ys[ i ] ] ], c[ 3 ], c[ 4 ] );

		} );

		// bottom row: the thrust bar, then the three clocks
		let by = cy + 292 * s;
		if ( phone && hull ) by = Math.max( by, hull[ 3 ] + 14 + 64 * s ); // below the hull, not across it
		const th = Math.max( 0, Math.min( 1, sh.thrust || 0 ) );
		const tby = phone ? by - 64 * s : thrustRight ? by - 56 * s : by; // a phone, or a bar right of the hull: the thrust bar takes its own row above the clocks
		const Lt = thrustRight ? hull[ 2 ] + 16 : Lb;
		const barEnd = hull && ! thrustRight && tby - 16 * s < hull[ 3 ] + 4 ? Math.min( Lt + 180 * s, hull[ 0 ] - 12 ) : Lt + 180 * s; // short of the hull
		lbl( 'Thrust', Lt, tby - 16 * s + 7 );
		const barY = tby - 16 * s + 24;
		rec.line( [ [ Lt, barY ], [ barEnd, barY ] ], ink( 0.3 ) );
		rec.area( 'thrust bar', Lt, barY - 2, barEnd, barY + 2 );
		if ( th > 0 ) rec.line( [ [ Lt, barY ], [ Lt + ( barEnd - Lt ) * th, barY ] ], ink( 0.92 ), 3 );
		mid( `${ Math.round( th * 100 ) }%`, Lt, barY + 19 * s );
		const nearStr = sh.nearest ? `${ sh.nearest.name } ${ sh.nearest.dist.toFixed( 1 ) } M` : 'none';
		const outStr = formatTod( sh.outsideClock ), shipStr = formatTod( sh.shipClock ); // the ship clock is the local time of day, Earth runs at dtdtau
		const wLbl = ( str ) => rec.width( [ { s: str, font: LBL_FONT( s ), ls: 0.63 * s } ] ), wMid = ( str ) => rec.width( [ { s: str, font: MID_FONT( s ) } ] );
		const edge = W < 640 ? 14 : 32, gapX = 32;
		const clocks = [ [ 'Ship clock', shipStr ], [ `Earth ${ formatRatio( sh.earthRatio ) }`, outStr ], [ 'Nearest', nearStr ] ].map( ( [ l, v ] ) => ( { l, v, w: Math.max( wLbl( l ), wMid( v ) ) } ) );
		const putClock = ( c, x, y, align = 'left' ) => { lbl( c.l, x, y + 7, align ); mid( c.v, x, y + 30 * s, align ); };
		if ( hull && phone ) {

			// the hull fills the middle of a phone: Ship clock left, Outside right, Nearest on a row of its own
			putClock( clocks[ 0 ], L, by );
			putClock( clocks[ 1 ], W - edge, by, 'right' );
			putClock( clocks[ 2 ], L, by + 62 * s );

		} else if ( hull ) {

			// beside the hull, to its right, wrapping to a second row when they run out of width
			const x0 = hull[ 2 ] + 16;
			let x = x0, y = by;
			for ( const c of clocks ) {

				if ( x + c.w > W - edge && x > x0 ) { x = x0; y += 62 * s; }
				putClock( c, x, y );
				x += c.w + gapX;

			}

		} else {

			putClock( clocks[ 0 ], cx - 160 * s, by );
			// Outside and Nearest sit on measured widths, at least 32 px apart; Nearest moves right to make room
			let outR = cx + 160 * s, nearR = R;
			const shipRight = cx - 160 * s + clocks[ 0 ].w;
			if ( outR - clocks[ 1 ].w < shipRight + gapX ) outR = shipRight + gapX + clocks[ 1 ].w;
			nearR = Math.max( nearR, outR + gapX + clocks[ 2 ].w );
			if ( nearR > W - edge ) { const back = nearR - ( W - edge ); nearR -= back; outR = Math.max( shipRight + gapX + clocks[ 1 ].w, outR - back ); }
			putClock( clocks[ 1 ], outR, by, 'right' );
			let ny = by;
			if ( nearR - clocks[ 2 ].w < outR + 12 ) { nearR = W < 640 ? Math.min( L + clocks[ 2 ].w, W - edge - 100 - 12 ) : W - edge; ny = by + 62 * s; } // a phone: left-aligned, clear of the thrust buttons on the right; no room beside Outside: Nearest drops a row
			putClock( clocks[ 2 ], nearR, ny, 'right' );

		}

		// warning banner
		if ( warn ) {

			const bt = cy + 230 * s;
			const pulse = sh.warn === 'photon' && ! this.reduced ? 0.7 + 0.3 * Math.sin( 2 * Math.PI * 2 * time ) : 1;
			rec.text( [ { s: sh.warn === 'photon' ? 'Below the photon orbit' : 'Past the event horizon', font: `400 ${ 15 * s }px 'Michroma', sans-serif`, col: rgba( DANGER, pulse.toFixed( 3 ) ), ls: 1.8 * s } ], cx, bt + 10 * s, 'center' );
			if ( sh.warn === 'photon' ) rec.text( [ { s: `Burn outward at full thrust now. Under ${ sh.rHorizon.toFixed( 2 ) } M no thrust gets you out.`, font: `400 ${ 16 * s }px 'Barlow', sans-serif`, col: rgba( INK, ( 0.86 * pulse ).toFixed( 3 ) ) } ], cx, bt + 39 * s, 'center' );

		}

		// escape forecast ( inside 15 M ): under the banner when there is one
		if ( sh.forecast ) this._forecast( rec, sh.forecast, cx, cy + ( warn ? 230 * s + 74 * s : 230 * s ), s );

	}

	// screen rects ( CSS px ) the chase-view HUD occupies ( tapes, readouts, bottom row ), same geometry as _ship: the labels keep off them
	static shipAvoid( W, H ) {

		const s = Math.min( 1.25, Math.max( 0.62, Math.min( W / 1440, H / 900 ) ) );
		const cx = W / 2, cy = H / 2, hx = Math.min( 420 * s, cx - 90 ), L = cx - hx, R = cx + hx;
		return [
			[ L - 8, cy - 255 * s, L + 190 * s, cy + 225 * s ], // velocity tape and readout
			[ R - 270 * s, cy - 255 * s, R + 12, cy + 225 * s ], // radius tape, readout and the critical-radii ladder
			[ cx - 210 * s, cy - 380 * s, cx + 210 * s, cy - 300 * s ], // heading tape
			[ L - 8, cy + 270 * s, W - 20, cy + 340 * s ], // bottom row
		];

	}

	// the escape forecast line, in the warning banner's type: red when there is no way back
	_forecast( rec, f, x, y, s ) {

		const text = f === 'free' ? 'Main engine can escape' : f === 'afterburner' ? 'Escape needs afterburner (Shift)' : 'Past the point of no return';
		const col = f === 'none' ? DANGER : f === 'afterburner' ? AMBER : INK;
		rec.text( [ { s: text, font: `400 ${ 15 * s }px 'Michroma', sans-serif`, col: rgba( col, f === 'free' ? 0.8 : 1 ), ls: 1.8 * s } ], x, y + 10 * s, 'center' );

	}

	// ------------------------------------------------------------------ composite

	// Returns the view the post chain should read. Empty: the input passes through untouched. With the interface
	// hidden, draw() leaves only the planet labels ( key L ) in the layers, so those still composite.
	composite( encoder, hdrView ) {

		const nav = this.navLines.count > 0 || this.navMarks.count > 0 || this.navBall.visible;
		const tags = this.tagLayer.count > 0 || nav;
		if ( ! tags && ( ! this._drawn || ( this.hidden && ! this._drawnHidden ) ) ) return hdrView; // just hidden, not redrawn yet: pass through
		if ( this._in._v !== hdrView ) { this._in._v = hdrView; this._in.version ++; }
		this.pass.render( { colorViews: [ this.target.texture ], encoder } );
		if ( nav ) {

			const rp = encoder.beginRenderPass( { label: 'nav', colorAttachments: [ { view: this.target.texture.view( { dimension: '2d', mipLevelCount: 1 } ), loadOp: 'load', storeOp: 'store' } ] } );
			this.navLines.draw( rp );
			this.navBall.draw( rp );
			this.navMarks.draw( rp );
			rp.end();

		}

		return this.target.texture.view();

	}

}
