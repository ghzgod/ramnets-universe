// The attitude ball: an analytic shaded sphere drawn on the GPU into the HUD target. The sphere is seen from behind the ship ( the nose
// at the centre ); sky and ground are the hemispheres above and below the local horizontal ( the plane normal to the radial direction ),
// with a horizon line, a pitch ladder every 15 degrees and a heading ring of ticks. The ship's attitude enters as three unit vectors in
// ship axes: radial out, north ( the heading reference ) and east ( radial x north ). The markers ( prograde ... ) are drawn over it as
// screen-space lines by the overlay.
//
//   ball.set( { cx, cy, radius, radS, northS, eastS } )   CSS px and ship-frame vectors; ball.view( { width, height, dpr, gain } )
//   ball.draw( renderPassEncoder )
import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { composeShader, createShaderModule, group0ForBlock } from '../engine/gpu/Shader.js';
import { FrameUniforms } from '../engine/render/Frame.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { blendState } from '../engine/render/Material.js';

const WGSL = /* wgsl */`
struct VOut { @builtin( position ) pos: vec4f, @location( 0 ) px: vec2f };

@vertex fn vs( @builtin( vertex_index ) vi: u32 ) -> VOut {
	var q = array<vec2f, 6>( vec2f( -1.0, -1.0 ), vec2f( 1.0, -1.0 ), vec2f( -1.0, 1.0 ), vec2f( -1.0, 1.0 ), vec2f( 1.0, -1.0 ), vec2f( 1.0, 1.0 ) );
	let c = q[ vi ];
	let R = nb.geo.z * nb.geo.w + 2.0;
	let px = nb.geo.xy * nb.geo.w + c * R;
	var o: VOut;
	o.pos = vec4f( ( px / nb.res.xy * 2.0 - 1.0 ) * vec2f( 1.0, -1.0 ), 0.5, 1.0 );
	o.px = px;
	return o;
}

@fragment fn fs( in: VOut ) -> @location( 0 ) vec4f {
	let Rpx = nb.geo.z * nb.geo.w;
	let p = ( in.px - nb.geo.xy * nb.geo.w ) / Rpx;
	let r2 = dot( p, p );
	let r = sqrt( r2 );
	let edge = 1.5 / Rpx;
	let disk = 1.0 - smoothstep( 1.0 - edge, 1.0, r );
	let n = vec3f( p.x, -p.y, -sqrt( max( 1.0 - r2, 0.0 ) ) );
	let h = dot( n, nb.rad.xyz );
	let fw = max( fwidth( h ), 1e-4 );
	let sky = vec3f( 0.085, 0.19, 0.33 );
	let ground = vec3f( 0.27, 0.17, 0.095 );
	var col = mix( ground, sky, smoothstep( -fw, fw, h ) );
	// the sphere is lit from the upper left, darker toward the rim
	let facing = -n.z;
	col = col * ( 0.5 + 0.5 * facing );
	col = col + vec3f( 0.18 ) * pow( max( dot( n, normalize( vec3f( -0.4, 0.55, -0.75 ) ) ), 0.0 ), 28.0 );
	// pitch ladder: a line every 15 degrees of elevation, heavier every 30
	let e = asin( clamp( h, -1.0, 1.0 ) );
	let u = e / ( PI / 12.0 );
	let fu = abs( fract( u + 0.5 ) - 0.5 );
	let wu = max( fwidth( u ), 1e-4 );
	let major = select( 0.16, 0.34, abs( fract( u * 0.5 + 0.5 ) - 0.5 ) < 0.02 );
	let ladder = ( 1.0 - smoothstep( 0.6 * wu, 1.6 * wu, fu ) ) * major;
	// the horizon
	let hor = 1.0 - smoothstep( 0.0, 1.8 * fw, abs( h ) );
	// heading ring: ticks every 15 degrees of azimuth around the horizon, a long one every 90, the north tick brightest
	let az = atan2( dot( n, nb.east.xyz ), dot( n, nb.north.xyz ) );
	let v = az / ( PI / 12.0 );
	let fv = abs( fract( v + 0.5 ) - 0.5 );
	let wv = min( max( fwidth( v ), 1e-4 ), 0.4 );
	let isMajor = abs( fract( v / 6.0 + 0.5 ) - 0.5 ) < 0.02;
	let band = 1.0 - smoothstep( select( 0.05, 0.1, isMajor ), select( 0.07, 0.125, isMajor ), abs( h ) );
	let tick = ( 1.0 - smoothstep( 0.7 * wv, 1.7 * wv, fv ) ) * band;
	let north = ( 1.0 - smoothstep( 0.0, 1.8 * wv, abs( v ) ) ) * ( 1.0 - smoothstep( 0.12, 0.15, abs( h ) ) );
	let ink = vec3f( 0.96, 0.95, 0.92 );
	var o = col;
	o = mix( o, ink, clamp( ladder * 0.7 + hor * 0.85 + tick * 0.8, 0.0, 1.0 ) );
	o = mix( o, vec3f( 1.0, 0.63, 0.25 ), north );
	let ring = smoothstep( 1.0 - 2.5 / Rpx, 1.0 - 1.0 / Rpx, r ) * ( 1.0 - smoothstep( 1.0 - 0.5 / Rpx, 1.0 + 1.5 / Rpx, r ) );
	o = mix( o, ink, ring * 0.9 );
	let gain = nb.res.w * clamp( 1.0 / max( hudExp[ 0 ], 1e-4 ), 1.0, 12.0 );
	return vec4f( o * gain, max( disk * 0.93, ring ) * nb.north.w );
}
`;

// where the ball sits: bottom centre, under the ship HUD's bottom row, scaled with it ( CSS px )
export function ballLayout( W, H ) {

	const s = Math.min( 1.25, Math.max( 0.62, Math.min( W / 1440, H / 900 ) ) );
	const R = Math.round( Math.min( 58, Math.max( 32, 44 * s ) ) );
	return { cx: W / 2, cy: H - 10 - R, R, s };

}

export class NavBall {

	constructor( { exposure, format = 'rgba16float' } ) {

		this.uniforms = new UniformBlock( 'NavBallParams', {
			geo: [ 'vec4f', [ 0, 0, 1, 1 ] ], // centre x y and radius in CSS px, dpr
			res: [ 'vec4f', [ 1, 1, 0, 1.6 ] ], // target w h in px, -, ink gain
			rad: [ 'vec4f', [ 0, 1, 0, 0 ] ],
			north: [ 'vec4f', [ 0, 0, - 1, 1 ] ], // xyz north, w global alpha
			east: [ 'vec4f', [ 1, 0, 0, 0 ] ],
		}, { label: 'navball' } );
		const c = composeShader( { modules: [ commonModule ], bindings: { nb: { uniform: this.uniforms }, hudExp: { storage: exposure, access: 'read' } }, code: WGSL, stage: 'render', label: 'navball' } );
		this.bindings = c.bindings;
		const module = createShaderModule( c.code, 'navball' );
		this.handle = GPU.renderPipeline( {
			label: 'navball',
			layout: GPU.device.createPipelineLayout( { bindGroupLayouts: [ c.group0.layout, c.bindings.layout ] } ),
			vertex: { module, entryPoint: 'vs' },
			fragment: { module, entryPoint: 'fs', targets: [ { format, blend: blendState( 'normal' ), writeMask: GPUColorWrite.ALL } ] },
			primitive: { topology: 'triangle-list' },
		} );
		this.visible = false;

	}

	set( { cx, cy, radius, radS, northS, eastS, alpha = 1 } ) {

		const u = this.uniforms;
		this.visible = true;
		u.set( 'geo', [ cx, cy, radius, u.get( 'geo' )[ 3 ] ] );
		u.set( 'rad', [ radS[ 0 ], radS[ 1 ], radS[ 2 ], 0 ] );
		u.set( 'north', [ northS[ 0 ], northS[ 1 ], northS[ 2 ], alpha ] );
		u.set( 'east', [ eastS[ 0 ], eastS[ 1 ], eastS[ 2 ], 0 ] );

	}

	view( { width, height, dpr, gain = 1.6 } ) {

		const u = this.uniforms, g = u.get( 'geo' );
		u.set( 'geo', [ g[ 0 ], g[ 1 ], g[ 2 ], dpr ] );
		u.set( 'res', [ width, height, 0, gain ] );

	}

	draw( rp ) {

		if ( ! this.visible ) return;
		rp.setPipeline( GPU.ready( this.handle ) );
		rp.setBindGroup( 0, group0ForBlock( FrameUniforms, 'render' ).getBindGroup() );
		rp.setBindGroup( 1, this.bindings.getBindGroup() );
		rp.draw( 6 );

	}

}
