import { Material } from '../engine/render/Material.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { surfaceModule, SceneLighting } from '../engine/render/wgsl/lighting.js';
import { Color } from '../engine/math/index.js';
import { TAIL_Z, NOSE_Z } from '../flight/tide.js';
import { TOP_MAP, TILE_METRES, GRAD } from './ShipTextures.js';
import { CABIN_LIGHTS } from './cabin.js';
import { SEAT_X, SEAT_Y, SEAT_Z } from './seat.js';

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
// a cool rim from the disk side, so the dark hull always separates from the black sky: n, v world, key = sat( sun luma / 3 )
fn shRim( n: vec3f, v: vec3f, sunDir: vec3f, key: f32 ) -> vec3f {
	let r = pow( 1.0 - sat( dot( n, v ) ), 2.6 );
	let side = 0.55 + 0.45 * sat( dot( n, sunDir ) + 0.35 );
	return vec3f( 0.38, 0.55, 1.0 ) * r * side * ( 0.035 + 0.05 * key );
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

// is the hull being stretched or slid right now ( the eye-frame furniture is not deformed, so it is hidden then )
export const tideActive = () => tidePrev.k > 0 || tidePrev.l0 !== 1 || tidePrev.slide !== 0;

const rgb = ( r, g, b ) => new Color().setRGB( r, g, b );

// Upper surfaces: matte ceramic white from the baked plan-view map ( panel lines, seams, rivets, grime, scorch aft, ambient
// occlusion ), sampled by ship-space x, z. Steep faces ( the canopy facets seen edge on, the sides ) fall back to a plain
// panel grid in the same white so nothing smears.
export function hullMaterial( tex ) {

	return tideMaterial( {
		name: 'ship hull', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.6, metalness: 0,
		textures: { topAlb: tex.topAlb, topNrm: tex.topNrm },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let uvT = vec2f( ( p.x - ${ TOP_MAP.x0.toFixed( 4 ) } ) / ${ ( TOP_MAP.x1 - TOP_MAP.x0 ).toFixed( 4 ) }, ( p.z - ${ TOP_MAP.z0.toFixed( 4 ) } ) / ${ ( TOP_MAP.z1 - TOP_MAP.z0 ).toFixed( 4 ) } );
	let ta = textureSample( topAlb, smpAnisoClamp, uvT );
	let tn = textureSample( topNrm, smpAnisoClamp, uvT );
	let up = smoothstep( 0.45, 0.7, ln.y );
	// fallback for steep faces
	let q = shPlane( p, ln );
	let panels = shGrid( q, vec2f( 1.9, 1.35 ), 0.007 );
	let grime = mx_fractal_noise_float3( p * vec3f( 0.8, 1.6, 0.22 ), 3, 2.0, 0.5 );
	var alb2 = vec3f( 0.6 ) * ( 1.0 - 0.07 * sat( grime * 1.4 + 0.25 ) );
	alb2 = mix( alb2, alb2 * vec3f( 0.25, 0.25, 0.27 ), panels.x * 0.6 );
	let g = ( tn.xy - 0.5 ) / ${ GRAD.toFixed( 3 ) };
	let nc = normalize( ln - vec3f( g.x, 0.0, g.y ) * up );
	s.normal = shRot( draw.model ) * nc;
	s.albedo = mix( alb2, ta.rgb, up );
	s.roughness = mix( 0.6, ta.a, up );
	s.metalness = 0.0;
	s.ao = mix( 1.0 - 0.3 * panels.x, tn.z, up );
	// a small scattered-glow fill on upward faces, scaled by the key light, so the white deck reads white from behind
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	s.emissive = s.albedo * 0.6 * sat( ln.y ) * key * s.ao + shRim( in.N, in.V, frame.sunDir, key );
`,
	} );

}

// Black heat-shield tiles: a baked 8 x 8 patch ( 0.3 m tiles, offset rows, bevel, gaps, char, soot, scratches ) repeated
// every 2.4 m on the dominant plane of the face. Albedo about 0.05, a little lighter than pure black.
export function tileMaterial( tex ) {

	return tideMaterial( {
		name: 'ship tiles', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.7, metalness: 0,
		textures: { tileAlb: tex.tileAlb, tileNrm: tex.tileNrm },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let a = abs( ln );
	let useY = a.y >= a.x && a.y >= a.z;
	let useX = a.x >= a.z;
	let q = shPlane( p, ln ) / ${ TILE_METRES.toFixed( 2 ) };
	let ta = textureSample( tileAlb, smpAnisoRepeat, q );
	let tn = textureSample( tileNrm, smpAnisoRepeat, q );
	let eu = select( select( vec3f( 1.0, 0.0, 0.0 ), vec3f( 0.0, 0.0, 1.0 ), useX ), vec3f( 1.0, 0.0, 0.0 ), useY );
	let ev = select( select( vec3f( 0.0, 1.0, 0.0 ), vec3f( 0.0, 1.0, 0.0 ), useX ), vec3f( 0.0, 0.0, 1.0 ), useY );
	let g = ( tn.xy - 0.5 ) / ${ GRAD.toFixed( 3 ) };
	let nc = normalize( ln - ( eu * g.x + ev * g.y ) );
	s.normal = shRot( draw.model ) * nc;
	// the 2.4 m patch repeats, so every 1.2 m panel gets its own tone and gloss from its world position, plus a slow drift
	let salt = dot( a, vec3f( 7.0, 13.0, 29.0 ) );
	let pid = floor( q * 2.0 );
	let h1 = hash21( pid + vec2f( salt, salt * 0.37 ) );
	let h2 = hash21( pid.yx * 1.31 + vec2f( salt * 0.61, 4.0 ) );
	let drift = mx_fractal_noise_float3( p * 0.42, 3, 2.0, 0.5 );
	s.albedo = ta.rgb * ( 0.8 + 0.4 * h1 ) * ( 1.0 + 0.3 * drift );
	s.roughness = clamp( ta.a + ( h2 - 0.5 ) * 0.28 + 0.1 * drift, 0.3, 0.95 );
	s.metalness = 0.0;
	s.ao = tn.z;
	s.specularIntensity = 0.7;
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	s.emissive = shRim( in.N, in.V, frame.sunDir, key );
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
	let big = mx_fractal_noise_float3( p * 0.6, 2, 2.0, 0.5 );
	s.albedo = vec3f( 0.15, 0.152, 0.158 ) * ( 0.9 + 0.14 * sat( n + 0.5 ) ) * ( 1.0 + 0.2 * big );
	s.roughness = 0.5 + 0.1 * n;
	s.metalness = 0.0;
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	s.emissive = s.albedo * ( 0.5 * key + 0.1 * sat( in.N.y * 0.5 + 0.5 ) ) + shRim( in.N, in.V, frame.sunDir, key );
`,
	} );

}

// The lit white leading edge of the wing blades: matte ceramic white, so the swept shape reads against the black sky.
export function edgeMaterial() {

	return tideMaterial( {
		name: 'ship wing edge', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.5, metalness: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let n = mx_fractal_noise_float3( p * 14.0, 2, 2.0, 0.5 );
	s.albedo = vec3f( 0.74, 0.74, 0.72 ) * ( 0.94 + 0.08 * n );
	s.roughness = 0.5;
	s.metalness = 0.0;
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	s.emissive = s.albedo * 0.35 * key + shRim( in.N, in.V, frame.sunDir, key ) + vec3f( 0.01, 0.012, 0.016 );
`,
	} );

}

// ---- the cabin: lit by its own lamps ( ShipGeometry CABIN_LIGHTS ) plus a soft fill, so it reads at the default exposure
// while the sky outside stays bright. Unlit materials: the colour is albedo x ( fill + the sum of the lamps ), in the eye frame.
const fl = ( x ) => x.toFixed( 4 );
const cabinLightWgsl = CABIN_LIGHTS.map( ( L ) => {

	const a = L.a, b = L.b;
	return `{
		let a = vec3f( ${ a.map( fl ).join( ', ' ) } ); let b = vec3f( ${ b.map( fl ).join( ', ' ) } );
		let ab = b - a; let t = clamp( dot( p - a, ab ) / max( dot( ab, ab ), 1e-4 ), 0.0, 1.0 );
		let d = a + ab * t - p; let l2 = dot( d, d ); let Ld = d * inverseSqrt( l2 + 1e-4 );
		let lam = 0.3 + 0.7 * max( dot( n, Ld ), 0.0 );
		acc += vec3f( ${ L.col.map( fl ).join( ', ' ) } ) * ${ fl( L.k * 0.8 ) } * lam / ( 1.0 + l2 * ${ L.glow ? '0.8' : '1.6' } );
	}`;

} ).join( '\n' );

// kind: panel | quilt | seat. eye: the mesh is in the pilot's eye frame ( the dash seat ), not the hull frame
export function cabinMaterial( kind, eye = false ) {

	const quilt = kind === 'quilt', seat = kind === 'seat', frame = kind === 'frame';
	const mk = eye ? ( o ) => new Material( o ) : tideMaterial;
	return mk( {
		name: 'ship cabin ' + kind, modules: [ shipModule ], varyings: VARY, vertex: VERT, lit: false, receiveShadows: false, vertexColors: seat,
		surface: /* wgsl */`
	let p = in.vs.vL${ eye ? ` + vec3f( ${ fl( SEAT_X ) }, ${ fl( SEAT_Y ) }, ${ fl( SEAT_Z ) } )` : '' };
	let n = normalize( in.vs.vLN );
	var acc = vec3f( 0.0 );
	${ cabinLightWgsl }
	let fill = vec3f( 0.33, 0.325, 0.33 ) + vec3f( 0.03, 0.045, 0.07 ) * ( 0.5 + 0.5 * n.y );
	let q = shPlane( p, n );
	let fine = mx_noise_float3( p * 40.0 );
	${ seat ? `
	let variant = in.color.r;
	var alb = mix( vec3f( 0.13, 0.125, 0.12 ), vec3f( 0.07, 0.07, 0.075 ), step( 4.5, variant ) );
	alb = mix( alb, vec3f( 0.5, 0.48, 0.45 ), step( 5.5, variant ) ) * ( 0.94 + 0.06 * fine );
	` : frame ? `
	var alb = vec3f( 0.06, 0.062, 0.066 ) * ( 0.94 + 0.06 * fine );
	` : quilt ? `
	let c = q / 0.36;
	let da = abs( fract( c.x + c.y ) - 0.5 );
	let db = abs( fract( c.x - c.y ) - 0.5 );
	let st = 1.0 - smoothstep( 0.012, 0.03, min( da, db ) );
	let puff = sat( 1.0 - 2.0 * length( vec2f( da, db ) - 0.25 ) );
	var alb = vec3f( 0.07, 0.075, 0.085 ) * ( 0.8 + 0.2 * puff ) * ( 0.97 + 0.03 * fine );
	alb = mix( alb, vec3f( 0.045, 0.05, 0.058 ), st * 0.7 );
	` : `
	let g = shGrid( q, vec2f( 0.9, 0.6 ), 0.006 );
	var alb = vec3f( 0.36, 0.365, 0.375 ) * ( 0.93 + 0.07 * fine );
	alb = mix( alb, alb * 0.35, g.x * 0.8 );
	alb *= mix( 1.0, 0.6, smoothstep( 0.8, 0.95, n.y ) ); // the floor is darker
	alb *= mix( 1.0, 0.66, smoothstep( 0.8, 0.95, - n.y ) ); // the ceiling a touch darker, light grey
	` }
	s.albedo = vec3f( 0.0 );
	s.emissive = alb * ( fill + acc );
`,
	} );

}

// pod lids: frosted pale glass, a soft cool glow brightest at the lid centre and fading to its edges ( hull frame, pods at x +-1.38, z 1.75 )
export function lidMaterial() {

	return tideMaterial( {
		name: 'ship cabin lid', modules: [ shipModule ], varyings: VARY, vertex: VERT, lit: false, receiveShadows: false,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let u = ( p.x - sign( p.x ) * 1.38 ) / 0.3;
	let v = ( p.z - 1.75 ) / 0.83;
	let glow = 1.0 - smoothstep( 0.0, 1.1, length( vec2f( u, v ) ) );
	let base = vec3f( 0.6, 0.66, 0.72 ) * ( 0.97 + 0.03 * mx_noise_float3( p * 30.0 ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = base * 0.45 + vec3f( 0.35, 0.55, 0.9 ) * glow * 1.6;
`,
	} );

}

// the glowing ceiling strips, footwell and pod lids, and the amber lamps: unlit, one colour each
export function cabinLightMaterial( name, col ) {

	return tideMaterial( {
		name: 'ship cabin ' + name, modules: [ shipModule ], varyings: VARY, vertex: VERT, lit: false, receiveShadows: false,
		surface: /* wgsl */`
	s.albedo = vec3f( 0.0 );
	s.emissive = vec3f( ${ col.map( fl ).join( ', ' ) } );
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


// One pane per window, double sided: from outside dark coated glass with a faint cool reflection, from inside almost clear.
export function glassMaterial() {

	return tideMaterial( {
		name: 'ship glass', modules: [ shipModule ], varyings: VARY, vertex: VERT,
		lit: false, transparent: true, blending: 'normal', side: 'double', depthWrite: false, receiveShadows: false,
		surface: /* wgsl */`
	let fr = pow( 1.0 - abs( dot( normalize( in.N ), normalize( in.V ) ) ), 3.0 );
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	let outside = vec3f( 0.012, 0.024, 0.04 ) + vec3f( 0.16, 0.26, 0.42 ) * fr * ( 0.25 + 0.75 * key ) + shRim( in.N, in.V, frame.sunDir, key ) * 2.0;
	s.albedo = vec3f( 0.0 );
	s.emissive = select( vec3f( 0.0 ), outside, in.front );
	s.alpha = select( 0.04, 0.62, in.front );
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

// The engine ducts: dark alloy walls that glow orange toward the throat, scaled by `heat` ( 0..1 ).
export function nozzleMaterial() {

	return tideMaterial( {
		name: 'ship duct', modules: [ shipModule ], varyings: VARY, vertex: VERT, roughness: 0.4, metalness: 1,
		uniforms: { heat: [ 'f32', 0 ] },
		surface: /* wgsl */`
	let p = in.vs.vL;
	let n = mx_fractal_noise_float3( p * 6.0, 2, 2.0, 0.5 );
	s.albedo = vec3f( 0.11, 0.115, 0.125 ) * ( 0.92 + 0.12 * n );
	s.metalness = 0.9;
	s.roughness = 0.42 + 0.08 * n;
	let deep = sat( ( ${ ( 7.4 ).toFixed( 3 ) } - p.z ) / 0.6 );
	s.emissive = vec3f( 1.0, 0.45, 0.16 ) * ( 0.12 + 0.88 * mat.heat ) * 0.7 * deep * deep * ( 0.8 + 0.4 * n );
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
	let r = max( abs( p.x ), abs( p.y ) );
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
