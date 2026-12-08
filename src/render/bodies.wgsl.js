import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { kerrModule } from '../physics/kerr.js';

// Planets, forks, moons and wormholes for the tracer.
//
// Bodies live in a storage buffer, two vec4f per body:
//   [ 2 i ]     centre.xyz (world), radius
//   [ 2 i + 1 ] kind, seed, hue, extra
// bodiesAux ( written by Trace, four vec4f per body ): [ 4 i ] centre of the previous frame ( xyz ),
// [ 4 i + 1 .. 3 ] for a wormhole the rows of the rotation that takes a world direction to the sky
// lookup of its destination ( the destination account's seed rotation relative to the current sky ).
// `kind` is the enum below (stored as a float). It is NOT the seed.js surface index: that one has no
// slot for moons and wormholes, so the tracer owns this numbering. `seed` is the repo hash reduced to
// 24 bits (a float32 holds those exactly). `hue` is 0..1, `extra` is spare.
//
// Lighting: the accretion disk is the only real light. The CPU hands the tracer a ring of
// LIGHT_COUNT point lights sampling the disk (traceParams.lightPos / lightCol, colour already times
// intensity); each surface gets Lambert plus GGX per light and a tiny cool ambient. The hole shadows
// nothing, the disk lights are mostly not occluded.

export const BODY_KIND = { ROCKY: 0, GAS: 1, ICE: 2, OCEAN: 3, LAVA: 4, MOON: 5, WORMHOLE: 6 };
export const MAX_BODIES = 64;
export const LIGHT_COUNT = 16;
export const BODY_BINS = 32; // radial bins of the tracer's broad phase (two u32 body masks each)

export function createBodiesModule( { params, buffer, aux, blackbody } ) {

	return new ShaderModule( {
		name: 'bodies',
		deps: [ commonModule, kerrModule, blackbody.module ],
		uniforms: params,
		bindings: { bodies: { storage: buffer, access: 'read' }, bodiesAux: { storage: aux, access: 'read' } },
		code: /* wgsl */`
const NO_BODY: u32 = 0xffffffffu;
const BODY_GAS: u32 = ${ BODY_KIND.GAS }u;
const BODY_ICE: u32 = ${ BODY_KIND.ICE }u;
const BODY_OCEAN: u32 = ${ BODY_KIND.OCEAN }u;
const BODY_LAVA: u32 = ${ BODY_KIND.LAVA }u;
const BODY_MOON: u32 = ${ BODY_KIND.MOON }u;
const BODY_WORMHOLE: u32 = ${ BODY_KIND.WORMHOLE }u;
const LIGHT_COUNT: u32 = ${ LIGHT_COUNT }u;
const AMBIENT: f32 = 0.002;

// Rodrigues rotation of v about a unit axis
fn bodyRotate( v: vec3f, axis: vec3f, ang: f32 ) -> vec3f {
	let c = cos( ang );
	let s = sin( ang );
	return v * c + cross( axis, v ) * s + axis * dot( axis, v ) * ( 1.0 - c );
}

fn bodyHueColor( h: f32 ) -> vec3f {
	return clamp( 0.5 + 0.5 * cos( TWO_PI * ( h + vec3f( 0.0, 0.3333, 0.6667 ) ) ), vec3f( 0.0 ), vec3f( 1.0 ) );
}

// what a surface point is made of; the lights decide how much of it shows
struct BodySurf {
	albedo: vec3f,
	emissive: vec3f,
	rough: f32,
	f0: f32,
	specMask: f32, // 0..1, how much of the GGX lobe applies (ocean glint only on open water)
	rimCol: vec3f, // atmosphere or subsurface rim, scaled by the light and ( 1 - mu )^rimPow
	rimPow: f32,
};

fn bodySurfNew() -> BodySurf {
	var s: BodySurf;
	s.albedo = vec3f( 0.3 );
	s.emissive = vec3f( 0.0 );
	s.rough = 0.8;
	s.f0 = 0.04;
	s.specMask = 1.0;
	s.rimCol = vec3f( 0.0 );
	s.rimPow = 3.0;
	return s;
}

// Rocky and moon: grey-brown regolith, Worley craters (dark floor, bright rim) thinned by a coarse
// noise so the cratering is patchy, plus broad albedo variation
fn bodySurfRocky( q: vec3f, off: vec3f, hue: f32, moon: bool ) -> BodySurf {
	var s = bodySurfNew();
	let tone = mix( vec3f( 0.5 ), bodyHueColor( hue ), 0.6 );
	let base = mix( vec3f( 0.32, 0.27, 0.22 ), tone * 0.45, select( 0.2, 0.0, moon ) );
	let alb = 0.75 + 0.5 * mx_fractal_noise_float3( q * 3.0 + off, 4, 2.0, 0.5 );
	let mask = smoothstep( - 0.15, 0.25, mx_fractal_noise_float3( q * 2.0 + off * 1.3, 2, 2.0, 0.5 ) );
	let w1 = mx_worley_noise_vec2_3( q * 5.0 + off, 1.0 ).x;
	let w2 = mx_worley_noise_vec2_3( q * 12.0 + off * 1.7, 1.0 ).x;
	let floorM = ( 1.0 - smoothstep( 0.16, 0.3, w1 ) ) * mask;
	let rimM = smoothstep( 0.28, 0.34, w1 ) * ( 1.0 - smoothstep( 0.34, 0.45, w1 ) ) * mask;
	let small = ( 1.0 - smoothstep( 0.1, 0.22, w2 ) ) * 0.5;
	let crater = 1.0 - 0.38 * floorM - 0.18 * small + 0.3 * rimM;
	s.albedo = base * alb * crater * select( 1.0, 0.7, moon );
	s.rough = 0.9;
	return s;
}

// Gas giant: latitude bands warped by fractal noise, finer streaks along the bands, two oval storms
fn bodySurfGas( q: vec3f, off: vec3f, seed: u32, hue: f32 ) -> BodySurf {
	var s = bodySurfNew();
	let warp = mx_fractal_noise_float3( q * vec3f( 2.4, 1.1, 2.4 ) + off, 4, 2.0, 0.55 );
	let streak = mx_fractal_noise_float3( q * vec3f( 2.0, 16.0, 2.0 ) + off * 0.7, 3, 2.0, 0.5 );
	let y = q.y * 7.0 + 0.9 * warp;
	let band = smoothstep( 0.15, 0.85, 0.5 + 0.5 * sin( y * 2.0 ) ) * 0.85 + 0.3 * streak;
	let hc = bodyHueColor( hue );
	let colA = mix( vec3f( 0.9, 0.75, 0.55 ), hc, 0.45 );
	let colB = mix( vec3f( 0.3, 0.18, 0.12 ), hc * 0.4, 0.5 );
	var col = mix( colB, colA, clamp( band, 0.0, 1.0 ) );
	let lon = atan2( q.z, q.x );
	for ( var j = 0u; j < 2u; j ++ ) {
		let hh = hash33( vec3f( f32( seed ), f32( j ), 91.0 ) );
		let lat0 = ( hh.x - 0.5 ) * 1.1;
		let lon0 = hh.y * TWO_PI;
		var dl = lon - lon0;
		dl = dl - TWO_PI * floor( ( dl + PI ) / TWO_PI );
		let e = pow2( dl * sqrt( max( 1.0 - lat0 * lat0, 0.05 ) ) / ( 0.2 + 0.18 * hh.z ) ) + pow2( ( q.y - lat0 ) / ( 0.07 + 0.05 * hh.z ) );
		let storm = exp( - e );
		let swirl = 0.5 + 0.5 * sin( 6.0 * atan2( q.y - lat0, dl * 0.5 ) + 5.0 * sqrt( e ) );
		col = mix( col, mix( vec3f( 0.85, 0.35, 0.2 ), vec3f( 0.95, 0.88, 0.75 ), swirl ), storm * 0.75 );
	}
	s.albedo = col * 0.8;
	s.rough = 0.7;
	s.f0 = 0.02;
	return s;
}

// Ocean world: continents from a noise threshold, deep blue sea with a GGX glint, clouds on their
// own rotation, polar ice and a thin blue atmosphere rim
fn bodySurfOcean( q: vec3f, qCloud: vec3f, off: vec3f, hue: f32 ) -> BodySurf {
	var s = bodySurfNew();
	let h = mx_fractal_noise_float3( q * 2.2 + off, 5, 2.0, 0.5 );
	let land = smoothstep( 0.02, 0.07, h );
	let hc = bodyHueColor( hue );
	let landCol = mix( vec3f( 0.17, 0.2, 0.08 ), vec3f( 0.38, 0.3, 0.18 ), smoothstep( 0.1, 0.4, h ) ) * mix( vec3f( 1.0 ), hc * 1.4, 0.25 );
	let deep = mix( vec3f( 0.18, 0.4, 0.48 ), vec3f( 0.01, 0.045, 0.2 ), smoothstep( - 0.35, 0.0, h ) );
	let ice = smoothstep( 0.8, 0.9, abs( q.y ) + 0.12 * h );
	let cloud = smoothstep( 0.05, 0.5, mx_fractal_noise_float3( qCloud * 3.0 + off * 0.5, 5, 2.0, 0.55 ) ) * 0.9;
	var col = mix( deep, landCol, land );
	col = mix( col, vec3f( 0.85, 0.9, 0.95 ), ice );
	col = mix( col, vec3f( 0.92 ), cloud );
	s.albedo = col;
	s.rough = mix( 0.09, 0.85, max( max( land, ice ), cloud ) );
	s.f0 = 0.02;
	s.specMask = ( 1.0 - land ) * ( 1.0 - ice ) * ( 1.0 - cloud );
	s.rimCol = vec3f( 0.25, 0.5, 1.0 ) * 0.9;
	s.rimPow = 3.5;
	return s;
}

// Lava world: black basalt crust, emissive cracks from the Worley edge distance, about 1300 K
fn bodySurfLava( q: vec3f, off: vec3f, hue: f32 ) -> BodySurf {
	var s = bodySurfNew();
	let alb = 0.6 + 0.4 * mx_fractal_noise_float3( q * 4.0 + off, 3, 2.0, 0.5 );
	s.albedo = vec3f( 0.035, 0.03, 0.028 ) * alb;
	let w = mx_worley_noise_vec2_3( q * 4.5 + off, 1.0 );
	let w2 = mx_worley_noise_vec2_3( q * 11.0 + off * 1.9, 1.0 );
	let crack = 1.0 - smoothstep( 0.0, 0.09, w.y - w.x );
	let fine = 1.0 - smoothstep( 0.0, 0.07, w2.y - w2.x );
	let heat = clamp( crack + 0.5 * fine * smoothstep( 0.0, 0.3, crack + 0.3 ), 0.0, 1.0 );
	let pulse = 0.75 + 0.25 * sin( kerrParams.timeM * 0.15 + hash31( off ) * TWO_PI );
	s.emissive = blackbodyColor( 1300.0 ) * heat * 7.0 * pulse * mix( vec3f( 1.0 ), bodyHueColor( hue ) + 0.5, 0.15 );
	s.rough = 0.95;
	return s;
}

// Ice (forks): bright blue-white, fine fractures, high albedo, a cold subsurface-looking rim
fn bodySurfIce( q: vec3f, off: vec3f, hue: f32 ) -> BodySurf {
	var s = bodySurfNew();
	let w = mx_worley_noise_vec2_3( q * 7.0 + off, 1.0 );
	let w2 = mx_worley_noise_vec2_3( q * 17.0 + off * 1.3, 1.0 );
	let crack = ( 1.0 - smoothstep( 0.0, 0.1, w.y - w.x ) ) + 0.6 * ( 1.0 - smoothstep( 0.0, 0.08, w2.y - w2.x ) );
	let tone = mix( vec3f( 0.78, 0.88, 0.98 ), bodyHueColor( hue ), 0.12 );
	let n = 0.9 + 0.1 * mx_fractal_noise_float3( q * 5.0 + off, 3, 2.0, 0.5 );
	s.albedo = mix( tone * n, vec3f( 0.28, 0.46, 0.72 ), clamp( crack, 0.0, 1.0 ) * 0.7 );
	s.rough = 0.25;
	s.f0 = 0.04;
	s.rimCol = vec3f( 0.2, 0.5, 0.95 ) * 0.6;
	s.rimPow = 2.0;
	return s;
}

// Shades the sphere point P (world) with outward normal N seen along V (unit, towards the viewer).
fn bodyShade( i: u32, P: vec3f, N: vec3f, V: vec3f ) -> vec3f {
	let pr = bodies[ 2u * i + 1u ];
	let kind = u32( pr.x + 0.5 );
	let seed = u32( pr.y + 0.5 );
	let hue = pr.z;
	let hh = hash33( vec3f( f32( seed ), 3.0, 17.0 ) );
	let off = hash33( vec3f( f32( seed ), 5.0, 29.0 ) ) * 61.0;
	// spin: a slightly tilted axis, angle timeM * 0.02 + seed; q is N in the body's own frame
	let axis = normalize( vec3f( ( hh.x - 0.5 ) * 0.5, 1.0, ( hh.y - 0.5 ) * 0.5 ) );
	let ang = kerrParams.timeM * 0.02 + f32( seed ) * ( TWO_PI / 16777216.0 );
	let q = bodyRotate( N, axis, - ang );
	let qCloud = bodyRotate( N, axis, - ang * 1.7 - 1.3 );

	var s: BodySurf;
	switch kind {
		case BODY_GAS: { s = bodySurfGas( q, off, seed, hue ); }
		case BODY_ICE: { s = bodySurfIce( q, off, hue ); }
		case BODY_OCEAN: { s = bodySurfOcean( q, qCloud, off, hue ); }
		case BODY_LAVA: { s = bodySurfLava( q, off, hue ); }
		case BODY_MOON: { s = bodySurfRocky( q, off, hue, true ); }
		default: { s = bodySurfRocky( q, off, hue, false ); }
	}

	var irr = vec3f( 0.0 ); // sum of light colour * cos / d^2
	var spec = vec3f( 0.0 );
	let a = s.rough * s.rough;
	let a2 = a * a;
	for ( var k = 0u; k < LIGHT_COUNT; k ++ ) {
		let Lv = traceParams.lightPos[ k ].xyz - P;
		let d2 = max( dot( Lv, Lv ), 1.0 );
		let L = Lv * inverseSqrt( d2 );
		let ndl = dot( N, L );
		if ( ndl <= 0.0 ) { continue; }
		let E = traceParams.lightCol[ k ].rgb * ( ndl / d2 );
		irr += E;
		let H = normalize( L + V );
		let ndh = max( dot( N, H ), 0.0 );
		let ldh = max( dot( L, H ), 0.05 );
		let dd = ndh * ndh * ( a2 - 1.0 ) + 1.0;
		let D = a2 / ( PI * dd * dd );
		let F = s.f0 + ( 1.0 - s.f0 ) * pow5( 1.0 - ldh );
		spec += E * ( D * F * 0.25 / ( ldh * ldh ) );
	}

	let mu = max( dot( N, V ), 0.0 );
	let rim = s.rimCol * pow( 1.0 - mu, s.rimPow ) * ( irr + vec3f( AMBIENT ) * 20.0 ) * INV_PI;
	let ambient = vec3f( 0.7, 0.85, 1.0 ) * AMBIENT;
	var col = s.albedo * ( irr * INV_PI + ambient ) + spec * s.specMask + rim + s.emissive;
	if ( kind == BODY_GAS ) { col = col * ( 0.45 + 0.55 * mu ); } // limb darkening
	return col;
}
`,
	} );

}
