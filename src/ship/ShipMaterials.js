import { Material } from '../engine/render/Material.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { surfaceModule, SceneLighting } from '../engine/render/wgsl/lighting.js';
import { Color } from '../engine/math/index.js';
import { TAIL_Z, NOSE_Z } from '../flight/tide.js';

// Materials of the survey craft: every look is a surface snippet reading the ship-space position
// (`vL`, metres, passed down by the vertex snippet) so patterns stay glued to the hull.

const shipModule = new ShaderModule( {
	name: 'shipHelpers',
	deps: [ commonModule ],
	code: /* wgsl */`
fn shRot( m: mat4x4f ) -> mat3x3f {
	return mat3x3f( normalize( m[ 0 ].xyz ), normalize( m[ 1 ].xyz ), normalize( m[ 2 ].xyz ) );
}
// plane coordinates of p on the face whose dominant normal axis is dropped (branch free: derivatives stay valid)
fn shPlane( p: vec3f, n: vec3f ) -> vec2f {
	let a = abs( n );
	let useY = a.y >= a.x && a.y >= a.z;
	let useX = a.x >= a.z;
	return select( select( p.xy, p.zy, useX ), p.xz, useY );
}
fn shLine( d: f32, width: f32, aa: f32 ) -> f32 { return 1.0 - smoothstep( width - aa, width + aa, d ); }
// x: 1 on a grid line, yz: the cell id
fn shGrid( p: vec2f, cell: vec2f, width: f32 ) -> vec3f {
	let q = p / cell;
	let d = abs( fract( q + 0.5 ) - 0.5 ) * cell;
	let aa = max( fwidth( p.x ), fwidth( p.y ) ) * 0.7 + 1e-5;
	return vec3f( max( shLine( d.x, width, aa ), shLine( d.y, width, aa ) ), floor( q + 0.5 ) );
}
// distance to the nearest multiple of s
fn shDist( x: f32, s: f32 ) -> f32 { return ( 0.5 - abs( fract( x / s ) - 0.5 ) ) * s; }
// seam groove height of a panel grid on the face of normal n: 0 on the panel, -1 at a seam
fn shSeamH( p: vec3f, n: vec3f, cell: vec2f ) -> f32 {
	let q = shPlane( p, n ) / cell;
	let d = abs( fract( q + 0.5 ) - 0.5 ) * cell;
	let m = min( d.x, d.y );
	return - exp( - m * m / ( 0.014 * 0.014 ) );
}
// ---- tidal spaghettification ( math mirrored in src/flight/tide.js ). u runs from the held tail ( u 0, z = tailZ ) to the
// nose ( u 1, z = noseZ ); axial position s( u ) = L0 l0 ( e^( k u ) - 1 ) / k from the tail, plus the slide toward the nose;
// the cross-section about the centreline scales by max( lam^-0.75, 0.012 ). The normal is pushed through the inverse
// transpose of that map ( transverse / cs, axial / lam ) and renormalised.
struct TideOut { p: vec3f, n: vec3f, d: f32 }
fn tideMap( p: vec3f, n: vec3f, k: f32, l0: f32, slide: f32, tailZ: f32, noseZ: f32 ) -> TideOut {
	let L0 = tailZ - noseZ;
	let u = ( tailZ - p.z ) / L0;
	let lam = l0 * exp( k * u );
	let cs = max( pow( lam, -0.75 ), 0.012 );
	let s = L0 * l0 * select( ( exp( k * u ) - 1.0 ) / k, u, k < 1e-4 );
	var o: TideOut;
	o.p = vec3f( p.x * cs, p.y * cs, tailZ - s - slide );
	o.n = normalize( vec3f( n.x / cs, n.y / cs, n.z / lam ) );
	o.d = s + slide;
	return o;
}
// far-from-the-tail parts dim and redden; dn = distance from the tail in hull lengths. dn = 0 returns c unchanged.
fn tideShade( c: vec3f, dn: f32 ) -> vec3f {
	let f = exp( - max( 0.0, dn - 0.46 ) / 1.16 );
	let red = 1.0 - exp( - max( 0.0, dn - 1.0 ) / 1.25 );
	let lum = dot( c, vec3f( 0.3, 0.59, 0.11 ) );
	return f * mix( c, vec3f( 1.0, 0.1, 0.04 ) * lum * 1.1, red );
}
// box mask: 1 inside a box of half extent h at c (ship metres), soft by 0.02
fn shBox( p: vec3f, c: vec3f, h: vec3f ) -> f32 {
	let d = abs( p - c ) - h;
	return 1.0 - smoothstep( -0.01, 0.02, max( d.x, max( d.y, d.z ) ) );
}
`,
} );

const VERT = 'o.vL = v.position; o.vLN = v.normal;';
const VARY = { vL: 'vec3f', vLN: 'vec3f' };

// One shared tide uniform set, written once per frame by setTideUniforms. Each exterior material carries a copy
// ( tideA = k, l0, slide, tailZ; tideB = noseZ and the previous frame's k, l0, slide, for the TAA motion vectors ).
// With k = 0, l0 = 1, slide = 0 the branch is skipped and the output is the untouched mesh.
const TIDE_VERT = `
	o.vTide = 0.0;
	if ( mat.tideA.x > 0.0 || mat.tideA.y != 1.0 || mat.tideA.z != 0.0 || mat.tideB.y > 0.0 || mat.tideB.z != 1.0 || mat.tideB.w != 0.0 ) {
		let cur = tideMap( v.position, v.normal, mat.tideA.x, mat.tideA.y, mat.tideA.z, mat.tideA.w, mat.tideB.x );
		let prv = tideMap( v.position, v.normal, mat.tideB.y, mat.tideB.z, mat.tideB.w, mat.tideA.w, mat.tideB.x );
		v.useWorld = true;
		v.worldPos = ( v.model * vec4f( cur.p, 1.0 ) ).xyz + v.worldOffset;
		v.worldNormal = cofactor3( v.model ) * cur.n;
		v.prevWorldPos = ( v.prevModel * vec4f( prv.p, 1.0 ) ).xyz + v.worldOffset;
		o.vTide = cur.d / ( mat.tideA.w - mat.tideB.x );
	}
`;
const TIDE_OUT = 'r.color = vec4f( tideShade( r.color.rgb, in.vs.vTide ), r.color.a );';
const tideMats = new Set();
const tideA = { k: 0, l0: 1, slide: 0, tailZ: TAIL_Z, noseZ: NOSE_Z };
let tidePrev = { ...tideA };

// a Material with the tide deformation and tint added; opts as for Material
function tideMaterial( opts ) {

	const m = new Material( {
		...opts,
		modules: [ ...new Set( [ shipModule, ...( opts.modules || [] ) ] ) ],
		varyings: { ...opts.varyings, vTide: 'f32' },
		vertex: ( opts.vertex || '' ) + TIDE_VERT,
		output: TIDE_OUT,
		uniforms: { ...opts.uniforms, tideA: [ 'vec4f', [ 0, 1, 0, TAIL_Z ] ], tideB: [ 'vec4f', [ NOSE_Z, 0, 1, 0 ] ] },
	} );
	tideMats.add( m );
	return m;

}

// The additive plumes and throat glow are not deformed: they fade out as the stretch begins ( k + half of l0 - 1 > 0.6 is gone ).
function tideFadeMaterial( opts ) {

	const m = new Material( {
		...opts,
		output: 'r.color = r.color * ( 1.0 - smoothstep( 0.0, 0.6, mat.tideA.x + 0.5 * ( mat.tideA.y - 1.0 ) ) );',
		uniforms: { ...opts.uniforms, tideA: [ 'vec4f', [ 0, 1, 0, TAIL_Z ] ], tideB: [ 'vec4f', [ NOSE_Z, 0, 1, 0 ] ] },
	} );
	tideMats.add( m );
	return m;

}

// Per frame: { k, l0, slide ( metres ), tailZ, noseZ } in ship space, from flight.tide. The previous call's values go
// to the shaders too so the motion vectors follow the deformation. No argument: the intact ship with no history ( previous = current ).
export function setTideUniforms( t ) {

	const reset = t === undefined; // the reset leaves no stretched history: previous = current, so no motion vector survives it
	t ??= {};
	const cur = { k: t.k ?? 0, l0: t.l0 ?? 1, slide: t.slide ?? 0, tailZ: t.tailZ ?? TAIL_Z, noseZ: t.noseZ ?? NOSE_Z };
	const pr = reset ? cur : tidePrev;
	for ( const m of tideMats ) {

		m.set( 'tideA', [ cur.k, cur.l0, cur.slide, cur.tailZ ] );
		m.set( 'tideB', [ cur.noseZ, pr.k, pr.l0, pr.slide ] );

	}

	tidePrev = cur;

}

const rgb = ( r, g, b ) => new Color().setRGB( r, g, b );

// Upper surfaces: white painted panels (albedo ~0.62) laid out in strips along the long axis, dark seams with a shallow
// groove, a little grime and roughness breakup, and the thin safety-orange band round the fuselage near z = -2.4.
// Everything is laid out in ship metres, so it stays glued to the hull.
export function hullMaterial() {

	return tideMaterial( {
		name: 'ship hull', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.45, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let cell = vec2f( 1.9, 1.35 );
	let q = shPlane( p, ln );
	let panels = shGrid( q, cell, 0.007 );
	let hv2 = hash21( panels.yz * 1.7 + vec2f( 5.0, 2.0 ) + dot( abs( ln ), vec3f( 3.0, 1.0, 2.0 ) ) * 7.0 );
	let grime = mx_fractal_noise_float3( p * vec3f( 0.8, 1.6, 0.22 ), 3, 2.0, 0.5 );
	let fine = mx_noise_float3( p * 55.0 );
	let mott = mx_fractal_noise_float3( p * 6.0, 3, 2.0, 0.5 );

	// white thermal panels, a few a touch warmer or cooler
	let strip = hash21( vec2f( floor( p.x / 0.9 ), floor( p.y / 0.75 ) ) + vec2f( 3.0, 8.0 ) );
	let tint = select( 0.0, select( -0.04, 0.04, strip > 0.93 ), strip > 0.85 );
	var alb = vec3f( 0.62 + tint, 0.62, 0.62 - tint );
	alb *= 1.0 - 0.07 * sat( grime * 1.4 + 0.25 ) - 0.03 * sat( mott * 2.0 );
	alb = mix( alb, alb * vec3f( 0.22, 0.22, 0.24 ), panels.x * 0.6 );
	// safety orange band round the fuselage (not the wings)
	let band = smoothstep( -2.46, -2.44, p.z ) * ( 1.0 - smoothstep( -2.36, -2.34, p.z ) ) * ( 1.0 - smoothstep( 1.14, 1.16, abs( p.x ) ) );
	alb = mix( alb, vec3f( 0.55, 0.11, 0.02 ), band * 0.95 * ( 1.0 - panels.x ) );
	let rough = clamp( 0.45 + 0.07 * grime + 0.04 * fine + 0.04 * hv2, 0.35, 0.55 );

	// shallow groove along the seams (finite difference of the seam height, in the face plane)
	let e = 0.006;
	let h0 = shSeamH( p, ln, cell );
	let gh = vec3f( shSeamH( p + vec3f( e, 0.0, 0.0 ), ln, cell ) - h0, shSeamH( p + vec3f( 0.0, e, 0.0 ), ln, cell ) - h0, shSeamH( p + vec3f( 0.0, 0.0, e ), ln, cell ) - h0 ) / e;
	let gt = gh - ln * dot( gh, ln );
	let nc = normalize( ln - gt * 0.012 );
	s.normal = shRot( draw.model ) * nc;

	s.albedo = alb;
	s.roughness = clamp( rough, 0.28, 0.9 );
	s.metalness = 0.0;
	s.ao = 1.0 - 0.35 * panels.x;
	// flat upward faces ( the wing tops ) meet the disk light at a grazing angle: a small scattered-glow fill, scaled by the
	// key light so the white craft reads white from behind and stays dark in the dark
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	s.emissive = alb * 0.7 * sat( ln.y ) * key * ( 1.0 - panels.x );
`,
	} );

}

// Black thermal tiles for the belly and the wing undersides: albedo ~0.035 with +-8% per tile, roughness ~0.75, a
// brick pattern of 0.3 m tiles with thin darker gaps, and a faint large-scale stain.
export function tileMaterial() {

	return tideMaterial( {
		name: 'ship tiles', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.75, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let q = shPlane( p, ln );
	let row = floor( q.y / 0.3 );
	let qq = vec2f( q.x + 0.15 * ( row - 2.0 * floor( row * 0.5 ) ), q.y );
	let t = shGrid( qq, vec2f( 0.3, 0.3 ), 0.004 );
	let tv = hash21( t.yz + vec2f( 3.0, 9.0 ) );
	let stain = mx_fractal_noise_float3( p * 0.9, 2, 2.0, 0.5 );
	var alb = vec3f( 0.035, 0.0345, 0.0355 ) * ( 1.0 + 0.16 * ( tv - 0.5 ) ) * ( 1.0 + 0.1 * stain );
	alb = mix( alb, alb * 0.4, t.x );
	s.albedo = alb;
	s.roughness = clamp( 0.75 + 0.1 * ( tv - 0.5 ) - 0.1 * t.x, 0.6, 0.9 );
	s.metalness = 0.0;
	s.specularIntensity = 0.6;
`,
	} );

}

// Reinforced carbon: the wing and fin leading edges, the canopy frames, the thruster blocks. Dark grey, albedo ~0.12.
export function carbonMaterial() {

	return tideMaterial( {
		name: 'ship carbon', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.5, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let n = mx_fractal_noise_float3( p * 9.0, 2, 2.0, 0.5 );
	s.albedo = vec3f( 0.118, 0.12, 0.126 ) * ( 0.92 + 0.16 * sat( n + 0.5 ) );
	s.roughness = 0.5 + 0.1 * n;
	s.metalness = 0.0;
`,
	} );

}

// Cockpit interior: charcoal soft-touch console (albedo ~0.07, roughness 0.7), one recessed panel, two rows of six
// switch guards and two dim display strips, all on a grid and symmetric about the centre line; the lip catches the disk.
export function cockpitMaterial() {

	return tideMaterial( {
		name: 'ship cockpit', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.7, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let top = smoothstep( 0.55, 0.8, ln.y );
	let ax = abs( p.x );
	var alb = vec3f( 0.07, 0.072, 0.078 );
	var rough = 0.7;
	var emi = vec3f( 0.0 );
	// switch guards: 6 per row, at x = +-0.12, 0.36, 0.6, rows at z -5.5 and -5.3
	let gx = abs( ax - 0.36 ) - 0.24; // distance pattern: 0.12, 0.36, 0.6
	let gxs = abs( fract( ( ax - 0.12 ) / 0.24 + 0.5 ) - 0.5 ) * 0.24;
	let inRow = step( ax, 0.66 );
	let rowA = 1.0 - smoothstep( 0.036, 0.042, abs( p.z + 5.5 ) );
	let rowB = 1.0 - smoothstep( 0.036, 0.042, abs( p.z + 5.3 ) );
	let guard = ( 1.0 - smoothstep( 0.056, 0.064, gxs ) ) * max( rowA, rowB ) * inRow * top;
	alb = mix( alb, vec3f( 0.16, 0.165, 0.175 ), guard );
	rough = mix( rough, 0.4, guard );
	// recessed central panel
	let rec = shBox( p, vec3f( 0.0, 0.4, -4.85 ), vec3f( 0.14, 0.05, 0.1 ) ) * top;
	let recRim = shBox( p, vec3f( 0.0, 0.4, -4.85 ), vec3f( 0.155, 0.05, 0.115 ) ) * top * ( 1.0 - rec );
	alb = mix( alb, vec3f( 0.03, 0.03, 0.033 ), rec );
	alb = mix( alb, vec3f( 0.12, 0.125, 0.135 ), recRim );
	emi += vec3f( 1.0, 0.82, 0.55 ) * 0.02 * rec * step( 0.5, fract( p.x * 35.0 ) );
	// two display strips, dim warm white
	let disp = max( shBox( p, vec3f( -0.45, 0.4, -5.05 ), vec3f( 0.2, 0.05, 0.07 ) ), shBox( p, vec3f( 0.45, 0.4, -5.05 ), vec3f( 0.2, 0.05, 0.07 ) ) ) * top;
	alb = mix( alb, vec3f( 0.01 ), disp );
	emi += vec3f( 1.0, 0.82, 0.55 ) * 0.045 * disp * ( 0.7 + 0.3 * sin( p.z * 260.0 ) );
	// the lip and rails catch the key light: smoother
	let lip = step( p.z, -5.6 ) + step( 1.1, ax );
	rough = mix( rough, 0.38, sat( lip ) );

	s.albedo = alb;
	s.roughness = rough;
	s.metalness = 0.0;
	s.emissive = emi;
`,
	} );

}

// Window pane in front of the pilot: only a faint Fresnel reflection of the console displays (an additive ghost).
export function paneMaterial() {

	return tideMaterial( {
		name: 'ship cockpit pane', modules: [ shipModule ], varyings: VARY, vertex: VERT,
		lit: false, transparent: true, blending: 'additive', side: 'double', depthWrite: false, velocityWeight: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let eye = vec3f( 0.0, 1.2, -4.2 );
	let d = p - eye;
	let c = abs( dot( normalize( d ), vec3f( 0.0, 0.0, -1.0 ) ) );
	let fres = 0.04 + 0.96 * pow( 1.0 - c, 5.0 );
	// where the mirrored ray lands on the console top (y 0.4)
	let r = vec3f( d.x, d.y, - d.z );
	let t = ( 0.4 - p.y ) / min( d.y, -1e-3 );
	let h = p + r * t;
	let disp = max( shBox( vec3f( h.x, 0.4, h.z ), vec3f( -0.45, 0.4, -5.05 ), vec3f( 0.2, 0.05, 0.07 ) ), shBox( vec3f( h.x, 0.4, h.z ), vec3f( 0.45, 0.4, -5.05 ), vec3f( 0.2, 0.05, 0.07 ) ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = vec3f( 1.0, 0.82, 0.55 ) * 0.045 * disp * clamp( fres * 6.0, 0.0, 1.0 ) * step( 0.0, t );
`,
	} );

}

// Radiator panels, flush with the upper aft deck: slightly darker grey than the hull, fine fin lines along the
// flow, two cross ties and a thin frame (uv runs 0..1 across and along the panel).
export function radiatorMaterial() {

	return tideMaterial( {
		name: 'ship radiator', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.55, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	var alb = vec3f( 0.3, 0.305, 0.315 );
	let fins = 1.0 - smoothstep( 0.0, 0.004, shDist( p.x, 0.055 ) );
	alb *= 1.0 - 0.3 * fins;
	let tie = 1.0 - smoothstep( 0.008, 0.012, shDist( p.z + 0.4, 1.4 ) );
	alb = mix( alb, vec3f( 0.42 ), tie * 0.6 );
	let rim = min( min( in.uv.x, 1.0 - in.uv.x ) * 0.5, min( in.uv.y, 1.0 - in.uv.y ) * 5.0 );
	alb = mix( alb, vec3f( 0.5, 0.51, 0.53 ), 1.0 - smoothstep( 0.015, 0.025, rim ) );
	s.albedo = alb;
	s.roughness = mix( 0.55, 0.4, tie );
	s.metalness = 0.0;
`,
	} );

}

// Dark coated glass: a tinted reflective coat over a black interior.
export function glassMaterial() {

	return tideMaterial( {
		name: 'ship glass', roughness: 0.04, metalness: 0.5,
		surface: /* wgsl */`
	s.albedo = vec3f( 0.05, 0.085, 0.115 );
	s.metalness = 0.5;
	s.roughness = 0.04;
	s.clearcoat = 1.0;
	s.clearcoatRoughness = 0.03;
	let fr = pow( 1.0 - sat( dot( in.N, in.V ) ), 3.0 );
	s.emissive = vec3f( 0.0035, 0.007, 0.011 ) * ( 1.0 - fr );
`,
	} );

}

// Dark nickel alloy struts and fittings, brushed.
export function metalMaterial() {

	return tideMaterial( {
		name: 'ship metal', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.4, metalness: 1,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let brush = mx_noise_float3( p * vec3f( 30.0, 30.0, 4.0 ) );
	s.albedo = vec3f( 0.26, 0.27, 0.29 ) * ( 0.9 + 0.1 * brush );
	s.metalness = 0.95;
	s.roughness = 0.38 + 0.08 * brush;
`,
	} );

}

// Engine bells: tempered nickel alloy, blue and gold toward the lip, glowing with `heat` (0..1).
export function nozzleMaterial() {

	return tideMaterial( {
		name: 'ship nozzle', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.35, metalness: 1,
		uniforms: { heat: [ 'f32', 0 ] },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let t = sat( ( p.z - 8.35 ) / 1.05 );
	let n = mx_fractal_noise_float3( p * 5.0, 2, 2.0, 0.5 );
	let temper = mix( vec3f( 0.11, 0.115, 0.125 ), vec3f( 0.1, 0.12, 0.18 ), smoothstep( 0.6, 1.0, t ) );
	s.albedo = temper * ( 0.92 + 0.12 * n );
	s.metalness = 0.92;
	s.roughness = 0.38 + 0.08 * n + 0.1 * t;
	// thin hot rim right at the throat
	let rim = exp( - ( p.z - 8.58 ) * ( p.z - 8.58 ) / 0.012 );
	s.emissive = vec3f( 1.0, 0.45, 0.16 ) * ( 0.25 + 0.75 * mat.heat ) * 0.5 * rim * ( 0.7 + 0.5 * n );
`,
	} );

}

// A lens lit from inside: `emissive` set per frame (linear HDR).
export function lampMaterial( name, color ) {

	return tideMaterial( { name, color: rgb( 0.02, 0.02, 0.02 ), roughness: 0.2, emissive: color } );

}

// Additive plasma: the shape comes from the facing ratio and the axial falloff of a unit cone
// (z 0 at the nozzle, 1 at the tip), the colour from the blackbody LUT at `temp` K.
export function plumeMaterial( name, blackbody, { falloff = 1.6, sharp = 1.4, floor = 0.3, diamonds = 0, power = 4, temp = 9000 } = {} ) {

	return tideFadeMaterial( {
		name, modules: [ blackbody.module ], varyings: VARY, vertex: VERT,
		lit: false, transparent: true, blending: 'additive', side: 'double', depthWrite: false, velocityWeight: 0,
		uniforms: {
			temp: [ 'f32', temp ], power: [ 'f32', power ], len: [ 'f32', 8 ], seed: [ 'f32', 0 ], flick: [ 'f32', 1 ],
		},
		surface: /* wgsl */`
	let p = in.vs.vL;
	let t = clamp( p.z, 0.0, 1.0 );
	let facing = sat( dot( normalize( in.N ), normalize( in.V ) ) );
	let axial = pow( 1.0 - t, ${ falloff.toFixed( 3 ) } ) * smoothstep( 0.0, 0.03, t + 0.03 );
	let edge = ${ floor.toFixed( 3 ) } + ( 1.0 - ${ floor.toFixed( 3 ) } ) * pow( facing, ${ sharp.toFixed( 3 ) } );
	let dia = 1.0 + ${ diamonds.toFixed( 3 ) } * 0.45 * pow( 0.5 + 0.5 * cos( p.z * mat.len * 6.0 ), 3.0 ) * ( 1.0 - t );
	let fl = 1.0 + 0.22 * mx_noise_float3( vec3f( p.xy * 2.6, p.z * mat.len * 0.9 - frame.time * 32.0 + mat.seed ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = blackbodyColor( mat.temp ) * mat.power * mat.flick * axial * edge * dia * fl;
`,
	} );

}

// Fusion exhaust shell in vacuum: a very faint pale blue-violet sheath. Unit tube (z 0 at the nozzle, 1 at the far
// end, radius flaring from 1 to ~1.5), additive, depth tested. The opacity follows the angle between the view
// ray and the surface normal, so the silhouette dissolves and no cone outline shows; along the axis it falls off
// as exp( -metres / ef ) with animated noise streaking down the length, and optional shock diamonds near the nozzle.
export function exhaustMaterial( name, { ef = 7, sharp = 1.2, power = 0.1, diamonds = 0 } = {} ) {

	return tideFadeMaterial( {
		name, varyings: VARY, vertex: VERT,
		lit: false, transparent: true, blending: 'additive', side: 'double', depthWrite: false, velocityWeight: 0,
		uniforms: { power: [ 'f32', power ], len: [ 'f32', 30 ], seed: [ 'f32', 0 ], flick: [ 'f32', 1 ] },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let t = clamp( p.z, 0.0, 1.0 );
	let zm = t * mat.len; // metres past the nozzle
	let facing = abs( dot( normalize( in.N ), normalize( in.V ) ) );
	let edge = pow( smoothstep( 0.0, 0.85, facing ), ${ sharp.toFixed( 3 ) } );
	let axial = exp( - zm / ${ ef.toFixed( 3 ) } ) * smoothstep( 0.0, 0.03, t ) * ( 1.0 - smoothstep( 0.7, 1.0, t ) );
	let ang = atan2( p.y, p.x );
	let n1 = mx_fractal_noise_float3( vec3f( cos( ang ) * 1.4, sin( ang ) * 1.4, zm * 0.16 - frame.time * 34.0 + mat.seed ), 2, 2.1, 0.5 );
	let fl = clamp( 0.8 + 0.7 * n1, 0.25, 1.6 ) * mat.flick;
	// shock diamonds: slightly brighter bands every 1.7 m, fading after ~6 m
	let dia = 1.0 + ${ diamonds.toFixed( 3 ) } * pow( 0.5 + 0.5 * cos( ( zm - 1.1 ) * 3.7 ), 5.0 ) * exp( - zm / 3.2 );
	let col = mix( vec3f( 0.6, 0.66, 1.0 ), vec3f( 0.55, 0.5, 1.0 ), sat( zm / 8.0 ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = col * mat.power * axial * edge * fl * dia;
`,
	} );

}

// The incandescent throat inside the bell: a small blue-white disc, additive, behind the bell wall.
export function throatMaterial() {

	return tideFadeMaterial( {
		name: 'throat glow', varyings: VARY, vertex: VERT,
		lit: false, transparent: true, blending: 'additive', side: 'double', depthWrite: false, velocityWeight: 0,
		uniforms: { power: [ 'f32', 1 ] },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let r = length( p.xy );
	let core = exp( - r * r * 5.0 );
	let fl = 0.9 + 0.2 * mx_noise_float3( vec3f( p.xy * 3.0, frame.time * 45.0 ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = mix( vec3f( 0.5, 0.62, 1.0 ), vec3f( 0.9, 0.95, 1.0 ), core ) * mat.power * ( 0.3 + 0.7 * core ) * fl * ( 1.0 - smoothstep( 0.8, 1.0, r ) );
`,
	} );

}

// Environment of deep space for the engine's lighting hooks: starlight, a faint cool fill and the
// glow of the accretion disk toward frame.sunDir (a lobe plus a thin band around the disk plane).
export function installSpaceLighting() {

	const env = new ShaderModule( {
		name: 'space environment',
		deps: [ surfaceModule ],
		code: /* wgsl */`
const SPACE_FILL: vec3f = vec3f( 0.5, 0.62, 1.0 );
fn hookEnvSpecular( R: vec3f, roughness: f32 ) -> vec3f {
	let L = frame.sunDir;
	let w = 0.04 + roughness * roughness * 1.5;
	let lobe = exp( ( dot( R, L ) - 1.0 ) / w );
	let az = 0.5 + 0.5 * dot( normalize( R.xz + vec2f( 1e-4 ) ), normalize( L.xz + vec2f( 1e-4 ) ) );
	let dy = R.y - L.y;
	let band = exp( - dy * dy / ( 0.004 + roughness * roughness * 0.5 ) ) * az * az * az;
	let star = frame.skyIrradiance * ( 0.7 + 0.3 * R.y );
	let fill = SPACE_FILL * 0.007 * ( 0.6 + 0.4 * dot( R, -L ) );
	return ( frame.sunColor * ( 0.5 * lobe + 0.1 * band ) + star + fill ) * frame.envIntensity;
}
fn hookEnvDiffuse( N: vec3f ) -> vec3f {
	let L = frame.sunDir;
	let wrap = pow( sat( dot( N, L ) * 0.5 + 0.5 ), 2.0 );
	return ( frame.skyIrradiance * ( 0.7 + 0.3 * N.y ) + frame.sunColor * ( 0.02 * INV_PI ) * wrap + SPACE_FILL * ( 0.022 * INV_PI ) * ( 0.6 + 0.4 * dot( N, -L ) ) ) * frame.envIntensity;
}
`,
	} );
	SceneLighting.set( 'envSpecular', env );
	SceneLighting.set( 'envDiffuse', env );

}
