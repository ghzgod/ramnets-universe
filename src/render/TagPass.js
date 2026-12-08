import { ComputeKernel } from '../engine/gpu/Compute.js';
import { Texture, StorageBuffer } from '../engine/gpu/Texture.js';
import { Readback } from '../engine/gpu/Readback.js';
import { GPU } from '../engine/gpu/GPU.js';
import { Vector3 } from '../engine/math/index.js';

// Tags on the real (lensed) images of the bodies.
//
// GPU: a compute pass over the tracer's hit-id texture (r32uint, internal resolution, the body index of the
// first opaque hit or 0xffffffff for none: `trace.hitTexture`). Per body it collects with atomics the pixel
// count, the sums of x and y and the min / max of x and y. A body whose image the CPU found in two pieces
// (a second lensed image) is collected as two halves split at the middle of its bbox, so the CPU can keep
// the bigger image. A second kernel snaps a target point to the nearest hit pixel of a body (within 40 px).
// The result is read back asynchronously with Readback, one or two frames late.
//
// CPU: update() turns the numbers into tags: centroid of the image (or the snapped unlensed projection for
// an arc), ring radius = half the bbox diagonal clamped to 8..60 CSS px. Centre and radius go through an
// exponential filter ( TAU 120 ms, snapped for a new body or a jump over a quarter radius ) so the TAA jitter
// of the source does not show. The filter acts on the lensing OFFSET ( readback centroid minus the unlensed projection at the
// frame the readback belongs to ), not on the position: the tag sits at the projection of the current camera plus that offset, so a
// camera move carries the labels in the same frame as the planets, with no readback latency and no filter lag. A body's second, tiny lensed image ( a few pixels near the shadow rim, flickering
// in and out ) must not stretch the bbox: the split between the two images is held for HOLD_SPLIT seconds, and a
// frame where the bbox grew with no matching growth in pixels is read as a stray and keeps the last extent.
// Tags for the selected body, the hovered one and the
// 4 nearest visible bodies. Without a hit texture the tags fall back to the unlensed projection.
//
// Hits hidden by the craft are ignored: setDepth( traceDepth, sceneDepth ) gives the tracer's depth ( r32float,
// before the craft is drawn ) and the shared scene depth ( after ); a pixel where the scene depth is nearer
// ( reversed-Z: larger ) belongs to the craft, not to the body. A body with under 3 visible pixels has no tag.
// Labels never overlap: greedy by priority ( selected, hovered, nearest ), a lower one that would overlap is dropped;
// tags whose ring or label would sit on a DOM panel ( ctx.avoid, CSS px rects ) are hidden.

export const MAX_TAG_BODIES = 64;
const STRIDE = 16; // u32 per body: two halves of 8 ( count, sumX, sumY, minX, minY, maxX, maxY, pad )
const SNAP0 = MAX_TAG_BODIES * STRIDE; // then 4 u32 per body ( x, y, found, dist2 )
const TOTAL = SNAP0 + MAX_TAG_BODIES * 4;
const NONE = 0xffffffff;
const SNAP_RANGE = 40;
const R_MIN = 8, R_MAX = 60;
const TAU = 0.12; // s: time constant of the ring filter
const SNAP_FRAC = 0.25; // a centre or radius jump over this fraction of the ring radius snaps
const HOLD_SPLIT = 1.5; // s a two-image split of a body stays in force after the images were last seen apart
const MIN_PIXELS = 3;
const NEAREST = 4;
const NUDGES = [ 0, 38, - 38, 76, - 76 ]; // label offsets tried, px
const HOLD = 0.25; // seconds a tag survives a frame without pixels
const HIST_N = 16; // frames of projections kept to pair with a late readback

const _v = new Vector3();

export class TagPass {

	constructor() {

		this.source = null; // Texture r32uint, set by the App from trace.hitTexture
		this.traceDepth = null;
		this.sceneDepth = null;
		this.dummy = new Texture( { label: 'tag hit (none)', width: 1, height: 1, format: 'r32uint', usage: [ 'sample', 'copyDst' ], data: new Uint32Array( [ NONE ] ) } );
		this.dummyDepth = new Texture( { label: 'tag depth (none)', width: 1, height: 1, format: 'r32float', usage: [ 'sample', 'copyDst' ], data: new Float32Array( [ 0 ] ) } );
		this.buffer = new StorageBuffer( { label: 'tag stats', count: TOTAL, type: 'atomic<u32>' } );
		this.params = new StorageBuffer( { label: 'tag params', count: MAX_TAG_BODIES + 1, type: 'vec4f' } );
		this._params = new Float32Array( ( MAX_TAG_BODIES + 1 ) * 4 );
		this.readback = new Readback( { byteLength: TOTAL * 4, label: 'tag stats' } );
		this.latest = null; // Uint32Array of the newest readback
		this.latestSize = [ 1, 1 ];
		this.latestFrame = - 1; // GPU frame the newest readback was recorded in
		this._hist = []; // per update(): { frame, width, p: [ unlensed projection in CSS px | null per body ] }, the last HIST_N frames
		this._pc = []; // the projections of the current update
		this._sizeAtRecord = [ 1, 1 ];
		this._pending = new Map(); // readback frame -> size
		this.readback.onData = ( data, frame ) => {

			this.latest = new Uint32Array( data );
			this.latestSize = this._pending.get( frame ) || this._sizeAtRecord;
			this.latestFrame = frame;
			this._pending.delete( frame );

		};

		const bindings = {
			tagHit: { texture: () => this.source || this.dummy },
			tagTraceDepth: { texture: () => this.traceDepth || this.dummyDepth, sampleType: 'unfilterable-float' },
			tagSceneDepth: { texture: () => this.sceneDepth || this.dummyDepth, sampleType: 'unfilterable-float' },
			tagOut: { storage: this.buffer, access: 'read_write' },
			tagParams: { storage: this.params, access: 'read' },
		};
		const head = /* wgsl */`
const MAXB: u32 = ${ MAX_TAG_BODIES }u;
const STRIDE: u32 = ${ STRIDE }u;
const SNAP0: u32 = ${ SNAP0 }u;

// the body id of a pixel, or 0xffffffff where nothing or the craft is ( the craft wrote a nearer depth )
fn visibleId( p: vec2i ) -> u32 {
	let id = textureLoad( tagHit, p, 0 ).r;
	if ( id == 0xffffffffu ) { return id; }
	if ( tagParams[ MAXB ].y > 0.5 && textureLoad( tagSceneDepth, p, 0 ).r > textureLoad( tagTraceDepth, p, 0 ).r ) { return 0xffffffffu; }
	return id;
}
`;
		this.initKernel = new ComputeKernel( {
			label: 'tag init', bindings, workgroupSize: [ 64, 1, 1 ],
			code: head + /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let i = gid.x;
	if ( i >= MAXB ) { return; }
	for ( var h = 0u; h < 2u; h ++ ) {
		let o = i * STRIDE + h * 8u;
		atomicStore( &tagOut[ o ], 0u );
		atomicStore( &tagOut[ o + 1u ], 0u );
		atomicStore( &tagOut[ o + 2u ], 0u );
		atomicStore( &tagOut[ o + 3u ], 0xffffffffu );
		atomicStore( &tagOut[ o + 4u ], 0xffffffffu );
		atomicStore( &tagOut[ o + 5u ], 0u );
		atomicStore( &tagOut[ o + 6u ], 0u );
		atomicStore( &tagOut[ o + 7u ], 0u );
	}
	let s = SNAP0 + i * 4u;
	atomicStore( &tagOut[ s ], 0u );
	atomicStore( &tagOut[ s + 1u ], 0u );
	atomicStore( &tagOut[ s + 2u ], 0u );
	atomicStore( &tagOut[ s + 3u ], 0xffffffffu );
}
`,
		} );

		this.statsKernel = new ComputeKernel( {
			label: 'tag stats', bindings, workgroupSize: [ 8, 8, 1 ],
			code: head + /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let dims = textureDimensions( tagHit );
	if ( gid.x >= dims.x || gid.y >= dims.y ) { return; }
	let id = visibleId( vec2i( gid.xy ) );
	let n = u32( tagParams[ MAXB ].x );
	if ( id >= n ) { return; }
	let p = tagParams[ id ]; // x: split position, y: split axis ( 0 none, 1 x, 2 y )
	var h = 0u;
	if ( p.y > 0.5 ) {
		let v = select( f32( gid.x ), f32( gid.y ), p.y > 1.5 );
		if ( v >= p.x ) { h = 1u; }
	}
	let o = id * STRIDE + h * 8u;
	atomicAdd( &tagOut[ o ], 1u );
	atomicAdd( &tagOut[ o + 1u ], gid.x );
	atomicAdd( &tagOut[ o + 2u ], gid.y );
	atomicMin( &tagOut[ o + 3u ], gid.x );
	atomicMin( &tagOut[ o + 4u ], gid.y );
	atomicMax( &tagOut[ o + 5u ], gid.x );
	atomicMax( &tagOut[ o + 6u ], gid.y );
}
`,
		} );

		this.snapKernel = new ComputeKernel( {
			label: 'tag snap', bindings, workgroupSize: [ 64, 1, 1 ],
			code: head + /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let i = gid.x;
	let n = u32( tagParams[ MAXB ].x );
	if ( i >= n ) { return; }
	let t = tagParams[ i ].zw; // target, internal pixels; negative: none
	if ( t.x < 0.0 ) { return; }
	let dims = vec2i( textureDimensions( tagHit ) );
	let c = vec2i( floor( t ) );
	var best = 0xffffffffu;
	var bp = vec2i( 0 );
	for ( var dy = -${ SNAP_RANGE }; dy <= ${ SNAP_RANGE }; dy ++ ) {
		for ( var dx = -${ SNAP_RANGE }; dx <= ${ SNAP_RANGE }; dx ++ ) {
			let d2 = u32( dx * dx + dy * dy );
			if ( d2 > ${ SNAP_RANGE * SNAP_RANGE }u || d2 >= best ) { continue; }
			let p = c + vec2i( dx, dy );
			if ( p.x < 0 || p.y < 0 || p.x >= dims.x || p.y >= dims.y ) { continue; }
			if ( visibleId( p ) == i ) { best = d2; bp = p; }
		}
	}
	if ( best != 0xffffffffu ) {
		let s = SNAP0 + i * 4u;
		atomicStore( &tagOut[ s ], u32( bp.x ) );
		atomicStore( &tagOut[ s + 1u ], u32( bp.y ) );
		atomicStore( &tagOut[ s + 2u ], 1u );
		atomicStore( &tagOut[ s + 3u ], best );
	}
}
`,
		} );

		this._split = new Map(); // body -> { axis, mid } for the next dispatch
		this._targets = new Map(); // body -> [ x, y ] internal px of the unlensed projection
		this._springs = new Map();
		this._holdSplit = new Map(); // body -> { axis, mid, until }
		this._ext = new Map(); // body -> { hd, n } of the last accepted image: half diagonal ( internal px ), pixel count
		this._clock = 0;
		this._kept = new Set();
		this.tags = [];
		this.mode = 'projection';
		this._n = 0;

	}

	// hit-id texture of the tracer ( r32uint ), or null: the tags then follow the unlensed projection
	setSource( texture ) {

		this.source = texture || null;
		this.mode = this.source ? 'hits' : 'projection';

	}

	// the tracer's depth ( r32float ) and the scene depth after the craft ( depth32float ): hits under the craft are ignored
	setDepth( traceDepth, sceneDepth ) {

		this.traceDepth = traceDepth || null;
		this.sceneDepth = sceneDepth || null;

	}

	// record the passes for this frame's hit texture ( call after the trace ), then the readback
	record( width, height, bodyCount ) {

		if ( ! this.source ) return;
		this._n = Math.min( bodyCount, MAX_TAG_BODIES );
		this._sizeAtRecord = [ width, height ];
		const p = this._params;
		p.fill( 0 );
		for ( let i = 0; i < MAX_TAG_BODIES; i ++ ) {

			const s = this._split.get( i ), t = this._targets.get( i );
			p[ i * 4 ] = s ? s.mid : 0;
			p[ i * 4 + 1 ] = s ? s.axis : 0;
			p[ i * 4 + 2 ] = t ? t[ 0 ] : - 1;
			p[ i * 4 + 3 ] = t ? t[ 1 ] : - 1;

		}

		p[ MAX_TAG_BODIES * 4 ] = this._n;
		p[ MAX_TAG_BODIES * 4 + 1 ] = this.traceDepth && this.sceneDepth ? 1 : 0;
		this.params.write( p );
		this.initKernel.dispatch( 1 );
		this.statsKernel.dispatch( this.statsKernel.groups( this.source.width, this.source.height ) );
		this.snapKernel.dispatch( 1 );
		if ( this.readback.request( this.buffer ) ) this._pending.set( GPU.frame, [ this.source.width, this.source.height ] );

	}

	// stats of body i from the newest readback: { halves: [ { n, cx, cy, x0, y0, x1, y1 } ], snap: { x, y } | null }
	_body( i ) {

		const d = this.latest;
		if ( ! d ) return null;
		const halves = [];
		for ( let h = 0; h < 2; h ++ ) {

			const o = i * STRIDE + h * 8, n = d[ o ];
			if ( n > 0 ) halves.push( { n, cx: d[ o + 1 ] / n, cy: d[ o + 2 ] / n, x0: d[ o + 3 ], y0: d[ o + 4 ], x1: d[ o + 5 ], y1: d[ o + 6 ] } );

		}

		const s = SNAP0 + i * 4;
		return { halves, snap: d[ s + 2 ] ? { x: d[ s ], y: d[ s + 1 ] } : null };

	}

	// ctx: { dt, bodies ( world.bodies ), camera, selected ( index | -1 ), hover ( index | -1 ), width, height ( CSS px ),
	//        internal: [ w, h ], name( body ), sub( body ) }
	// Returns the tags for HudLayer: { x, y, r, name, sub, selected, dim, index }
	update( ctx ) {

		const { dt, bodies, camera, width } = ctx;
		const cam = camera;
		cam.updateMatrixWorld();
		if ( cam.matrixWorldInverse ) cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		const hits = this.mode === 'hits';
		const [ iw, ih ] = hits ? this.latestSize : ctx.internal;
		const cssPerInternal = width / ( hits ? iw : ctx.internal[ 0 ] );
		const fy = ( ih / 2 ) / Math.tan( cam.fov * Math.PI / 360 ); // internal px per unit at distance 1

		// per body: unlensed projection and expected radius ( internal px )
		const info = [];
		const camPos = cam.position;
		for ( let i = 0; i < bodies.length && i < MAX_TAG_BODIES; i ++ ) {

			const b = bodies[ i ];
			const dist = _v.copy( b.position ).sub( camPos ).length();
			const view = _v.copy( b.position ).applyMatrix4( cam.matrixWorldInverse );
			const front = view.z < - 1e-4;
			let px = null;
			if ( front ) {

				const x = view.x / - view.z, y = view.y / - view.z; // tangent plane, then to pixels
				const lens = ctx.lens || [ 0, 0 ]; // the off-axis shift: the optical centre sits at ndc ( lens )
				px = [ iw / 2 * ( 1 + lens[ 0 ] ) + x * fy, ih / 2 * ( 1 - lens[ 1 ] ) - y * fy ];

			}

			info.push( { i, b, dist, front, proj: px, pc: px ? [ px[ 0 ] * cssPerInternal, px[ 1 ] * cssPerInternal ] : null, rExp: Math.max( 2, b.radius * fy / Math.max( dist, 1e-3 ) ) } );

		}

		// the projections of this frame, kept by GPU frame: a readback comes 1 to 3 frames late and is paired with its own frame's projection
		const pc = this._pc = info.map( ( e ) => e.pc );
		const last = this._hist[ this._hist.length - 1 ];
		if ( last && last.frame === GPU.frame ) { last.p = pc; last.width = width; } else { this._hist.push( { frame: GPU.frame, width, p: pc } ); if ( this._hist.length > HIST_N ) this._hist.shift(); }
		const hist = hits ? this._hist.find( ( h ) => h.frame === this.latestFrame && h.width === width ) : null;

		// the image of every candidate: hits mode from the stats, otherwise the projection
		const seen = ( e ) => {

			if ( ! hits ) return e.front && e.proj[ 0 ] > - 20 && e.proj[ 0 ] < iw + 20 && e.proj[ 1 ] > - 20 && e.proj[ 1 ] < ih + 20 && e.dist > e.b.radius;
			const s = this._body( e.i );
			return s && s.halves.reduce( ( a, h ) => a + h.n, 0 ) >= MIN_PIXELS;

		};

		const vis = info.filter( ( e ) => seen( e ) && ( e.b.kind !== 'moon' || e.i === ctx.selected || e.i === ctx.hover ) );

		// next dispatch: split info and snap targets
		this._clock += Math.min( Math.max( dt, 0 ), 0.1 );
		this._split.clear();
		this._targets.clear();
		const out = [];

		for ( const e of vis ) {

			const idx = e.i;
			let x, y, rad, ox = 0, oy = 0, hasOff = false;
			if ( hits ) {

				const s = this._body( idx );
				if ( ! s || ! s.halves.length ) continue;
				const total = s.halves.reduce( ( a, h ) => a + h.n, 0 );
				if ( total < MIN_PIXELS ) continue;
				const u = { x0: Math.min( ...s.halves.map( ( h ) => h.x0 ) ), y0: Math.min( ...s.halves.map( ( h ) => h.y0 ) ), x1: Math.max( ...s.halves.map( ( h ) => h.x1 ) ), y1: Math.max( ...s.halves.map( ( h ) => h.y1 ) ) };
				const w = u.x1 - u.x0 + 1, h = u.y1 - u.y0 + 1;
				const apart = Math.hypot( w, h ) / 2 > 3 * e.rExp;
				if ( apart ) {

					const ax = w >= h;
					this._holdSplit.set( idx, { axis: ax ? 1 : 2, mid: ax ? ( u.x0 + u.x1 + 1 ) / 2 : ( u.y0 + u.y1 + 1 ) / 2, born: this._clock, until: this._clock + HOLD_SPLIT } );

				}

				// the bigger image when two halves exist
				const img = s.halves.reduce( ( a, h2 ) => ( h2.n > a.n ? h2 : a ) );
				if ( img.n < MIN_PIXELS ) continue;
				const iwid = img.x1 - img.x0 + 1, ihei = img.y1 - img.y0 + 1;
				let hd = Math.hypot( iwid, ihei ) / 2;
				const prev = this._ext.get( idx );
				// a stray: the bbox grew far past the last image while the pixel count did not ( the second image joined it in a frame the split was not in force )
				const stray = !! prev && hd > 1.8 * prev.hd + 4 && img.n < 1.3 * prev.n + 8;
				if ( stray ) hd = prev.hd;
				else this._ext.set( idx, { hd, n: img.n } );
				const arc = ! stray && hd > 3 * e.rExp;
				x = Math.min( img.x1, Math.max( img.x0, img.cx ) ) + 0.5;
				y = Math.min( img.y1, Math.max( img.y0, img.cy ) ) + 0.5;
				if ( arc ) {

					if ( e.proj ) this._targets.set( idx, e.proj );
					if ( s.snap ) { x = s.snap.x + 0.5; y = s.snap.y + 0.5; }

				}

				rad = hd * cssPerInternal;
				x *= cssPerInternal;
				y *= cssPerInternal;
				const ph = hist ? hist.p[ idx ] : null; // where the unlensed body was when this image was traced
				if ( ph ) { ox = x - ph[ 0 ]; oy = y - ph[ 1 ]; hasOff = true; }

			} else {

				if ( ! seen( e ) ) continue;
				x = e.pc[ 0 ];
				y = e.pc[ 1 ];
				hasOff = true; // the projection itself: no offset
				rad = e.rExp * cssPerInternal;

			}

			rad = Math.min( R_MAX, Math.max( R_MIN, rad ) );
			out.push( { index: idx, x, y, ox, oy, hasOff, r: rad, dist: e.dist, name: ctx.name( e.b ), sub: ctx.sub( e.b ), selected: idx === ctx.selected, dim: e.b.kind === 'fork' } );

		}

		for ( const i of this._ext.keys() ) if ( ! vis.some( ( e ) => e.i === i ) ) this._ext.delete( i );

		// the split of the next dispatch: every body whose images were apart within HOLD_SPLIT, while the mid line still clears its main image
		for ( const [ i, hs ] of this._holdSplit ) {

			if ( hs.until < this._clock || ! vis.some( ( e ) => e.i === i ) ) { this._holdSplit.delete( i ); continue; }
			const st = hits ? this._body( i ) : null;
			const big = st && st.halves.length ? st.halves.reduce( ( a, h2 ) => ( h2.n > a.n ? h2 : a ) ) : null;
			// only data newer than the split's first dispatch shows whether the line cuts the main image
			if ( big && this._clock - hs.born > 0.15 ) {

				const lo = hs.axis === 1 ? big.x0 : big.y0, hi = hs.axis === 1 ? big.x1 + 1 : big.y1 + 1;
				if ( st.halves.length === 1 && hs.mid > lo - 3 && hs.mid < hi + 3 ) { this._holdSplit.delete( i ); continue; } // the line would cut the image itself
			}

			this._split.set( i, hs );

		}

		// smooth first, then declutter the smoothed positions: the labels are drawn where the springs put them, so they are the ones that must not touch
		return this.tags = this._declutter( this._finish( out, ctx, dt ), ctx );

	}

	// where the HUD puts a tag's pieces ( CSS px ), the same arithmetic as HudLayer._tags with an estimated text width
	// dir 1: the label right of the ring, -1: flipped to its left ( HudLayer draws the same side from t.dir )
	// dy: the label nudged vertically ( the leader line bends to it ), the ring stays on the body
	_rects( t, dir = 1, dy = 0 ) {

		const rr = Math.min( 40, Math.max( 5, t.r ) ), k = Math.SQRT1_2;
		const d = t.selected ? 26 : 20, run = t.selected ? 32 : 26, tick = t.selected ? 12 : 0;
		const ex = t.x + dir * ( rr * k + d + run ), ey = t.y - rr * k - d + dy;
		const top = ey - 16;
		const wid = Math.max( ( t.name || '' ).length * 7.8, ( t.sub || "" ).length * 7.8 );
		const a = ex + dir * 6, b = a + dir * wid;
		return [ [ t.x - rr - tick, t.y - rr - tick, t.x + rr + tick, t.y + rr + tick ], [ Math.min( a, b ) - 3, top - 3, Math.max( a, b ) + 3, top + 31 ] ];

	}

	// the side the label takes: right unless it would cross the viewport margin ( 14 px phone, 32 desktop ) and left fits better
	_side( t, vw ) {

		if ( ! vw ) return 1;
		const edge = vw < 640 ? 14 : 32;
		const over = ( dir ) => { const r = this._rects( t, dir )[ 1 ]; return Math.max( 0, dir > 0 ? r[ 2 ] - 3 - ( vw - edge ) : edge - ( r[ 0 ] + 3 ) ); };
		return over( 1 ) > 0 && over( - 1 ) < over( 1 ) ? - 1 : 1;

	}

	// Greedy by priority ( selected, hovered, then the nearest ): at most NEAREST of the nearest, no label over another
	// tag, none on a DOM panel ( a tag that does not fit is dropped and the next nearest takes its place ).
	// tags: { index, x, y, r, dist, name, sub, selected }. Last frame's tags keep their place with no margin, new ones need 3 px.
	_declutter( tags, ctx ) {

		const rank = ( t ) => t.selected ? 0 : t.index === ctx.hover ? 1 : 2;
		const order = [ ...tags ].sort( ( a, b ) => rank( a ) - rank( b ) || a.dist - b.dist );
		const hit = ( a, b ) => a[ 0 ] < b[ 2 ] && a[ 2 ] > b[ 0 ] && a[ 1 ] < b[ 3 ] && a[ 3 ] > b[ 1 ];
		const grow = ( r, m ) => [ r[ 0 ] - m, r[ 1 ] - m, r[ 2 ] + m, r[ 3 ] + m ];
		const taken = [], keep = [], kept = new Set();
		let near = 0;
		for ( const t of order ) {

			if ( rank( t ) === 2 && near >= NEAREST ) break;
			const m = this._kept.has( t.index ) ? 0 : 3;
			const pref = this._side( t, ctx.width );
			const avoid = ctx.avoid || [];
			let mine = null, dir = pref, ny = 0;
			// the plain label first, either side; then nudged up or down in steps ( a leader line bends to it ); else the tag is dropped
			for ( const dv of NUDGES ) {

				for ( const dd of [ pref, - pref ] ) {

					const cand = this._rects( t, dd, dv ).map( ( r ) => grow( r, m ) );
					if ( ctx.width && ( cand[ 1 ][ 0 ] < 0 || cand[ 1 ][ 2 ] > ctx.width ) ) continue; // a label cut by the screen edge is not a label
					if ( avoid.some( ( p ) => cand.some( ( r ) => hit( r, p ) ) ) ) continue;
					if ( taken.some( ( o ) => o.some( ( r ) => cand.some( ( q ) => hit( q, r ) ) ) ) ) continue;
					mine = cand; dir = dd; ny = dv; break;

				}

				if ( mine ) break;

			}

			// the selected body keeps its tag whenever its ring is clear of the panels ( the label may lie under one )
			if ( ! mine && t.selected ) {

				const cand = this._rects( t, pref ).map( ( r ) => grow( r, m ) );
				if ( ! avoid.some( ( p ) => hit( cand[ 0 ], p ) ) ) { mine = cand; dir = pref; }

			}

			if ( ! mine ) continue;
			t.dir = dir;
			t.dy = ny;
			taken.push( mine );
			keep.push( t );
			kept.add( t.index );
			if ( rank( t ) === 2 ) near ++;

		}

		this._kept = kept;
		return keep;

	}

	// Exponential smoothing ( frame-rate independent ) of the lensing offset and the radius, hold through a short dropout, the HUD records.
	// The tag sits at the CURRENT unlensed projection plus the filtered offset. Without an offset ( no projection history for the readback,
	// or the body behind the camera ) the smoothed absolute image position is used instead, as before.
	_finish( found, ctx, dt ) {

		dt = Math.min( Math.max( dt, 1e-4 ), 0.1 );
		const here = new Set( found.map( ( f ) => f.index ) );
		for ( const f of found ) {

			let s = this._springs.get( f.index );
			const thr = s ? Math.max( 6, SNAP_FRAC * s.r ) : 0;
			// new body, or a jump past a quarter of the ring ( a whip pan, a split flipping to the other image ): no lag, no slide
			if ( ! s ) {

				s = { ax: f.x, ay: f.y, ox: f.ox, oy: f.oy, off: f.hasOff, r: f.r, miss: 0 };
				this._springs.set( f.index, s );

			} else {

				if ( Math.hypot( f.x - s.ax, f.y - s.ay ) > thr ) { s.ax = f.x; s.ay = f.y; }
				if ( f.hasOff && ( ! s.off || Math.hypot( f.ox - s.ox, f.oy - s.oy ) > thr ) ) { s.ox = f.ox; s.oy = f.oy; }
				s.off = f.hasOff;
				if ( Math.abs( f.r - s.r ) > SNAP_FRAC * s.r ) s.r = f.r;

			}

			s.miss = 0;
			s.tx = f.x; s.ty = f.y; s.tox = f.ox; s.toy = f.oy; s.tr = f.r; s.dist = f.dist;

		}

		const k = 1 - Math.exp( - dt / TAU );
		for ( const [ i, s ] of this._springs ) {

			if ( ! here.has( i ) ) {

				s.miss += dt;
				if ( s.miss > HOLD || ! ctx.bodies[ i ] ) { this._springs.delete( i ); continue; }

			}

			s.ax += ( s.tx - s.ax ) * k;
			s.ay += ( s.ty - s.ay ) * k;
			s.ox += ( s.tox - s.ox ) * k;
			s.oy += ( s.toy - s.oy ) * k;
			s.r += ( s.tr - s.r ) * k;

		}

		const tags = [];
		for ( const [ i, s ] of this._springs ) {

			const b = ctx.bodies[ i ];
			const p = this._pc[ i ];
			const glued = s.off && p;
			tags.push( { index: i, x: glued ? p[ 0 ] + s.ox : s.ax, y: glued ? p[ 1 ] + s.oy : s.ay, r: s.r, dist: s.dist, name: ctx.name( b ), sub: ctx.sub( b ), selected: i === ctx.selected, dim: b.kind === 'fork' } );

		}

		return tags;

	}

}
