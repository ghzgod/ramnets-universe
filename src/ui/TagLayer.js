// Planet tags drawn on the GPU every frame, so a label stays glued to its body while the camera moves.
//
//   const tl = new TagLayer( { width, height, dpr } );    // after GPU.init, owned by HudLayer
//   tl.update( tags );                                     // every frame: tiny buffer write; text is rasterised only when it changes
//   tl.count                                               // tags this frame ( 0: nothing to composite )
//
// Each tag's text block ( name, sub ) and its blurred dark underlay are rasterised once into an atlas ( canvas 2D, device pixels )
// and uploaded as a sub-rectangle; entries nobody asked for are evicted least recently used first. The ring, the selection ticks and the
// leader line are anti-aliased distance fields evaluated in the HUD composite shader ( TAG_WGSL ), which also samples the atlas for the
// label. Geometry follows HudLayer's old _tags and TagPass._rects arithmetic, in CSS pixels.
import { GPU } from '../engine/gpu/GPU.js';
import { StorageBuffer, Texture } from '../engine/gpu/Texture.js';

const INK = [ 246, 243, 236 ];
const SOFT = [ 242, 241, 238 ];
const MAX_TAGS = 16;
const PER = 5; // vec4f per tag
const HEAD = 2;
const ATLAS = 1024;
const PAD = 12; // CSS px around a text block: the underlay's blur and stroke
const BLOCK_H = 31; // CSS px: two lines
const NAME_FONT = ( dim ) => `${ dim ? 400 : 600 } 13px 'Barlow', sans-serif`;
const SUB_FONT = "400 11px 'Martian Mono', monospace";
const rgba = ( c, a ) => `rgba(${ c[ 0 ] },${ c[ 1 ] },${ c[ 2 ] },${ a })`;

export const TAG_WGSL = /* wgsl */`
struct TagOut { ink: vec3f, sh: f32 };

fn tagSeg( p: vec2f, a: vec2f, b: vec2f ) -> f32 {
	let pa = p - a;
	let ba = b - a;
	let h = clamp( dot( pa, ba ) / max( dot( ba, ba ), 1e-6 ), 0.0, 1.0 );
	return length( pa - ba * h );
}

// the tags at a CSS-pixel position: ink ( added, before the HUD gain ) and the dark underlay alpha
fn tagEval( p: vec2f ) -> TagOut {
	var o: TagOut;
	o.ink = vec3f( 0.0 );
	o.sh = 0.0;
	let n = u32( tagData[ 0 ].x );
	let dpr = tagData[ 0 ].w;
	let asz = tagData[ 1 ].xy;
	let inkRgb = vec3f( ${ ( INK[ 0 ] / 255 ).toFixed( 4 ) }, ${ ( INK[ 1 ] / 255 ).toFixed( 4 ) }, ${ ( INK[ 2 ] / 255 ).toFixed( 4 ) } );
	for ( var i = 0u; i < n; i ++ ) {
		let o0 = ${ HEAD }u + i * ${ PER }u;
		let bb = tagData[ o0 + 4u ];
		if ( p.x < bb.x || p.y < bb.y || p.x > bb.z || p.y > bb.w ) { continue; }
		let v0 = tagData[ o0 ];
		let v1 = tagData[ o0 + 1u ];
		let v2 = tagData[ o0 + 2u ];
		let v3 = tagData[ o0 + 3u ];
		let flags = u32( v0.w );
		let sel = ( flags & 1u ) != 0u;
		let dim = ( flags & 2u ) != 0u;
		let left = ( flags & 4u ) != 0u;
		let rr = v0.z;
		var ringA = 0.6;
		var leadA = 0.4;
		if ( sel ) { ringA = 0.95; leadA = 0.7; } else if ( dim ) { ringA = 0.45; leadA = 0.3; }
		// strokes: ring, leader ( two pieces ), the four ticks of a selected tag
		var inkA = 0.0;
		var shA = 0.0;
		let dr = abs( length( p - v0.xy ) - rr );
		inkA = max( inkA, clamp( 1.0 - dr, 0.0, 1.0 ) * ringA );
		shA = max( shA, min( 1.0, ringA * 2.2 ) * exp( - dr * dr / 50.0 ) );
		let dl = min( tagSeg( p, v1.xy, v1.zw ), tagSeg( p, v1.zw, v2.xy ) );
		inkA = max( inkA, clamp( 1.0 - dl, 0.0, 1.0 ) * leadA );
		shA = max( shA, min( 1.0, leadA * 2.2 ) * exp( - dl * dl / 50.0 ) );
		if ( sel ) {
			let c = v0.xy;
			let t0 = rr + 4.0;
			let t1 = rr + 12.0;
			let dt = min( min( tagSeg( p, c + vec2f( 0.0, -t0 ), c + vec2f( 0.0, -t1 ) ), tagSeg( p, c + vec2f( 0.0, t0 ), c + vec2f( 0.0, t1 ) ) ),
				min( tagSeg( p, c + vec2f( -t0, 0.0 ), c + vec2f( -t1, 0.0 ) ), tagSeg( p, c + vec2f( t0, 0.0 ), c + vec2f( t1, 0.0 ) ) ) );
			inkA = max( inkA, clamp( 1.0 - dt, 0.0, 1.0 ) * 0.95 );
			shA = max( shA, min( 1.0, 0.95 * 2.2 ) * exp( - dt * dt / 50.0 ) );
		}
		var ink = inkRgb * inkA;
		var sh = shA * 0.6;
		// the label: the atlas block, snapped to whole device pixels so the text stays crisp
		let wc = v3.z / dpr;
		let hc = v3.w / dpr;
		var org = vec2f( select( v2.z - ${ PAD }.0, v2.z + ${ PAD }.0 - wc, left ), v2.w - ${ PAD }.0 );
		org = round( org * dpr ) / dpr;
		let q = p - org;
		if ( q.x >= 0.0 && q.y >= 0.0 && q.x < wc && q.y < hc ) {
			let uv = ( v3.xy + q * dpr ) / asz;
			let ti = textureSampleLevel( tagInk, smpNearestClamp, uv, 0.0 );
			let ts = textureSampleLevel( tagShade, smpLinearClamp, uv, 0.0 );
			ink = ink * ( 1.0 - ti.a ) + ti.rgb * ti.a;
			sh = max( sh, ts.a );
		}
		o.ink = min( vec3f( 1.0 ), o.ink + ink );
		o.sh = 1.0 - ( 1.0 - o.sh ) * ( 1.0 - sh );
	}
	return o;
}
`;

const mk = ( w, h ) => {

	const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas( w, h ) : document.createElement( 'canvas' );
	c.width = w; c.height = h;
	return c;

};

export class TagLayer {

	constructor( { width = 1280, height = 720, dpr = 1 } = {} ) {

		this.width = width; this.height = height; this.dpr = dpr;
		this.count = 0;
		this.items = []; // what was drawn this frame: { index, name, x, y }
		this.atlasInk = new Texture( { label: 'tag atlas ink', width: ATLAS, height: ATLAS, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ] } );
		this.atlasShade = new Texture( { label: 'tag atlas shade', width: ATLAS, height: ATLAS, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ] } );
		this.atlasInk.getGPU(); this.atlasShade.getGPU();
		this.buffer = new StorageBuffer( { label: 'tag layer', count: HEAD + MAX_TAGS * PER, type: 'vec4f' } );
		this.data = new Float32Array( ( HEAD + MAX_TAGS * PER ) * 4 );
		this.entries = new Map(); // key -> { x, y, w, h, tw, used }
		this.rows = []; // per atlas row: entries sorted by x
		this.tick = 0;
		this.m = mk( 1, 1 ).getContext( '2d' ); // measuring
		this.sInk = mk( 8, 8 ); this.sRaw = mk( 8, 8 ); this.sShade = mk( 8, 8 );
		this.stats = { raster: 0, evicted: 0 };
		if ( typeof document !== 'undefined' && document.fonts && document.fonts.addEventListener ) document.fonts.addEventListener( 'loadingdone', () => this.invalidate() );

	}

	resize( width, height, dpr = this.dpr ) {

		if ( dpr !== this.dpr ) this.invalidate();
		this.width = width; this.height = height; this.dpr = dpr;

	}

	// every block is rasterised again when next asked for ( fonts arrived, the pixel ratio changed )
	invalidate() {

		this.entries.clear();
		this.rows = [];

	}

	_measure( t ) {

		const m = this.m;
		m.font = NAME_FONT( t.dim ); const a = m.measureText( t.name || '' ).width;
		let b = 0;
		if ( t.sub ) { m.font = SUB_FONT; b = m.measureText( t.sub ).width; }
		return Math.max( a, b );

	}

	// a free span of w x h device px in the atlas, evicting the least recently used entries until there is one
	_place( w, h ) {

		const rowH = Math.ceil( ( BLOCK_H + 2 * PAD ) * this.dpr ) + 1;
		const nRows = Math.floor( ATLAS / rowH );
		if ( w > ATLAS || h > rowH ) return null;
		for ( let pass = 0; pass < 64; pass ++ ) {

			for ( let r = 0; r < nRows; r ++ ) {

				const list = this.rows[ r ] || ( this.rows[ r ] = [] );
				let x = 0;
				for ( const e of list ) { if ( e.x - x >= w ) break; x = e.x + e.w; }
				if ( x + w <= ATLAS ) return { x, y: r * rowH, r };

			}

			let old = null;
			for ( const e of this.entries.values() ) if ( e.used < this.tick && ( ! old || e.used < old.used ) ) old = e;
			if ( ! old ) return null;
			this._evict( old );

		}

		return null;

	}

	_evict( e ) {

		this.entries.delete( e.key );
		const list = this.rows[ e.row ];
		list.splice( list.indexOf( e ), 1 );
		this.stats.evicted ++;

	}

	_entry( t, tw, left ) {

		const key = `${ t.name }|${ t.sub || '' }|${ t.dim ? 1 : 0 }|${ left ? 1 : 0 }|${ this.dpr }`;
		let e = this.entries.get( key );
		if ( e ) { e.used = this.tick; return e; }
		const dpr = this.dpr;
		const wc = Math.ceil( tw ) + 2 * PAD;
		const w = Math.ceil( wc * dpr ), h = Math.ceil( ( BLOCK_H + 2 * PAD ) * dpr );
		const at = this._place( w, h );
		if ( ! at ) return null;
		for ( const c of [ this.sInk, this.sRaw, this.sShade ] ) { if ( c.width < w || c.height < h ) { c.width = Math.max( c.width, w ); c.height = Math.max( c.height, h ); } }
		const I = this.sInk.getContext( '2d' ), R = this.sRaw.getContext( '2d' ), S = this.sShade.getContext( '2d' );
		for ( const c of [ I, R, S ] ) { c.setTransform( 1, 0, 0, 1, 0, 0 ); c.clearRect( 0, 0, this.sInk.width, this.sInk.height ); c.setTransform( dpr, 0, 0, dpr, 0, 0 ); c.textBaseline = 'middle'; c.textAlign = left ? 'right' : 'left'; c.lineJoin = 'round'; }
		const x0 = left ? PAD + tw : PAD;
		const lines = [ [ t.name || '', NAME_FONT( t.dim ), t.dim ? rgba( SOFT, 0.62 ) : rgba( INK, 1 ), t.dim ? 0.62 : 1, PAD + 8 ] ];
		if ( t.sub ) lines.push( [ t.sub, SUB_FONT, t.dim ? rgba( SOFT, 0.38 ) : rgba( SOFT, 0.75 ), t.dim ? 0.38 : 0.75, PAD + 23.5 ] );
		for ( const [ s, font, col, a, y ] of lines ) {

			I.font = font; I.fillStyle = col; I.fillText( s, x0, y );
			R.font = font; R.strokeStyle = R.fillStyle = `rgba(0,0,0,${ Math.min( 1, a * 2.2 ).toFixed( 3 ) })`; R.lineWidth = 6; R.strokeText( s, x0, y ); R.fillText( s, x0, y );

		}

		S.save();
		S.setTransform( 1, 0, 0, 1, 0, 0 );
		if ( 'filter' in S ) S.filter = `blur(${ 5 * dpr }px)`;
		S.drawImage( this.sRaw, 0, 0 );
		S.restore();
		const q = GPU.queue;
		q.copyExternalImageToTexture( { source: this.sInk }, { texture: this.atlasInk.getGPU(), origin: { x: at.x, y: at.y } }, [ w, h ] );
		q.copyExternalImageToTexture( { source: this.sShade }, { texture: this.atlasShade.getGPU(), origin: { x: at.x, y: at.y } }, [ w, h ] );
		e = { key, x: at.x, y: at.y, w, h, row: at.r, used: this.tick };
		this.entries.set( key, e );
		const list = this.rows[ at.r ];
		list.push( e ); list.sort( ( a, b ) => a.x - b.x );
		this.stats.raster ++;
		return e;

	}

	// tags: { x, y, r, name, sub, selected, dim, dir, dy, index } in CSS px; writes the instance buffer
	update( tags ) {

		this.tick ++;
		const d = this.data;
		const items = this.items;
		items.length = 0;
		let n = 0;
		const k = Math.SQRT1_2;
		const edge = this.width < 640 ? 14 : 32;
		for ( const t of tags ) {

			if ( n >= MAX_TAGS ) break;
			const rr = Math.min( 40, Math.max( 5, t.r || 9 ) );
			const sel = !! t.selected, dim = !! t.dim;
			const dd = sel ? 26 : 20, run = sel ? 32 : 26;
			const tw = this._measure( t );
			const over = ( dir ) => dir > 0 ? Math.max( 0, t.x + rr * k + dd + run + 6 + tw - ( this.width - edge ) ) : Math.max( 0, edge - ( t.x - rr * k - dd - run - 6 - tw ) );
			const dir = t.dir || ( over( 1 ) > 0 && over( - 1 ) < over( 1 ) ? - 1 : 1 );
			const sx = t.x + dir * rr * k, sy = t.y - rr * k;
			const ex = sx + dir * dd, ey = sy - dd + ( t.dy || 0 );
			const endx = ex + dir * run, endy = ey;
			const top = endy - 16, lx = endx + dir * 6;
			const e = this._entry( t, tw, dir < 0 );
			const o = ( HEAD + n * PER ) * 4;
			d[ o ] = t.x; d[ o + 1 ] = t.y; d[ o + 2 ] = rr; d[ o + 3 ] = ( sel ? 1 : 0 ) | ( dim ? 2 : 0 ) | ( dir < 0 ? 4 : 0 );
			d[ o + 4 ] = sx; d[ o + 5 ] = sy; d[ o + 6 ] = ex; d[ o + 7 ] = ey;
			d[ o + 8 ] = endx; d[ o + 9 ] = endy; d[ o + 10 ] = lx; d[ o + 11 ] = top;
			if ( e ) { d[ o + 12 ] = e.x; d[ o + 13 ] = e.y; d[ o + 14 ] = e.w; d[ o + 15 ] = e.h; } else { d[ o + 12 ] = 0; d[ o + 13 ] = 0; d[ o + 14 ] = 0; d[ o + 15 ] = 0; }
			const lw = tw + 2 * PAD, lo = dir > 0 ? lx - PAD : lx + PAD - lw;
			const m = 24; // the underlay's tail
			d[ o + 16 ] = Math.min( t.x - rr - 12, sx, ex, endx, lo ) - m; d[ o + 17 ] = Math.min( t.y - rr - 12, sy, ey, top - PAD ) - m;
			d[ o + 18 ] = Math.max( t.x + rr + 12, sx, ex, endx, lo + lw ) + m; d[ o + 19 ] = Math.max( t.y + rr + 12, sy, ey, top + BLOCK_H + PAD ) + m;
			items.push( { index: t.index, name: t.name, x: t.x, y: t.y } );
			n ++;

		}

		this.count = n;
		d[ 0 ] = n; d[ 1 ] = this.width; d[ 2 ] = this.height; d[ 3 ] = this.dpr;
		d[ 4 ] = ATLAS; d[ 5 ] = ATLAS;
		if ( n || this._wasOn ) this.buffer.write( d );
		this._wasOn = n > 0;

	}

}
