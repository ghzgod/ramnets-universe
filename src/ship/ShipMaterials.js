import { Material } from '../engine/render/Material.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { surfaceModule, SceneLighting } from '../engine/render/wgsl/lighting.js';
import { Color } from '../engine/math/index.js';
import { TAIL_Z, NOSE_Z } from '../flight/tide.js';
import { SHIP_CONSTANTS } from './shipConstants.js';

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

const fl = ( x ) => x.toFixed( 5 );
const AT = SHIP_CONSTANTS.ATLAS;
const CABIN_LIGHTS = SHIP_CONSTANTS.CABIN_LIGHTS;

// ---- the craft model's materials: one WGSL surface per glTF material name. The Blender build stores metric box-projected
// UVs ( metres in the hull frame ); the shader lays a cell library over them, one cell per tile, panel or swatch, so
// nothing is stretched and no texture repeats by wrapping. Base colour, normal and ORM come from the atlases in the glb.
const craftModule = new ShaderModule( {
	name: 'craftHelpers',
	deps: [ commonModule, shipModule ],
	code: /* wgsl */`
// tangent frame from derivatives ( B runs down the image ), the map is +y up the image
fn crNormal( nt: vec3f, P: vec3f, N: vec3f, uv: vec2f ) -> vec3f {
	let dp1 = dpdx( P ); let dp2 = dpdy( P ); let du1 = dpdx( uv ); let du2 = dpdy( uv );
	let r1 = cross( dp2, N ); let r2 = cross( N, dp1 );
	var T = r1 * du1.x + r2 * du2.x; var B = r1 * du1.y + r2 * du2.y;
	let inv = inverseSqrt( max( max( dot( T, T ), dot( B, B ) ), 1e-20 ) );
	T *= inv; B *= inv;
	return normalize( T * nt.x - B * nt.y + N * nt.z );
}
// atlas uv of the cell rect ( x, y, w, h px ) at the fractional position f, inset three quarters of a texel
fn crAtlas( rect: vec4f, f: vec2f, size: vec2f ) -> vec2f {
	let e = 0.75 / rect.zw;
	return ( rect.xy + mix( e, vec2f( 1.0 ) - e, f ) * rect.zw ) / size;
}
`,
} );

// the three cell layouts: tile ( a 12 x 10 library of 150 mm tiles, rows offset ), panel ( 15 cells of 900 x 600 mm ), part ( a swatch )
function cellCode( cfg ) {

	if ( cfg.mode === 'tile' ) {

		return `
	var q = uvm / ${ fl( AT.tile.m ) };
	q.x += hash21( vec2f( floor( q.y ), 17.0 ) );
	let id = floor( q );
	let k = u32( hash21( id + vec2f( 3.0, 7.0 ) ) * ${ ( AT.tile.n - 0.01 ).toFixed( 2 ) } );
	let rect = vec4f( f32( k % ${ AT.tile.cols }u ) * ${ AT.tile.px }.0, f32( k / ${ AT.tile.cols }u ) * ${ AT.tile.px }.0, ${ AT.tile.px }.0, ${ AT.tile.px }.0 );
	let tone = 0.78 + 0.44 * hash21( id + vec2f( 11.0, 5.0 ) );`;

	}

	if ( cfg.mode === 'panel' ) {

		return `
	var q = uvm / vec2f( ${ fl( AT.panel.mw ) }, ${ fl( AT.panel.mh ) } );
	q.x += hash21( vec2f( floor( q.y ), 23.0 ) );
	let id = floor( q );
	let k = u32( hash21( id + vec2f( 5.0, 9.0 ) ) * ${ ( AT.panel.n - 0.01 ).toFixed( 2 ) } );
	let rect = vec4f( f32( k % ${ AT.panel.cols }u ) * ${ AT.panel.w }.0, ${ AT.panel.y0 }.0 + f32( k / ${ AT.panel.cols }u ) * ${ AT.panel.h }.0, ${ AT.panel.w }.0, ${ AT.panel.h }.0 );
	let tone = 0.97 + 0.06 * hash21( id + vec2f( 2.0, 13.0 ) );`;

	}

	const cells = cfg.cells.map( ( n ) => AT.part[ n ] );
	const v4 = ( c ) => `vec4f( ${ c.map( ( v ) => v.toFixed( 1 ) ).join( ', ' ) } )`;
	const pick = cells.length === 1 ? v4( cells[ 0 ] ) : `select( ${ v4( cells[ 0 ] ) }, ${ v4( cells[ 1 ] ) }, hash21( id + vec2f( 1.0, 2.0 ) ) > 0.5 )`;
	return `
	let q = uvm / ${ fl( AT.partM ) };
	let id = floor( q );
	let rect = ${ pick };
	let tone = 0.92 + 0.16 * hash21( id + vec2f( 7.0, 3.0 ) );`;

}

const SAMPLE = ( S ) => `
	let f = fract( q );
	let dq = dpdx( q ); let dr = dpdy( q );
	let auv = crAtlas( rect, f, ${ S } );
	let gx = dq * rect.zw / ${ S }; let gy = dr * rect.zw / ${ S };
	let tb = textureSampleGrad( aBase, smpAnisoClamp, auv, gx, gy );
	let tn = textureSampleGrad( aNrm, smpAnisoClamp, auv, gx, gy );
	let to = textureSampleGrad( aOrm, smpAnisoClamp, auv, gx, gy );`;

// the exterior ( lit, shadowed, environment lit ): one entry per material name in the glb
const EXT = {
	tile: { mode: 'tile', fill: 0.45 },
	blanket: { mode: 'panel', fill: 0.6 },
	carbon: { mode: 'part', cells: [ 'carbon_a' ], fill: 0.5 },
	alloy: { mode: 'part', cells: [ 'alloy' ], fill: 0.1 },
	duct: { mode: 'part', cells: [ 'duct' ], fill: 0.05, heat: true },
	pod: { mode: 'part', cells: [ 'pod' ], fill: 0.2 },
	gasket: { mode: 'part', cells: [ 'gasket' ], fill: 0.05 },
	soot: { mode: 'part', cells: [ 'soot' ], fill: 0 },
	heat: { mode: 'part', cells: [ 'heat' ], fill: 0 },
	blued: { mode: 'part', cells: [ 'blued' ], fill: 0 },
	batten: { mode: 'part', cells: [ 'batten' ], fill: 0.3 },
	anodised: { mode: 'part', cells: [ 'anodised' ], fill: 0.45 },
};
export const craftExteriorNames = Object.keys( EXT );

export function craftExteriorMaterial( name, tex ) {

	const cfg = EXT[ name ];
	return tideMaterial( {
		name: 'craft ' + name, modules: [ craftModule ], varyings: VARY, vertex: VERT, roughness: 0.6, metalness: 0, vertexColors: true,
		textures: { aBase: tex.base, aNrm: tex.nrm, aOrm: tex.orm },
		uniforms: cfg.heat ? { heat: [ 'f32', 0 ] } : {},
		surface: /* wgsl */`
	let uvm = vec2f( in.uv.x, 1.0 - in.uv.y );
	${ cellCode( cfg ) }
	${ SAMPLE( `vec2f( ${ AT.size.toFixed( 1 ) } )` ) }
	let N0 = normalize( in.N );
	s.normal = crNormal( tn.xyz * 2.0 - 1.0, in.P, N0, uvm );
	var alb = tb.rgb * ${ name === 'duct' ? 'mix( 1.0, tone, 0.6 )' : 'tone' };
	${ name === 'duct' ? 'let hz = sat( ( in.vs.vL.z - 6.9 ) / 0.6 ); alb *= mix( mix( vec3f( 1.0 ), vec3f( 1.45, 1.0, 0.55 ), sat( hz * 1.7 ) ), vec3f( 0.62, 0.82, 1.5 ), sat( ( hz - 0.55 ) * 2.3 ) );' : '' }
	${ name === 'tile' ? 'let sk = mx_fractal_noise_float3( vec3f( in.vs.vL.x * 9.0, in.vs.vL.y * 9.0, in.vs.vL.z * 0.5 ), 2, 2.0, 0.5 ); alb *= ( 1.0 - 0.12 * sat( sk * 2.0 + 0.3 ) * sat( ( in.vs.vL.z + 2.0 ) / 8.0 ) ) * ( 1.0 + 0.04 * mx_fractal_noise_float3( in.vs.vL * 0.42, 3, 2.0, 0.5 ) );' : '' }
	${ name === 'blanket' ? 'let gm = sat( smoothstep( 0.6, 1.5, abs( in.vs.vL.x ) ) * 0.6 + smoothstep( 1.0, 7.0, in.vs.vL.z ) * 0.5 ); alb *= mix( vec3f( 1.0 ), vec3f( 0.9, 0.85, 0.74 ), gm * 0.65 );' : '' }
	s.albedo = alb;
	s.roughness = to.g;

	s.metalness = to.b;
	s.ao = to.r * in.color.r;
	${ name === 'tile' ? 's.specularIntensity = 0.7;' : '' }
	let key = sat( dot( frame.sunColor, vec3f( 0.3, 0.59, 0.11 ) ) / 3.0 );
	let ln = normalize( in.vs.vLN );
	// environment term: the starfield's average light, leaning toward the disk, so the side away from the disk is not pure black
	let sky = vec3f( 0.30, 0.33, 0.42 ) * ( 0.03 + 0.03 * sat( dot( normalize( in.N ), frame.sunDir ) * 0.5 + 0.5 ) );
	s.emissive = alb * ( ${ fl( cfg.fill ) } * ( sat( ln.y ) * 0.8 + 0.2 ) * key + sky ) * s.ao + shRim( in.N, in.V, frame.sunDir, key );
	${ cfg.heat ? `{
		let p = in.vs.vL;
		let deep = sat( ( 7.4 - p.z ) / 0.6 );
		let nz = mx_fractal_noise_float3( p * 6.0, 2, 2.0, 0.5 );
		s.emissive += vec3f( 1.0, 0.45, 0.16 ) * ( 0.12 + 0.88 * mat.heat ) * 0.7 * deep * deep * ( 0.8 + 0.4 * nz );
	}` : '' }
`,
	} );

}

// the interior: lit by the cabin lamps ( CABIN_LIGHTS ) and a soft fill, in the hull frame, with the cell normal map,
// the baked per-vertex occlusion ( vertex colour red ) times the cell occlusion, and the cell emissive.
const lampWgsl = CABIN_LIGHTS.map( ( L ) => `{
		let a = vec3f( ${ L.a.map( fl ).join( ', ' ) } ); let b = vec3f( ${ L.b.map( fl ).join( ', ' ) } );
		let ab = b - a; let t = clamp( dot( p - a, ab ) / max( dot( ab, ab ), 1e-4 ), 0.0, 1.0 );
		let d = a + ab * t - p; let l2 = dot( d, d ); let Ld = d * inverseSqrt( l2 + 1e-4 );
		let lam = max( dot( nl, Ld ), 0.0 ) * 0.85 + 0.15 * sat( dot( n0, Ld ) * 0.5 + 0.5 );
		let att = ${ fl( L.k * 0.8 ) } / ( 1.0 + l2 * ${ L.glow ? '0.8' : '1.6' } );
		let c = vec3f( ${ L.col.map( fl ).join( ', ' ) } ) * att;
		acc += c * lam;
		let hh = normalize( Ld + vl );
		spec += c * pow( max( dot( nl, hh ), 0.0 ), shin ) * ( 0.08 + 0.9 * metal );
	}` ).join( '\n' );

const CABIN_IRR = 2.6;

export function craftInteriorMaterial( name, tex ) {

	const cell = AT.int.cells[ name ];
	const S = `vec2f( ${ AT.int.w.toFixed( 1 ) }, ${ AT.int.h.toFixed( 1 ) } )`;
	return tideMaterial( {
		name: 'craft int ' + name, modules: [ craftModule ], varyings: VARY, vertex: VERT, lit: false, receiveShadows: false, vertexColors: true,
		textures: { aBase: tex.base, aNrm: tex.nrm, aOrm: tex.orm, aEmi: tex.emi },
		surface: /* wgsl */`
	let uvm = vec2f( in.uv.x, 1.0 - in.uv.y );
	let q = uvm / ${ fl( cell.m ) };
	let id = floor( q );
	let rect = vec4f( ${ cell.x }.0, ${ cell.y }.0, ${ AT.int.cell }.0, ${ AT.int.cell }.0 );
	${ SAMPLE( S ) }
	let te = textureSampleGrad( aEmi, smpAnisoClamp, auv, gx, gy );
	let p = in.vs.vL;
	let n0 = normalize( in.vs.vLN );
	let nl = crNormal( tn.xyz * 2.0 - 1.0, p, n0, uvm );
	let vl = normalize( transpose( shRot( draw.model ) ) * in.V );
	let metal = to.b;
	let shin = 4.0 + 120.0 * ( 1.0 - to.g ) * ( 1.0 - to.g );
	var acc = vec3f( 0.0 );
	var spec = vec3f( 0.0 );
	${ lampWgsl }
	// in.color is the baked cabin irradiance / 4 (lamps and window light, bounced); the analytic lamps only add normal-map detail
	let irr = in.color.rgb * ${ fl( CABIN_IRR ) };
	let ir = irr / ( vec3f( 1.0 ) + 1.7 * irr );
	let fill = vec3f( 0.2, 0.198, 0.2 ) + vec3f( 0.01, 0.015, 0.025 ) * ( 0.5 + 0.5 * nl.y );
	let ao = to.r;
	let alb = tb.rgb * ( 0.96 + 0.08 * hash21( id + vec2f( 4.0, 8.0 ) ) );
	s.albedo = vec3f( 0.0 );
	s.emissive = alb * ( 1.0 - 0.6 * metal ) * ( ( fill + ir ) * ao + acc * 0.3 * ao ) + spec * mix( vec3f( 1.0 ), alb, metal ) * ao * 0.5 + te.rgb * 6.0;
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
