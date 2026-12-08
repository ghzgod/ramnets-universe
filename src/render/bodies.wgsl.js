import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { kerrModule } from '../physics/kerr.js';

// Planets, forks, moons and wormholes for the tracer.
//
// Bodies live in a storage buffer, two vec4f per body:
//   [ 2 i ]     centre.xyz (world), radius
//   [ 2 i + 1 ] kind, seed, hue, flags
// bodiesAux ( written by Trace, four vec4f per body ): [ 4 i ] centre of the previous frame ( xyz ),
// [ 4 i + 1 .. 3 ] for a wormhole the rows of the rotation that takes a world direction to the sky
// lookup of its destination ( the destination account's seed rotation relative to the current sky ).
// `kind` is the enum below (stored as a float). It is NOT the seed.js surface index: that one has no
// slot for moons and wormholes, so the tracer owns this numbering. `seed` is the repo hash reduced to
// 24 bits (a float32 holds those exactly). `hue` is 0..1: the palette position inside the archetype's own range.
// `flags` is a packed integer ( exact in a float32 ): bit 0 ring, bits 1..4 ring inner radius index, bits 5..8 ring
// outer radius index, bits 9..12 the variant ( inner = 1.4 + 0.4 i / 15, outer = 2.0 + 0.6 j / 15 body radii ); seed.js ringFlags() writes it.
//
// Lighting: the accretion disk is the only real light. The CPU hands the tracer a ring of
// LIGHT_COUNT point lights sampling the disk (traceParams.lightPos / lightCol, colour already times
// intensity); each surface gets Lambert plus GGX per light and a tiny cool ambient. The hole shadows
// nothing, the disk lights are mostly not occluded.

// ROCKY is the BARREN archetype, OCEAN the TERRAN one ( the numbers keep their meaning ); 7 and up are the newer worlds
export const BODY_KIND = { ROCKY: 0, GAS: 1, ICE: 2, OCEAN: 3, LAVA: 4, MOON: 5, WORMHOLE: 6, WATER: 7, DESERT: 8, HAZE: 9, ICEGIANT: 10, CITY: 11, CRYSTAL: 12, EYEBALL: 13 };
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
const BODY_WATER: u32 = ${ BODY_KIND.WATER }u;
const BODY_DESERT: u32 = ${ BODY_KIND.DESERT }u;
const BODY_HAZE: u32 = ${ BODY_KIND.HAZE }u;
const BODY_ICEGIANT: u32 = ${ BODY_KIND.ICEGIANT }u;
const BODY_CITY: u32 = ${ BODY_KIND.CITY }u;
const BODY_CRYSTAL: u32 = ${ BODY_KIND.CRYSTAL }u;
const BODY_EYEBALL: u32 = ${ BODY_KIND.EYEBALL }u;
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
	night: vec3f, // emission that only shows where little disk light arrives ( city lights )
	nrm: vec3f, // shading normal override ( crystal facets ), used when nrmW > 0
	nrmW: f32,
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
	s.night = vec3f( 0.0 );
	s.nrm = vec3f( 0.0, 1.0, 0.0 );
	s.nrmW = 0.0;
	return s;
}

// three-stop palette over p in 0..1
fn bodyPal3( p: f32, a: vec3f, b: vec3f, c: vec3f ) -> vec3f {
	let t = clamp( p, 0.0, 1.0 ) * 2.0;
	return mix( mix( a, b, clamp( t, 0.0, 1.0 ) ), c, clamp( t - 1.0, 0.0, 1.0 ) );
}

// the body's spin axis: a slightly tilted +Y, shared by the surface rotation and the ring plane
fn bodyAxis( seed: u32 ) -> vec3f {
	let hh = hash33( vec3f( f32( seed ), 3.0, 17.0 ) );
	return normalize( vec3f( ( hh.x - 0.5 ) * 0.5, 1.0, ( hh.y - 0.5 ) * 0.5 ) );
}

fn bodyRingInner( flags: u32 ) -> f32 { return 1.4 + 0.4 * f32( ( flags >> 1u ) & 15u ) / 15.0; }
fn bodyRingOuter( flags: u32 ) -> f32 { return 2.0 + 0.6 * f32( ( flags >> 5u ) & 15u ) / 15.0; }

// Spiral storm at ( lat0 = height q.y, lon0 ) of the unit sphere point qc: x = cloud density with a clear eye, y = 0..1 inside
fn bodyCyclone( qc: vec3f, lat0: f32, lon0: f32, size: f32, arms: f32 ) -> vec2f {
	let lon = atan2( qc.z, qc.x );
	var dl = lon - lon0;
	dl = dl - TWO_PI * floor( ( dl + PI ) / TWO_PI );
	let dx = dl * sqrt( max( 1.0 - lat0 * lat0, 0.05 ) );
	let dy = qc.y - lat0;
	let r = length( vec2f( dx, dy ) ) / size;
	let th = atan2( dy, dx );
	let sp = 0.5 + 0.5 * sin( arms * ( th - 1.6 * log( r + 0.12 ) ) );
	let body = exp( - r * r * 0.7 ) * ( 0.3 + 0.7 * sp ) * smoothstep( 0.06, 0.3, r );
	return vec2f( body, exp( - r * r * 0.7 ) );
}

// Voronoi cells: f1 = distance to the nearest feature point, edge = F2 - F1, id = that cell's random triple
struct BodyVor { f1: f32, edge: f32, id: vec3f };

fn bodyVoronoi( p: vec3f ) -> BodyVor {
	let i = vec3i( floor( p ) );
	let f = fract( p );
	var d1 = 1e9;
	var d2 = 1e9;
	var id = vec3f( 0.0 );
	for ( var z = - 1; z <= 1; z ++ ) { for ( var y = - 1; y <= 1; y ++ ) { for ( var x = - 1; x <= 1; x ++ ) {
		let c = vec3i( x, y, z );
		let h = ihash3( i + c );
		let hv = vec3f( u32ToUnit( h.x ), u32ToUnit( h.y ), u32ToUnit( h.z ) );
		let o = vec3f( c ) + hv * 0.9 + 0.05 - f;
		let d = dot( o, o );
		if ( d < d1 ) { d2 = d1; d1 = d; id = hv; } else if ( d < d2 ) { d2 = d; }
	} } }
	var v: BodyVor;
	v.f1 = sqrt( d1 );
	v.edge = sqrt( d2 ) - v.f1;
	v.id = id;
	return v;
}

// Barren ( rocky ) and moon: bright regolith ( grey, or reddish iron by variant ), crisp Worley craters ( dark floor, lit
// rim ), and ray systems thrown out by two fresh craters. vr: x = crater density, y = crater size, z = brightness
fn bodySurfRocky( q: vec3f, off: vec3f, p: f32, moon: bool, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let iron = ( v & 1u ) == 1u;
	let tone = select( bodyPal3( p, vec3f( 0.55, 0.54, 0.52 ), vec3f( 0.52, 0.48, 0.42 ), vec3f( 0.48, 0.5, 0.54 ) ), bodyPal3( p, vec3f( 1.0, 0.62, 0.34 ), vec3f( 0.95, 0.55, 0.3 ), vec3f( 0.95, 0.78, 0.5 ) ), iron );
	let base = select( tone * ( 0.85 + 0.3 * vr.z ) * select( 1.0, 1.6, iron ), vec3f( 0.42, 0.37, 0.32 ), moon );
	let alb = 0.75 + 0.5 * mx_fractal_noise_float3( q * 3.0 + off, 4, 2.0, 0.5 );
	let dens = select( mix( 0.0, 0.35, vr.x ), 0.1, moon );
	let mask = smoothstep( - 0.15 - dens, 0.25 - dens, mx_fractal_noise_float3( q * 2.0 + off * 1.3, 2, 2.0, 0.5 ) );
	let sz = select( mix( 4.0, 7.5, vr.y ), 5.0, moon );
	let w1 = mx_worley_noise_vec2_3( q * sz + off, 1.0 ).x;
	let w2 = mx_worley_noise_vec2_3( q * sz * 2.4 + off * 1.7, 1.0 ).x;
	let floorM = ( 1.0 - smoothstep( 0.16, 0.3, w1 ) ) * mask;
	let rimM = smoothstep( 0.27, 0.32, w1 ) * ( 1.0 - smoothstep( 0.32, 0.4, w1 ) ) * mask;
	let small = ( 1.0 - smoothstep( 0.1, 0.22, w2 ) ) * 0.5;
	var crater = 1.0 - 0.5 * floorM - 0.2 * small + 0.5 * rimM;
	// two fresh craters with bright rays
	for ( var j = 0u; j < 2u; j ++ ) {
		let c0 = normalize( hash33( vec3f( f32( j ) + vr.x * 10.0, vr.y * 7.0, 3.0 ) ) - 0.5 + vec3f( 0.001 ) );
		let th = acos( clamp( dot( q, c0 ), - 1.0, 1.0 ) );
		let t1 = normalize( cross( c0, vec3f( 0.0, 1.0, 0.01 ) ) );
		let t2 = cross( c0, t1 );
		let phi = atan2( dot( q, t2 ), dot( q, t1 ) );
		let ray = pow( 0.5 + 0.5 * sin( phi * 9.0 + 6.0 * hash11( f32( j ) + vr.z * 13.0 ) + 4.0 * sin( phi * 3.0 ) ), 3.0 ) * exp( - th * 2.4 ) * smoothstep( 0.1, 0.16, th );
		let bowl = 1.0 - smoothstep( 0.07, 0.1, th );
		let rimc = smoothstep( 0.1, 0.115, th ) * ( 1.0 - smoothstep( 0.115, 0.15, th ) );
		crater = crater * ( 1.0 + 0.9 * ray + 0.45 * rimc ) * ( 1.0 - 0.55 * bowl );
	}
	s.albedo = base * alb * crater * select( 1.0, 0.8, moon );
	s.rough = 0.9;
	return s;
}

// Gas giant: latitude bands warped by fractal noise, fine streaks, storms. The variant picks the palette and the storms:
// 0 cream and rust with two red ovals, 1 pale gold and smooth with one small oval, 2 brick red with pale zones and white
// ovals, 3 slate teal with one dark spot. vr: x = band count, y = contrast
fn bodySurfGas( q: vec3f, off: vec3f, seed: u32, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v & 3u;
	let warp = mx_fractal_noise_float3( q * vec3f( 2.4, 1.1, 2.4 ) + off, 4, 2.0, 0.55 );
	let streak = mx_fractal_noise_float3( q * vec3f( 2.0, 16.0, 2.0 ) + off * 0.7, 3, 2.0, 0.5 );
	let y = q.y * mix( 4.0, 10.0, vr.x ) * select( 1.0, 0.7, vm == 1u ) + 0.9 * warp;
	var contrast = mix( 0.5, 0.95, vr.y );
	if ( vm == 1u ) { contrast = 0.7; }
	if ( vm == 2u ) { contrast = 1.0; }
	let band = smoothstep( 0.15, 0.85, 0.5 + 0.5 * sin( y * 2.0 ) ) * contrast + 0.3 * streak;
	var colA = vec3f( 0.92, 0.8, 0.62 );
	var colB = vec3f( 0.36, 0.22, 0.14 );
	if ( vm == 1u ) { colA = vec3f( 0.92, 0.8, 0.52 ); colB = vec3f( 0.55, 0.4, 0.22 ); }
	if ( vm == 2u ) { colA = vec3f( 0.92, 0.74, 0.62 ); colB = vec3f( 0.4, 0.09, 0.06 ); }
	if ( vm == 3u ) { colA = vec3f( 0.7, 0.8, 0.82 ); colB = vec3f( 0.16, 0.28, 0.34 ); }
	let tint = bodyHueColor( p ) * 0.9 + 0.1;
	colA = mix( colA, colA * tint, 0.18 );
	colB = mix( colB, colB * tint, 0.18 );
	var col = mix( colB, colA, clamp( band, 0.0, 1.0 ) );
	let lon = atan2( q.z, q.x );
	var nStorm = 2u;
	if ( vm == 1u ) { nStorm = 1u; }
	if ( vm == 2u ) { nStorm = 3u; }
	if ( vm == 3u ) { nStorm = 1u; }
	var stormA = vec3f( 0.85, 0.35, 0.2 );
	var stormB = vec3f( 0.95, 0.88, 0.75 );
	if ( vm == 1u ) { stormA = vec3f( 0.98, 0.94, 0.85 ); stormB = vec3f( 0.8, 0.7, 0.55 ); }
	if ( vm == 2u ) { stormA = vec3f( 0.98, 0.96, 0.92 ); stormB = vec3f( 0.9, 0.82, 0.76 ); }
	if ( vm == 3u ) { stormA = vec3f( 0.03, 0.07, 0.14 ); stormB = vec3f( 0.12, 0.2, 0.3 ); }
	for ( var j = 0u; j < nStorm; j ++ ) {
		let hh = hash33( vec3f( f32( seed ), f32( j ), 91.0 ) );
		let lat0 = ( hh.x - 0.5 ) * 1.1;
		let lon0 = hh.y * TWO_PI;
		var dl = lon - lon0;
		dl = dl - TWO_PI * floor( ( dl + PI ) / TWO_PI );
		let size = select( 0.2 + 0.18 * hh.z, 0.28 + 0.2 * hh.z, vm == 3u ) * select( 1.0, 0.6, vm == 1u );
		let e = pow2( dl * sqrt( max( 1.0 - lat0 * lat0, 0.05 ) ) / size ) + pow2( ( q.y - lat0 ) / ( size * 0.4 ) );
		let storm = exp( - e );
		let swirl = 0.5 + 0.5 * sin( 6.0 * atan2( q.y - lat0, dl * 0.5 ) + 5.0 * sqrt( e ) );
		col = mix( col, mix( stormA, stormB, swirl ), storm * 0.8 );
	}
	s.albedo = col * 0.8;
	s.rough = 0.7;
	s.f0 = 0.02;
	return s;
}

// Terran ( the earthlike one, at most one per system ): continents with greens, olive, tan deserts and grey-brown
// mountains, snow on high ground and the poles, deep blue sea on lighter shelves, banded cloud fields, a thin blue rim.
// vr: x = land fraction, y = cloud cover
fn bodySurfTerran( q: vec3f, qCloud: vec3f, off: vec3f, p: f32, vr: vec3f ) -> BodySurf {
	var s = bodySurfNew();
	let h = mx_fractal_noise_float3( q * 2.2 + off, 5, 2.0, 0.5 );
	let thr = mix( - 0.26, - 0.1, vr.x );
	let e = h - thr;
	let land = smoothstep( 0.0, 0.03, e );
	let lat = abs( q.y );
	let dry = exp( - pow2( ( lat - 0.33 ) / 0.2 ) );
	let wet = 0.5 + 0.5 * sin( h * 17.0 + off.x );
	let green = mix( vec3f( 0.06, 0.15, 0.045 ), vec3f( 0.2, 0.27, 0.07 ), wet );
	let tanC = mix( vec3f( 0.5, 0.4, 0.22 ), vec3f( 0.4, 0.28, 0.15 ), wet );
	var landCol = mix( green, tanC, clamp( dry * 1.1 + ( 1.0 - wet ) * 0.15 + 0.3 * smoothstep( 0.0, 0.1, p - 0.5 ), 0.0, 1.0 ) );
	landCol = mix( landCol, vec3f( 0.26, 0.23, 0.2 ), 0.75 * smoothstep( 0.45, 0.85, e ) );
	landCol = mix( landCol, vec3f( 0.92 ), smoothstep( 1.0, 1.2, e + 0.4 * smoothstep( 0.6, 1.0, lat ) ) );
	landCol = mix( vec3f( 0.62, 0.56, 0.4 ), landCol, smoothstep( 0.01, 0.06, e ) );
	let shelf = smoothstep( - 0.22, 0.0, e );
	let ocean = mix( vec3f( 0.008, 0.035, 0.16 ), vec3f( 0.07, 0.38, 0.5 ), shelf * shelf );
	let ice = smoothstep( 0.8, 0.9, lat + 0.12 * h );
	let lo = mix( 0.62, 0.42, vr.y );
	let cloud = smoothstep( lo, lo + 0.45, mx_fractal_noise_float3( qCloud * vec3f( 2.6, 3.8, 2.6 ) + off * 0.5, 5, 2.0, 0.55 ) ) * 0.7;
	var col = mix( ocean, landCol, land );
	col = mix( col, vec3f( 0.88, 0.92, 0.96 ), ice );
	col = mix( col, vec3f( 0.93 ), cloud );
	s.albedo = col;
	s.rough = mix( 0.09, 0.85, max( max( land, ice ), cloud ) );
	s.f0 = 0.02;
	s.specMask = ( 1.0 - land ) * ( 1.0 - ice ) * ( 1.0 - cloud );
	s.rimCol = vec3f( 0.25, 0.5, 1.0 ) * 0.9;
	s.rimPow = 3.5;
	return s;
}

// Water world: a global ocean in one of three colours, and one of three skies by variant: 0 two big cyclones, 1 long
// banded streaks over an island chain, 2 sparse small clouds with a few islands. vr: x = island density, y = cloud cover
fn bodySurfWater( q: vec3f, qCloud: vec3f, off: vec3f, seed: u32, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v % 3u;
	let h = mx_fractal_noise_float3( q * 3.4 + off, 4, 2.0, 0.5 );
	var thr = 9.0;
	if ( vm == 1u ) { thr = 0.34 - 0.05 * vr.x; }
	if ( vm == 2u ) { thr = 0.5 - 0.06 * vr.x; }
	let island = smoothstep( thr, thr + 0.05, h );
	let shallow = smoothstep( thr - 0.2, thr, h );
	var deep = vec3f( 0.0, 0.035, 0.2 );
	var shal = vec3f( 0.08, 0.3, 0.6 );
	if ( vm == 1u ) { deep = vec3f( 0.0, 0.15, 0.2 ); shal = vec3f( 0.1, 0.6, 0.58 ); }
	if ( vm == 2u ) { deep = vec3f( 0.05, 0.17, 0.13 ); shal = vec3f( 0.36, 0.52, 0.42 ); }
	let sand = vec3f( 0.6, 0.55, 0.38 );
	var col = mix( deep, shal, shallow * 0.9 );
	col = mix( col, mix( sand, vec3f( 0.14, 0.26, 0.1 ), smoothstep( thr + 0.05, thr + 0.2, h ) ), island );
	var cloud = 0.0;
	if ( vm == 0u ) {
		cloud = smoothstep( 0.05, 0.6, mx_fractal_noise_float3( qCloud * vec3f( 2.2, 3.6, 2.2 ) + off * 0.5, 4, 2.0, 0.55 ) ) * 0.3;
		for ( var j = 0u; j < 2u; j ++ ) {
			let hh = hash33( vec3f( f32( seed ), f32( j ), 133.0 ) );
			let cy = bodyCyclone( qCloud, ( hh.x - 0.5 ) * 1.1, hh.y * TWO_PI, 0.4 + 0.12 * hh.z, 3.0 + floor( hh.z * 3.0 ) );
			cloud = max( cloud * ( 1.0 - 0.6 * cy.y ), cy.x * 1.25 );
		}
	} else if ( vm == 1u ) {
		let st = mx_fractal_noise_float3( qCloud * vec3f( 0.9, 9.0, 0.9 ) + off * 0.5, 3, 2.0, 0.55 );
		cloud = smoothstep( 0.0, 0.45, st ) * 0.85;
	} else {
		cloud = smoothstep( 0.32, 0.6, mx_fractal_noise_float3( qCloud * 4.0 + off * 0.5, 3, 2.0, 0.55 ) ) * 0.8;
	}
	cloud = clamp( cloud, 0.0, 0.95 );
	s.albedo = mix( col, vec3f( 0.94 ), cloud );
	s.rough = mix( 0.08, 0.8, max( island, cloud ) );
	s.f0 = 0.02;
	s.specMask = ( 1.0 - island ) * ( 1.0 - cloud );
	s.rimCol = mix( vec3f( 0.2, 0.5, 1.0 ), vec3f( 0.35, 0.8, 0.7 ), f32( vm == 1u ) ) * 0.8;
	s.rimPow = 3.2;
	return s;
}

// Desert: dune seas ( ridged sine ripples bent by noise ), mesas with dark cliff edges ( Worley plateaus ) and dry
// canyon lines, over ochre / rust / pale rose; a thin dusty rim. vr: x = dune scale, y = mesa density, z = canyon density
fn bodySurfDesert( q: vec3f, off: vec3f, p: f32, vr: vec3f ) -> BodySurf {
	var s = bodySurfNew();
	let region = mx_fractal_noise_float3( q * 2.0 + off, 4, 2.0, 0.55 );
	let cA = bodyPal3( p, vec3f( 0.42, 0.26, 0.09 ), vec3f( 0.15, 0.15, 0.26 ), vec3f( 0.12, 0.2, 0.05 ) );
	let cB = bodyPal3( p, vec3f( 0.84, 0.64, 0.32 ), vec3f( 0.46, 0.48, 0.64 ), vec3f( 0.5, 0.55, 0.18 ) );
	var col = mix( cA, cB, smoothstep( - 0.35, 0.3, region ) );
	let dir = normalize( vec3f( 1.0, 0.3 + vr.x, 0.6 ) );
	let wob = mx_fractal_noise_float3( q * 3.0 + off * 0.6, 2, 2.0, 0.5 );
	let ripple = 0.5 + 0.5 * sin( ( dot( q, dir ) * mix( 50.0, 90.0, vr.x ) ) + 3.5 * wob + 2.0 * region );
	col *= 0.68 + 0.5 * ripple;
	let w = mx_worley_noise_vec2_3( q * mix( 3.0, 5.0, vr.y ) + off, 0.8 );
	let mesaOn = smoothstep( 0.2, 0.35, mx_fractal_noise_float3( q * 1.7 + off * 0.9, 2, 2.0, 0.5 ) + mix( 0.2, - 0.15, vr.y ) );
	let top = ( 1.0 - smoothstep( 0.24, 0.3, w.x ) ) * mesaOn;
	let cliff = smoothstep( 0.3, 0.34, w.x ) * ( 1.0 - smoothstep( 0.34, 0.42, w.x ) ) * mesaOn;
	col = mix( col, cB * 1.2, top * 0.75 );
	col *= 1.0 - 0.6 * cliff;
	let canyon = 1.0 - smoothstep( 0.0, 0.035 + 0.02 * vr.z, abs( wob + 0.05 * region ) );
	col = mix( col, cA * 0.3, canyon * 0.85 * ( 1.0 - top ) );
	let polar = smoothstep( 0.86, 0.96, abs( q.y ) );
	col = mix( col, vec3f( 0.82, 0.76, 0.7 ), polar * 0.7 );
	s.albedo = col;
	s.rough = 0.92;
	s.rimCol = bodyPal3( p, vec3f( 0.7, 0.5, 0.25 ), vec3f( 0.7, 0.35, 0.2 ), vec3f( 0.75, 0.55, 0.5 ) ) * 0.5;
	s.rimPow = 3.0;
	return s;
}

// Haze world ( Venus ): no surface, a soft glowing cloud deck with a subtle shear swirl and a strong limb glow, yellow-white
// or greenish by variant. vr: x = swirl scale, y = band scale
fn bodySurfHaze( q: vec3f, off: vec3f, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let sh = q.y * 1.6 + kerrParams.timeM * 0.004;
	let cs = cos( sh );
	let sn = sin( sh );
	let qh = vec3f( q.x * cs - q.z * sn, q.y, q.x * sn + q.z * cs );
	let w1 = mx_fractal_noise_float3( qh * 1.5 + off, 3, 2.0, 0.55 );
	let w2 = mx_fractal_noise_float3( qh * mix( 2.0, 3.2, vr.x ) + w1 * 1.6 + off * 0.7, 4, 2.0, 0.6 );
	let bands = 0.5 + 0.5 * sin( q.y * mix( 5.0, 9.0, vr.y ) + 4.0 * w2 );
	let green = ( v & 1u ) == 1u;
	let cA = select( vec3f( 0.85, 0.7, 0.36 ), vec3f( 0.66, 0.78, 0.42 ), green );
	let cB = select( vec3f( 0.96, 0.86, 0.56 ), vec3f( 0.82, 0.92, 0.64 ), green );
	let col = mix( cA * 0.86, cB, smoothstep( - 0.3, 0.5, w2 + 0.2 * ( bands - 0.5 ) ) );
	s.albedo = col * 0.72;
	s.emissive = col * 0.02;
	s.rough = 0.95;
	s.f0 = 0.0;
	s.rimCol = cB * 1.0;
	s.rimPow = 1.6;
	return s;
}

// Ice giant: smooth cyan to indigo, faint bands and one dark storm spot with a bright companion streak.
// vr: x = band count, y = storm latitude, z = storm size; p picks cyan / azure / indigo
fn bodySurfIceGiant( q: vec3f, off: vec3f, seed: u32, p: f32, vr: vec3f ) -> BodySurf {
	var s = bodySurfNew();
	let warp = mx_fractal_noise_float3( q * vec3f( 1.6, 0.9, 1.6 ) + off, 3, 2.0, 0.5 );
	let fine = mx_fractal_noise_float3( q * vec3f( 1.5, 11.0, 1.5 ) + off * 0.7, 2, 2.0, 0.5 );
	let b = 0.5 + 0.5 * sin( q.y * mix( 5.0, 11.0, vr.x ) + 1.3 * warp + 0.3 * fine );
	let cA = bodyPal3( p, vec3f( 0.3, 0.72, 0.8 ), vec3f( 0.22, 0.45, 0.8 ), vec3f( 0.2, 0.22, 0.62 ) );
	let cB = bodyPal3( p, vec3f( 0.42, 0.82, 0.86 ), vec3f( 0.35, 0.58, 0.9 ), vec3f( 0.32, 0.36, 0.76 ) );
	var col = mix( cA, cB, b * 0.65 + 0.35 * smoothstep( - 0.2, 0.3, fine ) );
	let lat0 = ( vr.y - 0.5 ) * 0.9;
	let lon0 = hash11( f32( seed ) * 0.37 ) * TWO_PI;
	let lon = atan2( q.z, q.x );
	var dl = lon - lon0;
	dl = dl - TWO_PI * floor( ( dl + PI ) / TWO_PI );
	let sz = 0.18 + 0.1 * vr.z;
	let e = pow2( dl * sqrt( max( 1.0 - lat0 * lat0, 0.05 ) ) / sz ) + pow2( ( q.y - lat0 ) / ( sz * 0.55 ) );
	let storm = exp( - e );
	let comp = exp( - pow2( ( dl - 0.45 * sz - 0.3 ) / ( sz * 0.9 ) ) - pow2( ( q.y - lat0 - 0.5 * sz ) / ( sz * 0.14 ) ) );
	col = mix( col, cA * 0.2, storm * 0.85 );
	col = mix( col, vec3f( 0.85, 0.95, 1.0 ), comp * 0.5 );
	s.albedo = col * 0.9;
	s.rough = 0.75;
	s.f0 = 0.02;
	s.rimCol = cB * 0.7;
	s.rimPow = 2.2;
	return s;
}

// City world: a grey-ochre urban crust ( districts, dark arterial lines, coast, a dark sea ), and on the night side a network
// of warm city lights: a glow over the sprawl, bright filaments along the arterials, and a lattice of points up close. The
// sprawl follows a noise ( dense clusters, a sparse halo, empty wilderness ). The variant picks the light colour.
// vr: x = sea level, y = sprawl scale, z = lattice scale
// City districts: Voronoi regions ( about 6 per unit radius ), each with its own grid orientation in a local frame.
struct CityReg { id: vec3f, cen: vec3f, edge: f32 };

fn bodyCityRegion( p: vec3f ) -> CityReg {
	let i = vec3i( floor( p ) );
	let f = fract( p );
	var d1 = 1e9;
	var d2 = 1e9;
	var r: CityReg;
	for ( var z = - 1; z <= 1; z ++ ) { for ( var y = - 1; y <= 1; y ++ ) { for ( var x = - 1; x <= 1; x ++ ) {
		let c = vec3i( x, y, z );
		let h = ihash3( i + c );
		let hv = vec3f( u32ToUnit( h.x ), u32ToUnit( h.y ), u32ToUnit( h.z ) );
		let o = vec3f( c ) + hv * 0.9 + 0.05 - f;
		let d = dot( o, o );
		if ( d < d1 ) { d2 = d1; d1 = d; r.id = hv; r.cen = vec3f( i + c ) + hv * 0.9 + 0.05; } else if ( d < d2 ) { d2 = d; }
	} } }
	r.edge = sqrt( d2 ) - sqrt( d1 );
	return r;
}

// one grid scale: thin line mask in x, a per-cell hash in yzw
fn bodyCityGrid( g: vec2f, cells: f32, seedv: f32 ) -> vec4f {
	let G = g * cells;
	let fc = fract( G );
	let e = min( min( fc.x, 1.0 - fc.x ), min( fc.y, 1.0 - fc.y ) );
	let h = hash33( vec3f( floor( G ), seedv ) );
	return vec4f( 1.0 - smoothstep( 0.02, 0.04, e ), h );
}

// one scale of night lights: tiny soft dots, lit only where the cell hash is under prob; a subpixel scale falls back to the mean
fn bodyCityDots( g: vec2f, cells: f32, seedv: f32, prob: f32, px: f32 ) -> f32 {
	let G = g * cells;
	let h = hash33( vec3f( floor( G ), seedv ) );
	let d = length( fract( G ) - 0.5 - ( h.xy - 0.5 ) * 0.5 );
	let bright = 0.6 + 0.8 * fract( h.x * 7.3 );
	let dotv = exp( - d * d * 35.0 ) * step( h.z, prob ) * bright;
	return mix( prob * 0.05, dotv, smoothstep( 1.2, 2.5, px ) );
}

// City: graphite sprawl under a megacity density field, fine low-contrast street grids ( three nested scales ) in local
// district frames, soft arcology nodes. Night: point lights only. Noise: 8 fractal octaves ( warp 2, sea 3, density 3 ) and
// one 27-cell Voronoi. Variants: 0 blue-steel with cyan lights, 1 warm graphite with amber lights and arc chains, 2 slate with orange, 3 sandy with cold white.
fn bodySurfCity( q: vec3f, off: vec3f, p: f32, vr: vec3f, v: u32, cellPx: f32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v & 3u;
	let h = mx_fractal_noise_float3( q * 2.3 + off, 3, 2.0, 0.5 );
	let lvl = mix( - 0.62, - 0.5, vr.x );
	let sea = 1.0 - smoothstep( lvl, lvl + 0.04, h );
	let coast = exp( - pow2( ( h - lvl - 0.08 ) / 0.1 ) ) * ( 1.0 - sea );
	let mega = mx_fractal_noise_float3( q * 2.4 + off * 1.9, 3, 2.0, 0.55 );
	let dens = clamp( smoothstep( - 0.3, 0.35, mega ), 0.0, 1.0 );
	// districts: warped Voronoi regions, grid frame at each region's centre
	let w1 = mx_fractal_noise_float3( q * 2.6 + off * 0.7, 2, 2.0, 0.5 );
	let pw = q * 6.0 + off + vec3f( w1, w1 * 0.6, - w1 * 0.8 ) * 0.7;
	let rg = bodyCityRegion( pw );
	let qc = normalize( ( rg.cen - off ) / 6.0 );
	let rf = select( vec3f( 0.0, 1.0, 0.0 ), vec3f( 1.0, 0.0, 0.0 ), abs( qc.y ) > 0.9 );
	let t1 = normalize( cross( qc, rf ) );
	let t2 = cross( qc, t1 );
	let ang = rg.id.x * 3.14159;
	let e1 = t1 * cos( ang ) + t2 * sin( ang );
	let e2 = cross( qc, e1 );
	let g = vec2f( dot( q, e1 ), dot( q, e2 ) );
	let pxU = cellPx * mix( 26.0, 46.0, vr.z );
	let px1 = pxU / 30.0;
	let px2 = pxU / 120.0;
	let px3 = pxU / 480.0;
	let f1 = smoothstep( 1.5, 4.0, px1 );
	let f2 = smoothstep( 1.5, 4.0, px2 );
	let f3 = smoothstep( 1.5, 4.0, px3 );
	let sd = rg.id.y * 97.0;
	let g1 = bodyCityGrid( g, 30.0, sd + 1.0 );
	let g2 = bodyCityGrid( g, 120.0, sd + 2.0 );
	let g3 = bodyCityGrid( g, 480.0, sd + 3.0 );
	var lo = vec3f( 0.04, 0.07, 0.14 );
	var hi = vec3f( 0.1, 0.15, 0.25 );
	var lightCol = vec3f( 0.3, 0.85, 1.0 );
	if ( vm == 1u ) { lo = vec3f( 0.06, 0.07, 0.07 ); hi = vec3f( 0.17, 0.2, 0.2 ); lightCol = vec3f( 1.0, 0.6, 0.15 ); }
	if ( vm == 2u ) { lo = vec3f( 0.04, 0.05, 0.058 ); hi = vec3f( 0.12, 0.13, 0.15 ); lightCol = vec3f( 1.0, 0.65, 0.2 ); }
	if ( vm == 3u ) { lo = vec3f( 0.16, 0.15, 0.11 ); hi = vec3f( 0.42, 0.39, 0.3 ); lightCol = vec3f( 0.8, 0.9, 1.0 ); }
	// network map: great-circle arcs linking nodes ( variant 1 )
	var arcB = 0.0;
	if ( vm == 1u ) {
		for ( var k = 0; k < 6; k ++ ) {
			let A = normalize( hash33( vec3f( f32( k ), off.x, 1.0 ) ) * 2.0 - 1.0 );
			let B = normalize( A + 1.1 * normalize( hash33( vec3f( f32( k ), off.y, 2.0 ) ) * 2.0 - 1.0 ) );
			let nn = normalize( cross( A, B ) );
			let mid = normalize( A + B );
			let on = step( dot( A, mid ), dot( q, mid ) );
			arcB = max( arcB, ( 1.0 - smoothstep( 0.006, 0.016, abs( dot( q, nn ) ) ) ) * on );
			arcB = max( arcB, max( 1.0 - smoothstep( 0.02, 0.06, length( q - A ) ), 1.0 - smoothstep( 0.02, 0.06, length( q - B ) ) ) );
		}
	}
	let node = exp( - pow2( length( q - qc ) / 0.02 ) ) * step( 0.93, rg.id.z );
	// day: graphite, lighter in dense sprawl, grid texture at +-8 %
	let avenue = 1.0 - smoothstep( 0.0, 0.05, rg.edge );
	var tex = 1.0 - 0.12 * g1.x * f1 - 0.09 * g2.x * f2 - 0.07 * g3.x * f3 - 0.08 * avenue;
	tex *= 1.0 + 0.2 * ( g1.y - 0.5 ) * f1 + 0.16 * ( g2.y - 0.5 ) * f2;
	let crust = mix( lo, hi, 0.25 + 0.75 * dens ) * select( 0.32, select( 0.45, 0.48, vm == 1u ), vm >= 1u ) * tex;
	s.albedo = mix( crust + hi * node * 0.3, vec3f( 0.012, 0.02, 0.03 ), sea );
	s.rough = mix( 0.7, 0.5, sea );
	s.f0 = 0.02;
	s.specMask = mix( 0.05, 0.25, sea );
	s.rimCol = vec3f( 0.4, 0.4, 0.45 ) * 0.1;
	// night: point lights, lit where the cell hash is under the local density
	let prob = clamp( dens * dens * 0.8 + coast * 0.35 + arcB * 0.8, 0.0, 1.0 ) * ( 1.0 - sea );
	let boost = 1.0 + 1.5 * smoothstep( 0.6, 0.95, dens ) + 2.0 * arcB;
	let net = bodyCityDots( g, 120.0, sd + 4.0, prob, px2 ) * boost + bodyCityDots( g, 480.0, sd + 5.0, prob * 0.7, px3 ) * boost * 0.7;
	s.night = lightCol * ( net * 0.7 + node * 4.0 + dens * dens * 0.03 * ( 1.0 - sea ) );
	s.emissive = lightCol * ( node * 0.25 + net * 0.05 ) * ( 1.0 - sea );
	return s;
}

// Crystal: a dark glassy world of large faceted crystal fields. Each facet is its own tilted plane ( flat shading, sharp
// glints off the low-roughness surface ), mostly deep tinted glass with bright edges, a few bright crystal plains, facets of
// two sizes. The variant picks tint and facet scale: 0 violet, 1 blue-teal, 2 ruby and amber. vr: x = scale jitter
fn bodySurfCrystal( q: vec3f, N: vec3f, off: vec3f, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v % 3u;
	var sc = 3.2;
	if ( vm == 1u ) { sc = 4.4; }
	if ( vm == 2u ) { sc = 6.0; }
	sc *= 0.9 + 0.2 * vr.x;
	let v1 = bodyVoronoi( q * sc + off );
	let v2 = bodyVoronoi( q * sc * 2.3 + off * 1.7 );
	let fine = step( 0.5, v1.id.y );
	let id = mix( v1.id, v2.id, fine );
	let edgeD = mix( v1.edge, v2.edge, fine );
	let plain = step( 0.86, v1.id.x ) * ( 1.0 - fine );
	var tA = vec3f( 0.45, 0.1, 0.8 );
	var tB = vec3f( 0.85, 0.2, 0.55 );
	if ( vm == 1u ) { tA = vec3f( 0.05, 0.35, 0.85 ); tB = vec3f( 0.1, 0.8, 0.72 ); }
	if ( vm == 2u ) { tA = vec3f( 0.85, 0.08, 0.12 ); tB = vec3f( 0.98, 0.55, 0.08 ); }
	let tint = mix( tA, tB, id.x );
	let edge = 1.0 - smoothstep( 0.0, 0.06, edgeD );
	s.albedo = tint * mix( 0.06 + 0.14 * id.y, 0.5, plain ) + vec3f( 0.6 ) * edge * 0.3;
	s.nrm = normalize( N + ( id - 0.5 ) * mix( 1.7, 0.45, plain ) );
	s.nrmW = 1.0;
	s.rough = mix( 0.07, 0.2, plain );
	s.f0 = 0.15;
	s.emissive = tint * ( 0.02 + 0.05 * id.z * id.z ) + tint * edge * 0.3 + tint * plain * 0.06;
	s.rimCol = tint * 0.6;
	s.rimPow = 3.0;
	return s;
}

// Eyeball ( tidally locked ): the face toward the hole ( cosT = N . toHole ) is a pale sun-baked salt flat at the substellar
// point, grading through bare desert to a ring of liquid ocean, then ice on the far side. Per variant: desert colour ( 0 red
// ochre, 1 sandy, 2 grey-brown ), a cloud band along the terminator ( 0 thin, 1 heavy, 2 none ). vr: x = ocean ring width,
// y = ocean position, z = ice extent
fn bodySurfEyeball( N: vec3f, cosT: f32, off: vec3f, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v % 3u;
	let n = mx_fractal_noise_float3( N * 3.0 + off, 4, 2.0, 0.55 );
	let c = cosT + 0.1 * n;
	let ringW = mix( 0.22, 0.5, vr.x );
	let hotEdge = mix( 0.7, 0.5, vr.y );
	let seaEdge = hotEdge - ringW;
	let hot = smoothstep( hotEdge - 0.05, hotEdge + 0.05, c );
	let cold = 1.0 - smoothstep( seaEdge - 0.05 - 0.12 * vr.z, seaEdge + 0.04, c );
	let sea = ( 1.0 - hot ) * ( 1.0 - cold );
	if ( vm == 1u ) {
		// hot eyeball: molten day side, black night side, a thin green-teal twilight ring
		let ring = exp( - pow2( ( c - ( hotEdge - 0.12 ) ) / 0.07 ) );
		let hotm = smoothstep( hotEdge - 0.1, hotEdge + 0.15, c );
		s.albedo = mix( vec3f( 0.012, 0.012, 0.014 ), vec3f( 0.02, 0.2, 0.18 ), ring );
		s.emissive = blackbodyColor( 1500.0 + 700.0 * smoothstep( 0.55, 1.0, c ) ) * hotm * 2.6 * ( 0.5 + 0.9 * smoothstep( - 0.3, 0.4, n ) ) + vec3f( 0.02, 0.35, 0.28 ) * ring * 0.5;
		s.rough = 0.9;
		s.rimCol = vec3f( 0.9, 0.4, 0.15 ) * 0.2;
		s.rimPow = 3.0;
		return s;
	}
	var dA = vec3f( 0.62, 0.36, 0.15 );
	if ( vm == 1u ) { dA = vec3f( 0.74, 0.62, 0.34 ); }
	if ( vm == 2u ) { dA = vec3f( 0.5, 0.22, 0.18 ); }
	var desert = dA * ( 0.7 + 0.6 * smoothstep( - 0.3, 0.4, n ) );
	desert = mix( desert, dA * 0.6, 0.45 * smoothstep( hotEdge + 0.2, hotEdge, c ) );
	let salt = smoothstep( 0.86 + 0.06 * vr.z, 0.98, cosT + 0.04 * n ) * select( 1.0, 0.6, vm == 2u );
	desert = mix( desert, vec3f( 0.92, 0.88, 0.78 ) * ( 0.92 + 0.1 * n ), salt );
	let iceCol = vec3f( 0.72, 0.84, 0.95 ) * ( 0.85 + 0.2 * mx_fractal_noise_float3( N * 5.0 + off * 1.3, 2, 2.0, 0.5 ) );
	var seaCol = vec3f( 0.01, 0.1, 0.34 );
	if ( vm == 1u ) { seaCol = vec3f( 0.0, 0.34, 0.3 ); }
	if ( vm == 2u ) { seaCol = vec3f( 0.08, 0.12, 0.2 ); }
	var col = mix( seaCol, desert, hot );
	col = mix( col, iceCol, cold );
	var amt = 0.35;
	if ( vm == 1u ) { amt = 0.85; }
	if ( vm == 2u ) { amt = 0.0; }
	let cn = mx_fractal_noise_float3( N * 3.5 + off * 0.5, 3, 2.0, 0.55 );
	let cloud = smoothstep( - 0.1, 0.45, cn ) * exp( - pow2( ( cosT - ( seaEdge + 0.5 * ringW ) ) / 0.2 ) ) * amt;
	col = mix( col, vec3f( 0.93 ), cloud );
	s.albedo = col;
	s.rough = mix( 0.1, 0.9, max( 1.0 - sea, cloud ) );
	s.f0 = 0.02;
	s.specMask = sea * ( 1.0 - cloud );
	s.rimCol = vec3f( 0.45, 0.6, 0.9 ) * 0.5;
	s.rimPow = 3.2;
	return s;
}

// Lava world, by variant: 0 dark basalt with a few glowing rifts and hot vents, 1 lava oceans round black crusted
// continents with glowing coasts, 2 fully molten with cooling crust plates. Emission is local and intense, 950 to 2100 K.
// vr: x = crack scale, y = region shift, z = heat
fn bodySurfLava( q: vec3f, off: vec3f, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let vm = v % 3u;
	let n = mx_fractal_noise_float3( q * 3.0 + off, 3, 2.0, 0.5 );
	let w = mx_worley_noise_vec2_3( q * mix( 3.0, 5.0, vr.x ) + off, 1.0 );
	let edge = w.y - w.x;
	let rift = 1.0 - smoothstep( 0.0, 0.07, edge );
	var heat = 0.0;
	var temp = 1300.0;
	var crust = vec3f( 0.075, 0.065, 0.06 ) * ( 0.7 + 0.6 * smoothstep( - 0.3, 0.4, n ) );
	if ( vm == 0u ) {
		let region = smoothstep( 0.0, 0.3, n + 0.1 * vr.y );
		let vent = ( 1.0 - smoothstep( 0.03, 0.1, w.x ) ) * region;
		heat = rift * region * 0.9 + vent * 1.6;
		temp = 1250.0 + 300.0 * p;
		s.rimCol = vec3f( 0.8, 0.35, 0.12 ) * 0.35;
		s.rimPow = 2.2;
	} else if ( vm == 1u ) {
		let oc = 1.0 - smoothstep( - 0.55, - 0.45, n );
		let coast = exp( - pow2( n / 0.05 ) );
		heat = oc * ( 0.35 + 0.5 * ( 1.0 - smoothstep( 0.0, 0.14, edge ) ) ) + coast * 0.7 + ( 1.0 - oc ) * rift * 0.12;
		temp = 1500.0 + 300.0 * p;
		crust = crust * 0.7;
	} else {
		// Io: sulfur plains, black and red volcanic spots, a few hot points
		let n2 = mx_fractal_noise_float3( q * 2.4 + off * 1.3, 3, 2.0, 0.55 );
		let sulf = bodyPal3( clamp( 0.5 + n2, 0.0, 1.0 ), vec3f( 0.78, 0.64, 0.1 ), vec3f( 0.85, 0.7, 0.28 ), vec3f( 0.92, 0.9, 0.78 ) );
		var plain = mix( sulf, vec3f( 0.5, 0.26, 0.08 ), smoothstep( 0.1, 0.4, n ) * 0.7 );
		let w2 = mx_worley_noise_vec2_3( q * mix( 6.0, 9.0, vr.x ) + off * 1.7, 1.0 );
		let present = smoothstep( - 0.05, 0.15, n );
		let spot = ( 1.0 - smoothstep( 0.1, 0.16, w2.x ) ) * present;
		let ringR = smoothstep( 0.14, 0.2, w2.x ) * ( 1.0 - smoothstep( 0.2, 0.3, w2.x ) ) * present;
		plain = mix( plain, vec3f( 0.03, 0.02, 0.02 ), spot );
		plain = mix( plain, vec3f( 0.5, 0.12, 0.05 ), ringR * 0.5 );
		let hotPt = ( 1.0 - smoothstep( 0.02, 0.05, w2.x ) ) * smoothstep( 0.3, 0.5, n2 + n * 0.5 );
		heat = hotPt * 1.6 + spot * 0.2;
		temp = 1500.0;
		crust = plain;
	}
	s.albedo = crust;
	let pulse = 0.8 + 0.2 * sin( kerrParams.timeM * 0.15 + hash31( off ) * TWO_PI );
	s.emissive = blackbodyColor( temp ) * clamp( heat, 0.0, 1.6 ) * mix( 2.4, 3.8, vr.z ) * select( 0.5, 1.0, vm == 0u ) * pulse;
	s.rough = 0.95;
	return s;
}

// Ice: bright blue-white, fine fractures, high albedo, a cold subsurface-looking rim. vr: x = fracture scale, y = tone
fn bodySurfIce( q: vec3f, off: vec3f, p: f32, vr: vec3f, v: u32 ) -> BodySurf {
	var s = bodySurfNew();
	let mott = mx_fractal_noise_float3( q * 4.0 + off, 3, 2.0, 0.5 );
	if ( ( v & 1u ) == 0u ) {
		// Europa: long curved crossing red-brown lineae on cream ice
		let l1 = mx_fractal_noise_float3( q * 1.7 + off, 2, 2.0, 0.5 );
		let l2 = mx_fractal_noise_float3( q * 2.1 + off * 1.7 + 11.0, 2, 2.0, 0.5 );
		let l3 = mx_fractal_noise_float3( q * 2.8 + off * 0.6 + 23.0, 2, 2.0, 0.5 );
		let w = mix( 0.018, 0.03, vr.x );
		let line = max( max( 1.0 - smoothstep( 0.0, w, abs( l1 ) ), ( 1.0 - smoothstep( 0.0, w * 0.8, abs( l2 ) ) ) * 0.9 ), ( 1.0 - smoothstep( 0.0, w * 0.6, abs( l3 ) ) ) * 0.7 );
		let halo = max( 1.0 - smoothstep( 0.0, w * 4.0, abs( l1 ) ), 1.0 - smoothstep( 0.0, w * 3.0, abs( l2 ) ) ) * 0.35;
		var ice = vec3f( 0.86, 0.82, 0.72 ) * ( 0.88 + 0.2 * mott );
		ice = mix( ice, vec3f( 0.62, 0.5, 0.4 ), 0.5 * smoothstep( 0.2, 0.5, mott ) );
		ice = mix( ice, vec3f( 0.55, 0.4, 0.3 ), halo );
		s.albedo = mix( ice, vec3f( 0.34, 0.16, 0.09 ), line );
		s.rimCol = vec3f( 0.6, 0.5, 0.4 ) * 0.3;
	} else {
		// Enceladus: blue-white, four parallel blue-green tiger stripes toward the south
		var stripe = 0.0;
		var halo = 0.0;
		for ( var k = 0; k < 4; k ++ ) {
			let d = abs( q.y + 0.3 + 0.1 * f32( k ) + 0.05 * mott );
			stripe = max( stripe, 1.0 - smoothstep( 0.008, 0.02, d ) );
			halo = max( halo, 1.0 - smoothstep( 0.0, 0.05, d ) );
		}
		stripe *= smoothstep( - 0.2, 0.05, mott );
		var ice = vec3f( 0.8, 0.9, 1.0 ) * ( 0.9 + 0.15 * mott );
		ice = mix( ice, vec3f( 0.55, 0.75, 0.95 ), smoothstep( - 0.7, - 0.9, q.y ) );
		ice = mix( ice, vec3f( 0.6, 0.85, 0.9 ), halo * 0.5 );
		s.albedo = mix( ice, vec3f( 0.05, 0.5, 0.5 ), stripe );
		s.rimCol = vec3f( 0.2, 0.5, 0.95 ) * 0.6;
	}
	s.rough = 0.3;
	s.f0 = 0.04;
	s.rimPow = 2.0;
	return s;
}

// A ring hit at world point P of body i, seen along V: x = colour already lit ( premultiplied by nothing ), w = opacity.
// Thin annulus in the equatorial plane: banded opacity from noise with a gap, lit by the disk lights on both faces
// ( the far face glows a little through the dust ), shadowed by the planet itself.
fn bodyRing( i: u32, P: vec3f, V: vec3f ) -> vec4f {
	let cr = bodies[ 2u * i ];
	let pr = bodies[ 2u * i + 1u ];
	let seed = u32( pr.y + 0.5 );
	let kind = u32( pr.x + 0.5 );
	let flags = u32( pr.w + 0.5 );
	let inner = bodyRingInner( flags );
	let outer = bodyRingOuter( flags );
	let rr = length( P - cr.xyz ) / cr.w;
	let u = clamp( ( rr - inner ) / ( outer - inner ), 0.0, 1.0 );
	let off = hash33( vec3f( f32( seed ), 5.0, 29.0 ) ) * 61.0;
	let vr = hash33( vec3f( f32( seed ), 7.0, 43.0 ) );
	let n = mx_fractal_noise_float3( vec3f( rr * 13.0, off.x, off.y ), 3, 2.3, 0.55 );
	let gapAt = 0.3 + 0.4 * vr.x;
	let gap = 1.0 - 0.9 * ( 1.0 - smoothstep( 0.0, 0.05, abs( u - gapAt ) ) );
	let edge = smoothstep( 0.0, 0.05, u ) * ( 1.0 - smoothstep( 0.9, 1.0, u ) );
	let dens = clamp( 0.25 + 0.75 * smoothstep( - 0.4, 0.45, n ), 0.0, 1.0 );
	let op = clamp( dens * gap * edge * mix( 0.45, 0.8, vr.y ), 0.0, 0.9 );
	let tintG = mix( vec3f( 0.46, 0.34, 0.24 ), vec3f( 0.66, 0.56, 0.42 ), 0.5 + 0.5 * n );
	let tintI = mix( vec3f( 0.42, 0.55, 0.62 ), vec3f( 0.62, 0.72, 0.78 ), 0.5 + 0.5 * n );
	let alb = select( tintG, tintI, kind == BODY_ICEGIANT ) * mix( 0.8, 1.15, smoothstep( - 0.3, 0.3, n ) );
	let ax = bodyAxis( seed );
	var irr = vec3f( 0.0 );
	let side = sign( dot( V, ax ) );
	let toC = cr.xyz - P;
	for ( var k = 0u; k < LIGHT_COUNT; k ++ ) {
		let Lv = traceParams.lightPos[ k ].xyz - P;
		let d2 = max( dot( Lv, Lv ), 1.0 );
		let L = Lv * inverseSqrt( d2 );
		var f = abs( dot( L, ax ) );
		if ( dot( L, ax ) * side < 0.0 ) { f *= 0.55; } // backlit: light comes through the dust
		// the planet's shadow: the light ray from P passes within one radius of the centre
		let tb = dot( toC, L );
		let dist2 = dot( toC, toC ) - tb * tb;
		let shadow = select( 1.0, smoothstep( 0.9 * cr.w, 1.04 * cr.w, sqrt( max( dist2, 0.0 ) ) ), tb > 0.0 );
		irr += traceParams.lightCol[ k ].rgb * ( f * shadow / d2 );
	}
	return vec4f( alb * ( irr * INV_PI + vec3f( 0.7, 0.85, 1.0 ) * AMBIENT ), op );
}

// Shades the sphere point P (world) with outward normal N seen along V (unit, towards the viewer).
fn bodyShade( i: u32, P: vec3f, N: vec3f, V: vec3f ) -> vec3f {
	let pr = bodies[ 2u * i + 1u ];
	let C = bodies[ 2u * i ].xyz;
	let kind = u32( pr.x + 0.5 );
	let seed = u32( pr.y + 0.5 );
	let hue = pr.z;
	let variant = ( u32( pr.w + 0.5 ) >> 9u ) & 15u; // seed.js: ordinal among the system's bodies of this archetype
	let off = hash33( vec3f( f32( seed ), 5.0, 29.0 ) ) * 61.0;
	let vr = hash33( vec3f( f32( seed ), 7.0, 43.0 ) );
	// spin: a slightly tilted axis, angle timeM * 0.02 + seed; q is N in the body's own frame
	let axis = bodyAxis( seed );
	let ang = kerrParams.timeM * 0.02 + f32( seed ) * ( TWO_PI / 16777216.0 );
	let q = bodyRotate( N, axis, - ang );
	let qCloud = bodyRotate( N, axis, - ang * 1.7 - 1.3 );
	// the pixel's footprint on the unit sphere's lattice scale, for the city lattice fade
	let camD = length( P - frame.cameraPos );
	let pxAng = 2.0 / ( frame.proj[ 1 ][ 1 ] * frame.resolution.y );
	let cellPx = ( 1.0 / mix( 26.0, 46.0, vr.z ) ) * bodies[ 2u * i ].w / max( camD * pxAng, 1e-6 );

	var s: BodySurf;
	switch kind {
		case BODY_GAS: { s = bodySurfGas( q, off, seed, hue, vr, variant ); }
		case BODY_ICE: { s = bodySurfIce( q, off, hue, vr, variant ); }
		case BODY_OCEAN: { s = bodySurfTerran( q, qCloud, off, hue, vr ); }
		case BODY_LAVA: { s = bodySurfLava( q, off, hue, vr, variant ); }
		case BODY_MOON: { s = bodySurfRocky( q, off, hue, true, vr, 0u ); }
		case BODY_WATER: { s = bodySurfWater( q, qCloud, off, seed, hue, vr, variant ); }
		case BODY_DESERT: { s = bodySurfDesert( q, off, hue, vr ); }
		case BODY_HAZE: { s = bodySurfHaze( q, off, hue, vr, variant ); }
		case BODY_ICEGIANT: { s = bodySurfIceGiant( q, off, seed, hue, vr ); }
		case BODY_CITY: { s = bodySurfCity( q, off, hue, vr, variant, cellPx ); }
		case BODY_CRYSTAL: { s = bodySurfCrystal( q, N, off, hue, vr, variant ); }
		case BODY_EYEBALL: { s = bodySurfEyeball( N, dot( N, normalize( - C ) ), off, hue, vr, variant ); }
		default: { s = bodySurfRocky( q, off, hue, false, vr, variant ); }
	}

	// facets and the like shade with their own normal
	var Ns = N;
	if ( s.nrmW > 0.0 ) { Ns = normalize( mix( N, s.nrm, s.nrmW ) ); }

	var irr = vec3f( 0.0 ); // sum of light colour * cos / d^2
	var irrMax = 0.0; // the same with cos = 1: what a point facing every light would get
	var spec = vec3f( 0.0 );
	let a = s.rough * s.rough;
	let a2 = a * a;
	for ( var k = 0u; k < LIGHT_COUNT; k ++ ) {
		let Lv = traceParams.lightPos[ k ].xyz - P;
		let d2 = max( dot( Lv, Lv ), 1.0 );
		let L = Lv * inverseSqrt( d2 );
		let lc = traceParams.lightCol[ k ].rgb;
		irrMax += ( lc.r + lc.g + lc.b ) / d2;
		let ndl = dot( Ns, L );
		if ( ndl <= 0.0 ) { continue; }
		let E = lc * ( ndl / d2 );
		irr += E;
		let H = normalize( L + V );
		let ndh = max( dot( Ns, H ), 0.0 );
		let ldh = max( dot( L, H ), 0.05 );
		let dd = ndh * ndh * ( a2 - 1.0 ) + 1.0;
		let D = a2 / ( PI * dd * dd );
		let F = s.f0 + ( 1.0 - s.f0 ) * pow5( 1.0 - ldh );
		spec += E * ( D * F * 0.25 / ( ldh * ldh ) );
	}

	let mu = max( dot( N, V ), 0.0 );
	let rim = s.rimCol * pow( 1.0 - mu, s.rimPow ) * ( irr + vec3f( AMBIENT ) * 20.0 ) * INV_PI;
	let ambient = vec3f( 0.7, 0.85, 1.0 ) * AMBIENT;
	// night side: how little of the possible disk light reaches this point ( the geometric N: the terminator )
	var litFrac = 0.0;
	if ( irrMax > 0.0 ) { litFrac = ( irr.r + irr.g + irr.b ) / irrMax; }
	let nightW = 1.0 - smoothstep( 0.0, 0.16, litFrac );
	var col = s.albedo * ( irr * INV_PI + ambient ) + spec * s.specMask + rim + s.emissive + s.night * nightW;
	if ( kind == BODY_GAS || kind == BODY_ICEGIANT || kind == BODY_HAZE ) { col = col * ( 0.45 + 0.55 * mu ); } // limb darkening
	return col;
}
`,
	} );

}
