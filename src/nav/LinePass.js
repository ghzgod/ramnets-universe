// Anti-aliased polylines for the HUD, drawn on the GPU into the HUD composite target ( HDR, over blend ).
//
// A polyline is a run of nodes ( 3 vec4 each: A = x y z slot, B = r g b alpha, C = width in CSS px, 0 0 0 ). The segment from node i to
// node i + 1 is one instance: a quad of two triangles with an SDF edge. Projection is in the vertex shader ( viewProj ), with
// near-plane clipping, a per-endpoint depth fade, and a frame offset per slot:
//   slot 0..63   world position + offsets[ slot ] ( slot k > 0 is body k - 1: a path stored relative to a planet follows it )
//   slot 64      screen space: x y in CSS px ( the markers' glyphs, the ball's marks )
//   slot + 128   the segment that starts at this node is not drawn ( the end of a run )
//
//   const lines = new LinePass( { capacity, exposure } );
//   lines.begin(); lines.run( [ [ x, y, z ], ... ], slot, [ r, g, b ], alpha, width ); ... lines.end();   // CPU side, into lines.data
//   lines.upload();                       // when the nodes changed
//   lines.view( { viewProj, width, height, dpr, offsets, fade: [ start, len, min ], alpha } );   // per frame
//   lines.draw( renderPassEncoder );
import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { StorageBuffer } from '../engine/gpu/Texture.js';
import { composeShader, createShaderModule, group0ForBlock } from '../engine/gpu/Shader.js';
import { FrameUniforms } from '../engine/render/Frame.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { blendState } from '../engine/render/Material.js';

export const SLOT_SCREEN = 64;
export const BODY_SLOTS = 63; // slots 1..63: the bodies a path can be relative to
const BREAK = 128;
const NODE_FLOATS = 12;

const WGSL = /* wgsl */`
struct VOut {
	@builtin( position ) pos: vec4f,
	@location( 0 ) st: vec2f,
	@location( 1 ) col: vec4f,
	@location( 2 ) @interpolate( flat ) len: f32,
	@location( 3 ) @interpolate( flat ) hw: f32,
};

struct Clip { p: vec4f, ok: bool };

fn nodeClip( A: vec4f, slot: f32 ) -> vec4f {
	if ( slot >= 64.0 ) {
		let nx = A.x * lp.res.z / lp.res.x * 2.0 - 1.0;
		let ny = 1.0 - A.y * lp.res.z / lp.res.y * 2.0;
		return vec4f( nx, ny, 0.5, 1.0 );
	}
	let off = lp.offsets[ u32( slot ) ].xyz;
	return lp.viewProj * vec4f( A.xyz + off, 1.0 );
}

fn depthFade( w: f32, slot: f32 ) -> f32 {
	if ( slot >= 64.0 ) { return 1.0; }
	return mix( 1.0, lp.fade.z, smoothstep( lp.fade.x, lp.fade.x + lp.fade.y, w ) );
}

@vertex fn vs( @builtin( vertex_index ) vi: u32, @builtin( instance_index ) ii: u32 ) -> VOut {
	var o: VOut;
	o.pos = vec4f( 0.0, 0.0, 2.0, 1.0 );
	o.st = vec2f( 0.0 ); o.col = vec4f( 0.0 ); o.len = 0.0; o.hw = 0.0;
	let A0 = lpNodes[ ii * 3u ]; let B0 = lpNodes[ ii * 3u + 1u ]; let C0 = lpNodes[ ii * 3u + 2u ];
	let A1 = lpNodes[ ii * 3u + 3u ]; let B1 = lpNodes[ ii * 3u + 4u ];
	if ( A0.w >= 128.0 ) { return o; }
	let s0 = A0.w; var s1 = A1.w; if ( s1 >= 128.0 ) { s1 = s1 - 128.0; }
	var c0 = nodeClip( A0, s0 ); var c1 = nodeClip( A1, s1 );
	var a0 = B0.w * depthFade( c0.w, s0 ); var a1 = B1.w * depthFade( c1.w, s1 );
	var k0 = B0.rgb; var k1 = B1.rgb;
	let eps = 0.05;
	if ( c0.w < eps && c1.w < eps ) { return o; }
	if ( c0.w < eps ) { let t = ( eps - c0.w ) / ( c1.w - c0.w ); c0 = mix( c0, c1, t ); a0 = mix( a0, a1, t ); k0 = mix( k0, k1, t ); }
	if ( c1.w < eps ) { let t = ( eps - c1.w ) / ( c0.w - c1.w ); c1 = mix( c1, c0, t ); a1 = mix( a1, a0, t ); k1 = mix( k1, k0, t ); }
	let res = lp.res.xy;
	let p0 = ( c0.xy / c0.w * vec2f( 0.5, -0.5 ) + 0.5 ) * res;
	let p1 = ( c1.xy / c1.w * vec2f( 0.5, -0.5 ) + 0.5 ) * res;
	let d = p1 - p0;
	let len = length( d );
	var dir = vec2f( 1.0, 0.0 ); if ( len > 1e-4 ) { dir = d / len; }
	let n = vec2f( -dir.y, dir.x );
	let hw = 0.5 * C0.x * lp.res.z;
	let ext = hw + 1.0;
	// corners: 0 a- 1 a+ 2 b- 3 b+ ; triangles 0 1 2, 2 1 3
	var idx = array<u32, 6>( 0u, 1u, 2u, 2u, 1u, 3u );
	let c = idx[ vi ];
	let atB = c >= 2u;
	let side = select( -1.0, 1.0, ( c & 1u ) == 1u );
	let base = select( p0 - dir * ext, p1 + dir * ext, atB );
	let px = base + n * side * ext;
	// along and across distances from the segment, for the SDF in the fragment shader
	let along = select( -ext, len + ext, atB );
	o.pos = vec4f( ( px / res * 2.0 - 1.0 ) * vec2f( 1.0, -1.0 ), 0.5, 1.0 );
	o.st = vec2f( along, side * ext );
	let t = clamp( along / max( len, 1e-4 ), 0.0, 1.0 );
	o.col = vec4f( mix( k0, k1, t ), mix( a0, a1, t ) );
	o.len = len;
	o.hw = hw;
	return o;
}

@fragment fn fs( in: VOut ) -> @location( 0 ) vec4f {
	let q = vec2f( in.st.x - clamp( in.st.x, 0.0, in.len ), in.st.y );
	let dist = length( q );
	let cov = clamp( in.hw + 0.5 - dist, 0.0, 1.0 );
	let gain = lp.res.w * clamp( 1.0 / max( hudExp[ 0 ], 1e-4 ), 1.0, 12.0 );
	return vec4f( in.col.rgb * gain, in.col.a * cov * lp.fade.w );
}
`;

export class LinePass {

	constructor( { capacity = 8192, exposure, label = 'nav lines', format = 'rgba16float' } ) {

		this.capacity = capacity;
		this.data = new Float32Array( capacity * NODE_FLOATS );
		this.n = 0; // nodes written
		this._open = - 1; // index of the last node of the open run
		this.buffer = new StorageBuffer( { label: label + ' nodes', count: capacity * 3, type: 'vec4f' } );
		this.uniforms = new UniformBlock( 'LineParams', {
			viewProj: 'mat4x4f',
			offsets: [ 'vec4f[64]' ],
			res: [ 'vec4f', [ 1, 1, 1, 1.6 ] ], // target w h in px, dpr, ink gain
			fade: [ 'vec4f', [ 100, 400, 0.3, 1 ] ], // fade start, length, floor, global alpha
		}, { label } );
		const c = composeShader( { modules: [ commonModule ], bindings: { lp: { uniform: this.uniforms }, lpNodes: { storage: this.buffer, access: 'read' }, hudExp: { storage: exposure, access: 'read' } }, code: WGSL, stage: 'render', label } );
		this.bindings = c.bindings;
		const module = createShaderModule( c.code, label );
		this.handle = GPU.renderPipeline( {
			label,
			layout: GPU.device.createPipelineLayout( { bindGroupLayouts: [ c.group0.layout, c.bindings.layout ] } ),
			vertex: { module, entryPoint: 'vs' },
			fragment: { module, entryPoint: 'fs', targets: [ { format, blend: blendState( 'normal' ), writeMask: GPUColorWrite.ALL } ] },
			primitive: { topology: 'triangle-list' },
		} );
		this._offsets = new Float32Array( 64 * 4 );

	}

	// ---- CPU side: build the nodes
	begin() {

		this.n = 0;
		this._open = - 1;

	}

	// one run of points ( arrays [ x, y, z ] or flat xyz triples via pointAt ) with one colour, alpha and width
	run( pts, slot, rgb, alpha, width ) {

		if ( pts.length < 2 ) return;
		for ( let i = 0; i < pts.length; i ++ ) {

			const p = pts[ i ];
			this.node( p[ 0 ], p[ 1 ], p[ 2 ], slot, rgb, alpha, width );

		}

		this.cut();

	}

	node( x, y, z, slot, rgb, alpha, width ) {

		if ( this.n >= this.capacity ) return false;
		const o = this.n ++ * NODE_FLOATS, d = this.data;
		d[ o ] = x; d[ o + 1 ] = y; d[ o + 2 ] = z; d[ o + 3 ] = slot;
		d[ o + 4 ] = rgb[ 0 ]; d[ o + 5 ] = rgb[ 1 ]; d[ o + 6 ] = rgb[ 2 ]; d[ o + 7 ] = alpha;
		d[ o + 8 ] = width; d[ o + 9 ] = 0; d[ o + 10 ] = 0; d[ o + 11 ] = 0;
		this._open = this.n - 1;
		return true;

	}

	// end the run: its last node starts no segment
	cut() {

		if ( this._open >= 0 ) this.data[ this._open * NODE_FLOATS + 3 ] += BREAK;
		this._open = - 1;

	}

	// copy in nodes written earlier ( a cached snapshot from snapshot() )
	append( arr ) {

		const k = arr.length / NODE_FLOATS;
		if ( this.n + k > this.capacity ) return;
		this.data.set( arr, this.n * NODE_FLOATS );
		this.n += k;
		this._open = - 1;

	}

	snapshot( from = 0 ) {

		return this.data.slice( from * NODE_FLOATS, this.n * NODE_FLOATS );

	}

	// a run in screen space ( CSS px )
	screen( pts, rgb, alpha, width, closed = false ) {

		if ( pts.length < 2 ) return;
		for ( let i = 0; i < pts.length; i ++ ) this.node( pts[ i ][ 0 ], pts[ i ][ 1 ], 0, SLOT_SCREEN, rgb, alpha, width );
		if ( closed ) this.node( pts[ 0 ][ 0 ], pts[ 0 ][ 1 ], 0, SLOT_SCREEN, rgb, alpha, width );
		this.cut();

	}

	upload() {

		// one spare node after the last: the final segment's far end
		if ( this.n < this.capacity ) this.data.fill( 0, this.n * NODE_FLOATS, ( this.n + 1 ) * NODE_FLOATS );
		this.buffer.write( this.data.subarray( 0, Math.min( this.capacity, this.n + 1 ) * NODE_FLOATS ) );

	}

	get count() {

		return Math.max( 0, this.n - 1 );

	}

	// ---- GPU side
	view( { viewProj, width, height, dpr, offsets = null, fade = null, alpha = 1, gain = 1.6 } ) {

		this.uniforms.set( 'viewProj', viewProj );
		if ( offsets ) this._offsets.set( offsets.subarray( 0, 256 ) );
		this.uniforms.set( 'offsets', this._offsets );
		this.uniforms.set( 'res', [ width, height, dpr, gain ] );
		this.uniforms.set( 'fade', fade ? [ fade[ 0 ], fade[ 1 ], fade[ 2 ], alpha ] : [ 1e9, 1, 1, alpha ] );

	}

	draw( rp ) {

		if ( this.count < 1 ) return;
		rp.setPipeline( GPU.ready( this.handle ) );
		rp.setBindGroup( 0, group0ForBlock( FrameUniforms, 'render' ).getBindGroup() );
		rp.setBindGroup( 1, this.bindings.getBindGroup() );
		rp.draw( 6, this.count );

	}

}
