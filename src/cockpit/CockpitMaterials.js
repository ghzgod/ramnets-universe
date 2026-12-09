import { Material } from '../engine/render/Material.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Color } from '../engine/math/index.js';
import { Texture } from '../engine/gpu/Texture.js';
import { GPU } from '../engine/gpu/GPU.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { WINDOW, WIND_R, MARS, screenQuads } from './layout.js';

// Cockpit-only materials (Tidewater PBR surface snippets, like src/ship/ShipMaterials.js). Everything reads the
// ship-space position `vL` (metres, the eye is the origin) so patterns stay glued to the cabin.
//
// Lighting: the engine's key light is the accretion disk ( frame.sunDir / sunColor ). The cabin is lit only where
// the ray toward the disk passes through the windshield, so `cpSun` ( set by each surface, read by the engine's
// materialSunModulation hook ) multiplies the key light by a soft windshield-opening test: the frame and the roof
// shadow the interior, the disk shows up as a warm rim on whatever faces the glass. The engine's shadow maps are
// not used ( receiveShadows false ): their cascades are sized for the 18 m craft, not a 3 m cabin.

const f = ( x ) => x.toFixed( 5 );
const v3 = ( v ) => `vec3f( ${ f( v.x ) }, ${ f( v.y ) }, ${ f( v.z ) } )`;
const quads = screenQuads();

// half-plane distance ( degrees ) outside the windshield polygon, unrolled
function windowEdges() {

	const n = WINDOW.length;
	let s = '';
	for ( let i = 0; i < n; i ++ ) {

		const a = WINDOW[ i ].p, b = WINDOW[ ( i + 1 ) % n ].p;
		const tx = b[ 0 ] - a[ 0 ], ty = b[ 1 ] - a[ 1 ], l = Math.hypot( tx, ty );
		const nx = ty / l, ny = - tx / l, c = nx * a[ 0 ] + ny * a[ 1 ];
		s += `\td = max( d, ${ f( nx ) } * a.x + ${ f( ny ) } * a.y - ${ f( c ) } );\n`;

	}

	return s;

}

// dim cool light the screens throw on their surroundings: centre, facing, colour*strength
function screenGlow() {

	const spec = { worlds: [ 0.22, 0.55, 1.0, 1.0 ], nav: [ 0.2, 0.6, 1.0, 0.8 ], flight: [ 0.2, 0.55, 1.0, 0.7 ], galaxy: [ 0.2, 0.55, 1.0, 0.7 ], clocks: [ 0.3, 0.6, 1.0, 0.7 ], mars: [ 0.2, 0.6, 1.0, 0.9 ] };
	let s = '';
	for ( const k in spec ) {

		const q = quads[ k ], c = spec[ k ];
		const k0 = q.w * q.h * c[ 3 ];
		s += `\t{ let d = p - ${ v3( q.center ) }; let r2 = dot( d, d ) + 0.03; let dn = d * inverseSqrt( r2 );\n`;
		s += `\tlet fc = max( dot( dn, ${ v3( q.normal ) } ), 0.0 ); let lam = max( dot( n, - dn ) * 0.6 + 0.4, 0.0 );\n`;
		s += `\tg += vec3f( ${ f( c[ 0 ] ) }, ${ f( c[ 1 ] ) }, ${ f( c[ 2 ] ) } ) * ${ f( k0 ) } * fc * lam / r2; }\n`;

	}

	return s;

}

const cabinModule = new ShaderModule( {
	name: 'cockpitCabin',
	deps: [ commonModule ],
	code: /* wgsl */`
var<private> cpSun: f32 = 1.0;
fn materialSunModulation( P: vec3f, N: vec3f ) -> vec3f { return vec3f( cpSun ); }
fn cpRot( m: mat4x4f ) -> mat3x3f {
	return mat3x3f( normalize( m[ 0 ].xyz ), normalize( m[ 1 ].xyz ), normalize( m[ 2 ].xyz ) );
}
// signed distance ( degrees, > 0 outside ) of ( yaw, elevation ) from the windshield opening
fn cpWindowSd( a: vec2f ) -> f32 {
	var d = -1e6;
${ windowEdges() }	return d;
}
fn cpAngles( h: vec3f ) -> vec2f {
	return vec2f( degrees( atan2( h.x, -h.z ) ), degrees( asin( clamp( h.y / max( length( h ), 1e-4 ), -1.0, 1.0 ) ) ) );
}
// how much of the key light at ship-space point q arrives through the glass ( the sphere of the windshield around the eye )
fn cpSunVis( q: vec3f, L: vec3f ) -> f32 {
	let b = dot( q, L );
	let c = dot( q, q ) - ${ f( WIND_R * WIND_R ) };
	let t = -b + sqrt( max( b * b - c, 0.0 ) );
	return 1.0 - smoothstep( -1.2, 4.5, cpWindowSd( cpAngles( q + L * t ) ) );
}
// the window as seen in a mirror: what a ship-space direction R reflects when it leaves through the glass
fn cpWindowEnv( R: vec3f, L: vec3f ) -> vec3f {
	let inside = 1.0 - smoothstep( -2.0, 6.0, cpWindowSd( cpAngles( R ) ) );
	let lobe = exp( ( dot( R, L ) - 1.0 ) / 0.35 );
	let band = exp( - R.y * R.y / 0.02 ) * exp( ( dot( normalize( R.xz + vec2f( 1e-4 ) ), normalize( L.xz + vec2f( 1e-4 ) ) ) - 1.0 ) / 0.5 );
	let warm = frame.sunColor * ( 0.06 * lobe + 0.05 * band );
	return inside * ( vec3f( 0.012, 0.014, 0.02 ) + warm );
}
fn cpScreenGlow( p: vec3f, n: vec3f ) -> vec3f {
	var g = vec3f( 0.0 );
${ screenGlow() }	return g;
}
// distance ( degrees ) of ( yaw, elevation ) from the nearest corner of the windshield polygon
fn cpCornerD( a: vec2f ) -> f32 {
	var d = 1e6;
${ WINDOW.map( ( w ) => `	d = min( d, length( a - vec2f( ${ f( w.p[ 0 ] ) }, ${ f( w.p[ 1 ] ) } ) ) );
` ).join( '' ) }	return d;
}
fn cpHash( p: vec3f ) -> f32 { return fract( sin( dot( p, vec3f( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ); }
`,
} );

const VERT = 'o.vL = v.position; o.vLN = v.normal;';
const VARY = { vL: 'vec3f', vLN: 'vec3f' };
const rgb = ( r, g, b ) => new Color().setRGB( r, g, b );

// the shared prologue of the lit materials: position, ship-space normal, rotation, key light through the window
const PRE = /* wgsl */`
	let p = in.vs.vL;
	let ln = normalize( in.vs.vLN );
	let rot = cpRot( draw.model );
	let Ls = normalize( transpose( rot ) * frame.sunDir );
	cpSun = cpSunVis( p, Ls );
	let winEye = cpSunVis( vec3f( 0.0 ), Ls );
`;

// closing: ambient from the screens and a small warm bounce of the disk light ( there is no radiosity )
// glow: ambient light of the screens, bounce: warm bounce of the disk light, amb: ambient radiance as a multiple of the
// albedo ( the dim cool fill of the cabin ), metal: WGSL expression for the metalness the surface set ( bounce and
// ambient are diffuse ), sheen: gain of the mirror image of the window, wrap: wrapped diffuse of the disk light ( rim )
const post = ( glow, bounce, amb, metal = '0.0', sheen = 1.0, wrap = 0.1 ) => /* wgsl */`
	let dif = 1.0 - ( ${ metal } );
	let wr = pow( sat( dot( ln, Ls ) * 0.5 + 0.5 ), 2.0 );
	s.emissive += dif * alb * ( cpScreenGlow( p, ln ) * ${ f( glow ) } + frame.sunColor * ( ${ f( bounce ) } * winEye * ( 0.55 + 0.45 * ln.z ) + ${ f( wrap ) } * wr * cpSun ) + vec3f( 0.92, 1.0, 1.14 ) * ${ f( amb ) } * ( 0.55 + 0.45 * ln.y ) );
	{
		let ndv = sat( dot( s.normal, in.V ) );
		let fr = 0.04 + 0.96 * pow( 1.0 - ndv, 5.0 );
		let Rm = normalize( transpose( rot ) * reflect( -in.V, s.normal ) );
		s.emissive += cpWindowEnv( Rm, Ls ) * fr * ( 1.0 - 0.6 * s.roughness ) * ( ${ typeof sheen === 'number' ? f( sheen ) : sheen } );
	}
`;

function lit( name, o ) {

	return new Material( {
		name, modules: [ cabinModule ], varyings: VARY, vertex: VERT, vertexColors: true, receiveShadows: false,
		defines: { MATERIAL_SUN_MODULATION: 1 }, ...o,
	} );

}

// Matte anti-glare dash: albedo #141518 .. #1d1e21 with a fine woven grain ( real scale, no low-frequency blotches ),
// a satin trim variant ( r = 1 ) that catches the disk light, a steel knob variant ( r = 2 ), the floor ( r = 3 ) and
// the seat's dark upholstery ( r = 4 ).
export function dashMaterial() {

	return lit( 'cockpit dash', {
		roughness: 0.75, metalness: 0,
		surface: PRE + /* wgsl */`
	let variant = in.color.r;
	let grain = mx_noise_float3( p * 520.0 );
	let weave = 0.5 + 0.5 * sin( p.x * 2400.0 ) * sin( ( p.y + p.z ) * 2400.0 );
	var alb = vec3f( 0.0072, 0.0076, 0.0090 ) * ( 0.94 + 0.07 * grain + 0.05 * weave );
	var rough = 0.8 + 0.06 * grain;
	var metal = 0.0;
	let isTrim = step( 0.5, variant ) * step( variant, 1.5 );
	let isKnob = step( 1.5, variant ) * step( variant, 2.5 );
	let isFloor = step( 2.5, variant ) * step( variant, 3.5 );
	let isSeat = step( 3.5, variant ) * step( variant, 4.5 );
	let isPanel = step( 4.5, variant ) * step( variant, 5.5 );
	let isMetal = step( 5.5, variant );
	alb = mix( alb, vec3f( 0.016, 0.0165, 0.019 ) * ( 0.96 + 0.06 * grain ), isTrim );
	rough = mix( rough, 0.42 + 0.05 * grain, isTrim );
	alb = mix( alb, vec3f( 0.004, 0.0045, 0.0055 ), isKnob );
	rough = mix( rough, 0.32 + 0.1 * grain, isKnob );
	// floor: ribbed deck plate
	let rib = smoothstep( 0.2, 0.5, abs( fract( p.x * 14.0 ) - 0.5 ) ) * 0.6 + smoothstep( 0.2, 0.5, abs( fract( p.z * 14.0 ) - 0.5 ) ) * 0.4;
	alb = mix( alb, vec3f( 0.006, 0.0062, 0.007 ) * ( 0.6 + 0.8 * rib ), isFloor );
	rough = mix( rough, 0.55 + 0.25 * rib, isFloor );
	// seat: matte dark upholstery ( about #1d1f22 .. #2a2c30 ), a fine weave, almost no sheen; the panel and seams a step darker
	let nap = 0.5 + 0.5 * sin( p.x * 900.0 ) * sin( p.z * 900.0 );
	let seatAlb = vec3f( 0.0200, 0.0182, 0.0170 ) * ( 0.9 + 0.12 * grain + 0.06 * nap );
	alb = mix( alb, seatAlb, isSeat );
	alb = mix( alb, vec3f( 0.0055, 0.0058, 0.0066 ) * ( 0.9 + 0.1 * grain ), isPanel );
	rough = mix( rough, 0.94, max( isSeat, isPanel ) );
	// worn metal: brushed grey with bright rubbed patches
	let rub = sat( ( mx_noise_float3( p * 90.0 + 3.0 ) * 0.5 + 0.5 ) * 1.3 - 0.3 );
	alb = mix( alb, vec3f( 0.105, 0.1, 0.095 ) * ( 0.7 + 0.5 * rub ), isMetal );
	rough = mix( rough, 0.46 - 0.2 * rub, isMetal );
	metal = isKnob * 0.9 + isMetal * 0.6;
	let nl = normalize( ln + vec3f( grain, mx_noise_float3( p * 520.0 + 9.0 ), mx_noise_float3( p * 520.0 + 4.0 ) ) * 0.03 * ( 1.0 - isKnob ) );
	s.normal = rot * nl;
	s.albedo = alb;
	s.roughness = clamp( rough, 0.2, 1.0 );
	s.metalness = metal;
	s.emissive = vec3f( 0.0 );
` + post( 40, 0.5, 6.0, 'isMetal * 0.6', '1.0 - 0.9 * isSeat - 0.6 * isPanel - 0.75 * isMetal', 0.1 ) + /* wgsl */`
	// the lip and the seat edge catch the disk light: a warm grazing rim where the window sees them
	let rimT = ( isTrim + 0.15 * isSeat ) * cpSun * pow( sat( dot( ln, Ls ) ), 1.5 );
	let grazing = pow( 1.0 - sat( dot( s.normal, in.V ) ), 2.0 );
	s.emissive += frame.sunColor * rimT * ( 0.12 + 0.5 * grazing );
`,
		defines: { MATERIAL_SUN_MODULATION: 1 },
	} );

}

// Windshield frame: satin painted metal, #45433c on the outer band, #24231f on the inner lip ( r = 1 ), bolt heads
// ( r = 2 ). Only a faint, fine edge wear on the corners and around the bolts, no blotches.
export function frameMaterial() {

	return lit( 'cockpit frame', {
		roughness: 0.5, metalness: 0,
		surface: PRE + /* wgsl */`
	let variant = in.color.r;
	let across = in.uv.y;
	let fine = mx_noise_float3( p * 900.0 );
	let fine2 = mx_noise_float3( p * 300.0 + 7.0 );
	let isLip = step( 0.5, variant ) * step( variant, 1.5 );
	let isBolt = step( 1.5, variant );
	let edge = 1.0 - smoothstep( 0.0, 0.12, min( across, 1.0 - across ) );
	let corner = 1.0 - smoothstep( 5.0, 14.0, cpCornerD( cpAngles( p ) ) );
	let wear = sat( ( fine2 * 0.5 + 0.5 ) * 1.4 - 0.55 ) * edge * corner * ( 1.0 - isBolt );
	var alb = vec3f( 0.0595, 0.0561, 0.0452 ) * ( 0.96 + 0.06 * fine );
	alb = mix( alb, vec3f( 0.0176, 0.0168, 0.0137 ), isLip );
	alb = mix( alb, vec3f( 0.2, 0.195, 0.19 ), wear * 0.55 );
	alb = mix( alb, vec3f( 0.2, 0.195, 0.19 ) * ( 0.8 + 0.3 * fine ), isBolt );
	var rough = 0.66 + 0.05 * fine;
	rough = mix( rough, 0.38 + 0.1 * fine, max( wear, isBolt ) );
	let metal = max( wear * 0.6, isBolt * 0.85 );
	let nl = normalize( ln + vec3f( fine, mx_noise_float3( p * 900.0 + 5.0 ), mx_noise_float3( p * 900.0 + 2.0 ) ) * 0.02 );
	s.normal = rot * nl;
	s.albedo = alb;
	s.roughness = clamp( rough, 0.2, 1.0 );
	s.metalness = metal;
	s.envIntensity = 0.1;
	s.emissive = vec3f( 0.0 );
` + post( 30, 0.2, 5.0, 'metal', 0.1, 0.03 ),
		defines: { MATERIAL_SUN_MODULATION: 1 },
	} );

}

// Quilted insulation on the cabin shell: soft padded diamonds in warm off-white to tan fabric laid out in metres on the
// shell. The pillow height drives a soft normal, the seams are stitched ( dark groove, pale thread dashes ), the cloth
// has a fine weave and a velvet rim. No low-frequency noise.
export function quiltMaterial() {

	return lit( 'cockpit quilt', {
		roughness: 0.9, metalness: 0,
		surface: PRE + /* wgsl */`
	let Rd = max( length( p ), 0.5 );
	let d = p / Rd;
	let th = atan2( d.x, -d.z );
	let ph = asin( clamp( d.y, -1.0, 1.0 ) );
	let mu = th * Rd * 0.55;
	let mv = ph * Rd;
	let cell = 0.36;
	let amp = 0.085;
	let h0 = cpQuilt( mu, mv, cell );
	let e = 0.008;
	let hx = ( cpQuilt( mu + e, mv, cell ) - h0 ) / e;
	let hy = ( cpQuilt( mu, mv + e, cell ) - h0 ) / e;
	let te = vec3f( cos( th ), 0.0, sin( th ) );
	let tn = vec3f( - sin( ph ) * sin( th ), cos( ph ), sin( ph ) * cos( th ) );
	let weave = sin( p.x * 1800.0 + p.z * 900.0 ) * sin( p.y * 1800.0 - p.z * 900.0 );
	let fine = mx_noise_float3( p * 700.0 );
	let nl = normalize( ln - amp * ( hx * te * 0.55 + hy * tn ) + vec3f( weave, fine, weave * fine ) * 0.012 );
	let top = smoothstep( 0.0, 0.55, h0 );
	let st = cpStitch( mu, mv, cell );
	var alb = vec3f( 0.40, 0.355, 0.265 ) * ( 0.88 + 0.12 * top ) * ( 0.96 + 0.04 * weave );
	alb = mix( alb, vec3f( 0.5, 0.45, 0.34 ), st * 0.8 );
	alb *= 1.0 - 0.4 * ( 1.0 - top ) * ( 1.0 - st );
	s.normal = rot * nl;
	s.albedo = alb;
	s.roughness = 0.9;
	s.metalness = 0.0;
	s.ao = mix( 0.2, 1.0, top );
	s.emissive = vec3f( 0.0 );
` + post( 6, 0.5, 5.0, '0.0', 0.0, 0.9 ) + /* wgsl */`
	// velvet: fabric brightens at grazing angles
	let vel = pow( 1.0 - sat( dot( s.normal, in.V ) ), 3.0 );
	s.emissive += alb * ( vec3f( 0.92, 1.0, 1.14 ) * 0.35 + frame.sunColor * 0.6 * cpSun ) * vel * 0.5;
`,
		modules: [ cabinModule, quiltModule ],
		defines: { MATERIAL_SUN_MODULATION: 1 },
	} );

}

const quiltModule = new ShaderModule( {
	name: 'cockpitQuilt',
	deps: [ commonModule ],
	code: /* wgsl */`
// diamond pillow height 0 .. 1 over metric coordinates ( mu, mv ), seams where the lattice lines are
fn cpQuilt( mu: f32, mv: f32, cell: f32 ) -> f32 {
	let a = ( mu + mv ) / ( cell * 1.41421 );
	let b = ( mu - mv ) / ( cell * 1.41421 );
	let sa = sin( PI * fract( a ) );
	let sb = sin( PI * fract( b ) );
	return sqrt( max( sa * sb, 0.0 ) );
}
// stitching along the seams: pale thread dashes ( 0 .. 1 ) on both lattice directions
fn cpStitch( mu: f32, mv: f32, cell: f32 ) -> f32 {
	let a = ( mu + mv ) / ( cell * 1.41421 );
	let b = ( mu - mv ) / ( cell * 1.41421 );
	let da = min( fract( a ), 1.0 - fract( a ) );
	let db = min( fract( b ), 1.0 - fract( b ) );
	let lineA = 1.0 - smoothstep( 0.008, 0.016, abs( da - 0.045 ) );
	let lineB = 1.0 - smoothstep( 0.008, 0.016, abs( db - 0.045 ) );
	let dashA = step( 0.5, fract( b * 7.0 ) );
	let dashB = step( 0.5, fract( a * 7.0 ) );
	return max( lineA * dashA, lineB * dashB );
}
`,
} );

// ---- the stencil on Mars' side: "MARS", sprayed white through a hand-cut stencil -----------------------------------------
// One canvas, drawn once: stencil letters with bridges, a soft overspray halo and speckle round the edges, uneven paint
// density, scratches and wear. It covers the outer side face of the two outer slabs ( 0.16 m deep, a 0.8 m band of the
// height ), 1 mm = 1.2 px, and reads upward on both sides. Sampled inside marsMaterial: no extra mesh or draw call.
export const STENCIL = { w: 192, h: 960, top: 1.45, height: 0.8 };

function rng( seed ) {

	let a = seed >>> 0;
	return () => {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

// draws the four letters in reading space ( x along the text, y up ): origin at each letter's lower left. Every letter is
// cut in pieces ( bridges ) the way a stencil plate must be, so no counter or island needs to float free.
function stencilLetters( c, H, W, T, g ) {

	c.lineCap = 'butt';
	c.lineJoin = 'bevel';
	const step = W + T * 0.9;
	const poly = ( pts ) => { c.beginPath(); pts.forEach( ( [ x, y ], i ) => ( i ? c.lineTo( x, y ) : c.moveTo( x, y ) ) ); c.closePath(); c.fill(); };

	// M: two stems each cut once, the vee in two halves that stop short of each other
	c.save();
	c.fillRect( 0, 0, T, H * 0.5 - g / 2 ); c.fillRect( 0, H * 0.5 + g / 2, T, H * 0.5 - g / 2 );
	c.fillRect( W - T, 0, T, H * 0.5 - g / 2 ); c.fillRect( W - T, H * 0.5 + g / 2, T, H * 0.5 - g / 2 );
	poly( [ [ T + g, H ], [ T + g + T * 0.95, H ], [ W / 2 - g * 0.5, H * 0.44 ], [ W / 2 - g * 0.5, H * 0.44 - T * 0.9 ] ] );
	poly( [ [ W - T - g, H ], [ W - T - g - T * 0.95, H ], [ W / 2 + g * 0.5, H * 0.44 ], [ W / 2 + g * 0.5, H * 0.44 - T * 0.9 ] ] );
	c.restore();

	// A: two legs apart at the apex, a crossbar clear of both
	c.save();
	c.translate( step, 0 );
	poly( [ [ 0, 0 ], [ T * 1.05, 0 ], [ W / 2 - g / 2, H - T * 1.7 ], [ W / 2 - g / 2, H ], [ W / 2 - g / 2 - T * 1.05, H ] ] );
	poly( [ [ W, 0 ], [ W - T * 1.05, 0 ], [ W / 2 + g / 2, H - T * 1.7 ], [ W / 2 + g / 2, H ], [ W / 2 + g / 2 + T * 1.05, H ] ] );
	c.fillRect( W * 0.3, H * 0.27, W * 0.4, T * 0.75 );
	c.restore();

	// R: stem cut mid-height, bowl standing off the stem, a leg standing off the bowl
	c.save();
	c.translate( 2 * step, 0 );
	c.fillRect( 0, 0, T, H * 0.5 - g / 2 ); c.fillRect( 0, H * 0.5 + g / 2, T, H * 0.5 - g / 2 );
	c.beginPath();
	const rb = ( H * 0.54 - 2 * T * 0.78 ) / 2 + T * 0.78 / 2; // bowl radius to the stroke centre
	c.lineWidth = T * 0.78;
	c.strokeStyle = '#fff';
	c.moveTo( T + g, H - T * 0.39 ); c.lineTo( W - rb - T * 0.39, H - T * 0.39 );
	c.arc( W - rb - T * 0.39, H - T * 0.39 - rb, rb, - Math.PI / 2, Math.PI / 2, false );
	c.lineTo( T + g, H - T * 0.39 - 2 * rb );
	c.stroke();
	poly( [ [ W * 0.38, H * 0.4 - g * 1.5 ], [ W * 0.38 + T * 1.1, H * 0.4 - g * 1.5 ], [ W, 0 ], [ W - T * 1.15, 0 ] ] );
	c.restore();

	// S: three bars and two stems, every corner open
	c.save();
	c.translate( 3 * step, 0 );
	c.fillRect( g, H - T, W - g, T );
	c.fillRect( g, H * 0.5 - T / 2, W - 2 * g, T );
	c.fillRect( 0, 0, W - g, T );
	c.fillRect( 0, H * 0.5 + T / 2 + g, T, H * 0.5 - 1.5 * T - 2 * g );
	c.fillRect( W - T, T + g, T, H * 0.5 - 1.5 * T - 2 * g );
	c.restore();

}

function drawStencil( canvas ) {

	const { w, h } = STENCIL;
	const R = rng( 1977 );
	const mk = () => { const k = document.createElement( 'canvas' ); k.width = w; k.height = h; return k; };

	// the clean cut letters, rotated to read upward along the canvas
	const plate = mk();
	{

		const c = plate.getContext( '2d' );
		const H = 140, W = 118, T = 22, gap = 7;
		const total = 4 * W + 3 * T * 0.9;
		// reading space ( x along the text, y up ) onto the canvas: text runs up the canvas, letter tops point left
		c.setTransform( 0, - 1, - 1, 0, w / 2 + H / 2, h / 2 + total / 2 );
		c.fillStyle = c.strokeStyle = '#fff';
		stencilLetters( c, H, W, T, gap );

	}

	const out = canvas.getContext( '2d' );
	out.clearRect( 0, 0, w, h );

	// overspray: a soft halo, then a fine mist of dots only where the halo reaches
	const halo = mk();
	{

		const c = halo.getContext( '2d' );
		c.filter = 'blur( 9px )';
		c.drawImage( plate, 0, 0 );
		c.filter = 'none';

	}

	const mist = mk();
	{

		const c = mist.getContext( '2d' );
		for ( let i = 0; i < 5200; i ++ ) {

			c.globalAlpha = 0.2 + R() * 0.6;
			c.fillStyle = '#fff';
			const r = 0.5 + R() * 1.3;
			c.beginPath(); c.arc( R() * w, R() * h, r, 0, Math.PI * 2 ); c.fill();

		}

		c.globalCompositeOperation = 'destination-in';
		c.filter = 'blur( 14px )';
		c.drawImage( plate, 0, 0 );
		c.filter = 'none';

	}

	out.globalAlpha = 0.26;
	out.drawImage( halo, 0, 0 );
	out.globalAlpha = 0.55;
	out.drawImage( mist, 0, 0 );

	// the paint itself, slightly soft at the edge and a little thin overall
	const core = mk();
	{

		const c = core.getContext( '2d' );
		c.filter = 'blur( 1.1px )';
		c.drawImage( plate, 0, 0 );
		c.filter = 'none';
		c.globalCompositeOperation = 'destination-out';
		// uneven density: soft blotches of thin paint
		for ( let i = 0; i < 60; i ++ ) {

			const x = R() * w, y = R() * h, r = 14 + R() * 38;
			const g = c.createRadialGradient( x, y, 0, x, y, r );
			g.addColorStop( 0, `rgba( 0, 0, 0, ${ 0.1 + R() * 0.3 } )` );
			g.addColorStop( 1, 'rgba( 0, 0, 0, 0 )' );
			c.fillStyle = g;
			c.fillRect( x - r, y - r, 2 * r, 2 * r );

		}

		// fine pinholes
		for ( let i = 0; i < 1800; i ++ ) {

			c.globalAlpha = 0.5 + R() * 0.5;
			c.beginPath(); c.arc( R() * w, R() * h, 0.4 + R() * 1.2, 0, Math.PI * 2 ); c.fill();

		}

		// wear: short scratches through the paint, mostly along the height
		c.globalAlpha = 1;
		c.lineCap = 'round';
		for ( let i = 0; i < 14; i ++ ) {

			const x = R() * w, y = R() * h, a = ( R() - 0.5 ) * 0.7 + Math.PI / 2, l = 12 + R() * 60;
			c.strokeStyle = `rgba( 0, 0, 0, ${ 0.5 + R() * 0.5 } )`;
			c.lineWidth = 0.5 + R() * 1.4;
			c.beginPath(); c.moveTo( x, y ); c.lineTo( x + Math.cos( a ) * l, y + Math.sin( a ) * l ); c.stroke();

		}

	}

	out.globalAlpha = 0.93;
	out.drawImage( core, 0, 0 );
	out.globalAlpha = 1;

}

// the stencil texture, drawn on first use and uploaded when a GPU device exists ( the cockpit calls uploadStencil )
function makeStencil() {

	const canvas = document.createElement( 'canvas' );
	canvas.width = STENCIL.w;
	canvas.height = STENCIL.h;
	drawStencil( canvas );
	const texture = new Texture( { label: 'mars stencil', width: STENCIL.w, height: STENCIL.h, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ], mips: true, sampler: 'anisoClamp' } );
	let done = false;
	const upload = () => {

		if ( done ) return;
		done = true;
		GPU.queue.copyExternalImageToTexture( { source: canvas }, { texture: texture.getGPU() }, [ STENCIL.w, STENCIL.h ] );
		generateMipmaps( texture );

	};

	return { canvas, texture, upload };

}

// Brushed aluminium slabs ( Mars ): metallic, roughness ~0.35 with vertical streak variation, horizontal panel
// joints, louvred grilles on the two outer slabs, anodised dark side and back faces. Laid out in the robot's own
// frame ( lx across, ly up from the floor ).
export function marsMaterial() {

	const stencil = makeStencil();
	const m = lit( 'mars aluminium', {
		roughness: 0.35, metalness: 1, modules: [ cabinModule, marsModule ],
		textures: { cpStencilTex: stencil.texture },
		surface: PRE + /* wgsl */`
	let q = p - MARS_O;
	let lx = dot( q, MARS_R );
	let ly = p.y - MARS_O.y;
	let vt = 1.0 - ly / MARS_H;
	let ff = smoothstep( 0.8, 0.95, dot( ln, MARS_N ) );
	let top = smoothstep( 0.8, 0.95, ln.y );
	let aluMask = max( ff, top );
	let sl = clamp( floor( ( lx + 2.0 * MARS_P ) / MARS_P ), 0.0, 3.0 );
	let su = ( lx + 2.0 * MARS_P - sl * MARS_P ) / MARS_SLAB;
	let outer = step( sl, 0.5 ) + step( 2.5, sl );

	let streak = mx_noise_float3( vec3f( lx * 1100.0, ly * 2.0, sl * 11.0 ) );
	let fine = mx_noise_float3( vec3f( lx * 1300.0, ly * 6.0, 3.0 ) );
	let blotch = mx_fractal_noise_float3( vec3f( lx * 5.0, ly * 1.2, sl * 3.0 ), 3, 2.0, 0.5 );
	let grime = mx_fractal_noise_float3( vec3f( lx * 14.0, ly * 0.8, 9.0 + sl ), 3, 2.0, 0.5 );

	let joint = marsJoint( vt, su, sl );
	// louvred grille on the outer slabs
	let inGrille = outer * step( 0.235, vt ) * ( 1.0 - step( 0.52, vt ) ) * step( 0.1, su ) * ( 1.0 - step( 0.9, su ) );
	let gy = fract( ly / 0.0125 );
	let slot = ( smoothstep( 0.28, 0.4, gy ) * ( 1.0 - smoothstep( 0.6, 0.72, gy ) ) ) * inGrille;
	let louverTilt = ( smoothstep( 0.0, 0.28, gy ) - smoothstep( 0.72, 1.0, gy ) ) * inGrille;

	var alb = vec3f( 0.88, 0.9, 0.92 ) * ( 0.95 + 0.022 * streak + 0.012 * fine ) * ( 0.92 + 0.12 * blotch ) * ( 1.0 - 0.18 * sat( grime + 0.2 ) );
	alb = mix( vec3f( 0.025, 0.026, 0.03 ), alb, aluMask );
	alb *= 1.0 - 0.9 * joint * ff;
	alb = mix( alb, vec3f( 0.004, 0.0045, 0.006 ), slot );
	var rough = clamp( 0.33 + 0.05 * streak + 0.03 * fine + 0.12 * ( 0.5 + 0.5 * blotch ), 0.2, 0.7 );
	rough = mix( 0.55, rough, aluMask );
	rough = mix( rough, 0.8, max( joint * ff, slot ) );
	var metal = mix( 0.6, 1.0, aluMask ) * ( 1.0 - 0.7 * max( joint * ff, slot ) );

	// the stencilled name: white paint on the outer side face of the two outer slabs ( the first and the last )
	let side = dot( ln, MARS_R );
	let sideOut = smoothstep( 0.8, 0.95, abs( side ) ) * step( 1.4 * MARS_P, abs( lx ) );
	let sdn = dot( q, MARS_N );
	let sUv = vec2f( 0.5 - sign( side ) * sdn / MARS_D, ( ${ f( STENCIL.top ) } - ly ) / ${ f( STENCIL.height ) } );
	let sPaint = textureSample( cpStencilTex, smpAnisoClamp, clamp( sUv, vec2f( 0.0 ), vec2f( 1.0 ) ) ).a;
	let sReg = sideOut * step( 0.0, sUv.y ) * ( 1.0 - step( 1.0, sUv.y ) );
	let paint = sPaint * sReg * ( 0.9 + 0.1 * grime );
	alb = mix( alb, vec3f( 0.86, 0.87, 0.85 ) * ( 0.94 + 0.06 * fine ), paint );
	rough = mix( rough, 0.78, paint );
	metal = mix( metal, 0.0, paint );

	// brushing: the grooves run vertically, so the normal wobbles across; joints and louvres tilt it up and down
	var nl = ln + MARS_R * ( streak * 0.012 + fine * 0.01 ) * aluMask;
	nl += vec3f( 0.0, 1.0, 0.0 ) * ( louverTilt * 0.5 - joint * ff * 0.2 );
	nl = normalize( nl );
	let nw = rot * nl;
	s.normal = nw;
	s.albedo = alb;
	s.roughness = rough;
	s.metalness = metal;
	// the cabin has no radiosity: give the metal a mirror image of the window so it reads as polished alloy
	let Rs = normalize( transpose( rot ) * reflect( -in.V, nw ) );
	s.emissive = alb * metal * cpWindowEnv( Rs, Ls ) * 0.9 * ( 1.0 - slot ) + alb * ( 0.6 + 0.04 * streak ) * ( 1.2 - 0.5 * vt ) * ( 1.0 - slot );
` + post( 0.0, 0.0, 0.0, 'metal', 0.0, 0.6 ),
		defines: { MATERIAL_SUN_MODULATION: 1 },
	} );
	m.uploadStencil = stencil.upload;
	m.stencilCanvas = stencil.canvas;
	return m;

}

const marsModule = new ShaderModule( {
	name: 'cockpitMars',
	deps: [ commonModule ],
	code: /* wgsl */`
const MARS_O: vec3f = ${ v3( MARS.base ) };
const MARS_R: vec3f = ${ v3( MARS.right ) };
const MARS_N: vec3f = ${ v3( MARS.normal ) };
const MARS_H: f32 = ${ f( MARS.h ) };
const MARS_D: f32 = ${ f( MARS.d ) };
const MARS_SLAB: f32 = ${ f( MARS.slab ) };
const MARS_P: f32 = ${ f( MARS.pitch ) };
fn marsLine( x: f32, j: f32 ) -> f32 { return 1.0 - smoothstep( 0.0007, 0.0017, abs( x - j ) * MARS_H ); }
// panel joints ( 1 in a joint ): horizontal across the front, vertical splits in the lower half of the outer slabs
fn marsJoint( vt: f32, su: f32, sl: f32 ) -> f32 {
	var m = 0.0;
	m = max( m, marsLine( vt, 0.045 ) );
	m = max( m, marsLine( vt, 0.165 ) );
	m = max( m, marsLine( vt, 0.355 ) );
	m = max( m, marsLine( vt, 0.545 ) );
	m = max( m, marsLine( vt, 0.64 ) );
	m = max( m, marsLine( vt, 0.655 ) );
	m = max( m, marsLine( vt, 0.93 ) );
	let outer = step( sl, 0.5 ) + step( 2.5, sl );
	let lowerHalf = step( 0.655, vt );
	let vs = 1.0 - smoothstep( 0.0007, 0.0017, abs( su - 0.5 ) * MARS_SLAB );
	m = max( m, vs * outer * lowerHalf );
	return m;
}
`,
} );

// Amber indicator lamps: emissive, r brightness, g phase, b = 1 blinks slowly.
export function lampMaterial() {

	return new Material( {
		name: 'cockpit lamps', modules: [ cabinModule ], varyings: VARY, vertex: VERT, vertexColors: true, lit: false, receiveShadows: false,
		surface: /* wgsl */`
	let on = in.color.r;
	let blink = in.color.b;
	let pulse = mix( 1.0, 0.25 + 0.75 * smoothstep( -0.2, 0.3, sin( frame.time * 2.2 + in.color.g ) ), blink );
	s.albedo = vec3f( 0.0 );
	s.emissive = vec3f( 1.0, 0.44, 0.055 ) * ( 0.12 + 2.6 * on * on ) * pulse;
`,
	} );

}

// An emissive screen quad: a canvas texture, unlit, plus a slight glass reflection. `seam` > 0 draws the 4 mm gap
// between Mars' two middle slabs ( the quad spans both ).
export function screenMaterial( name, texture, { seam = 0, width = 1 } = {} ) {

	return new Material( {
		name: 'cockpit screen ' + name, modules: [ cabinModule ], varyings: VARY, vertex: VERT, lit: false, receiveShadows: false,
		textures: { cpScreenTex: texture },
		uniforms: { gain: [ 'f32', 1.35 ] },
		surface: /* wgsl */`
	let t = textureSample( cpScreenTex, smpAnisoClamp, in.uv );
	var e = t.rgb * t.a * mat.gain;
	let ndv = sat( dot( in.N, in.V ) );
	let fres = pow( 1.0 - ndv, 4.0 );
	// glass: a soft diagonal sheen and a fresnel rim, plus a little of the cabin's dark reflected on top
	let sweep = smoothstep( 0.0, 0.35, in.uv.x * 0.8 - in.uv.y * 0.55 + 0.25 ) * ( 1.0 - smoothstep( 0.35, 0.8, in.uv.x * 0.8 - in.uv.y * 0.55 + 0.25 ) );
	e = e * ( 1.0 - 0.04 ) + vec3f( 0.55, 0.62, 0.75 ) * ( 0.006 + 0.012 * sweep + 0.12 * fres );
	${ seam > 0 ? `let sd = abs( in.uv.x - 0.5 ) * ${ f( width ) }; e = mix( e, vec3f( 0.0 ), 1.0 - smoothstep( ${ f( seam / 2 ) }, ${ f( seam / 2 + 0.0008 ) }, sd ) );` : '' }
	s.albedo = vec3f( 0.0 );
	s.emissive = e;
`,
	} );

}

// The lettering on Mars' second slab: amber paint, alpha cut from a baked canvas ( not emissive ).
export function letterMaterial( texture ) {

	return new Material( {
		name: 'mars lettering', modules: [ cabinModule, marsModule ], varyings: VARY, vertex: VERT, vertexColors: true, receiveShadows: false,
		defines: { MATERIAL_SUN_MODULATION: 1 },
		textures: { cpLetterTex: texture }, roughness: 0.55, metalness: 0, alphaTest: 0.5, depthBias: 2, depthBiasSlopeScale: 1,
		surface: PRE + /* wgsl */`
	let t = textureSample( cpLetterTex, smpAnisoClamp, in.uv );
	let fine = mx_noise_float3( p * 400.0 );
	let wear = mx_fractal_noise_float3( p * 30.0, 3, 2.0, 0.5 );
	let alb = vec3f( 0.55, 0.22, 0.012 ) * ( 0.8 + 0.25 * fine ) * ( 1.0 - 0.3 * sat( wear * 1.5 ) );
	s.albedo = alb;
	s.alpha = t.a;
	s.roughness = 0.55;
	s.metalness = 0.0;
	s.normal = rot * ln;
	s.emissive = vec3f( 0.0 );
` + post( 0.0, 0.5, 6.0 ),
	} );

}

// The pane: one additive ghost over the opening ( the sky stays crisp, only a faint cool veil and a fresnel
// reflection of the dash glow, brighter toward the bottom of the glass ).
export function glassMaterial() {

	return new Material( {
		name: 'cockpit glass', modules: [ cabinModule ], varyings: VARY, vertex: VERT, receiveShadows: false,
		lit: false, transparent: true, blending: 'additive', side: 'double', depthWrite: false, velocityWeight: 0,
		surface: /* wgsl */`
	let p = in.vs.vL;
	let ndv = sat( dot( in.N, in.V ) );
	let fres = pow( 1.0 - ndv, 3.0 );
	let low = 1.0 - smoothstep( -30.0, 20.0, degrees( asin( clamp( p.y / ${ f( WIND_R ) }, -1.0, 1.0 ) ) ) );
	let dust = mx_fractal_noise_float3( p * 5.0, 3, 2.0, 0.5 );
	s.albedo = vec3f( 0.0 );
	let Ls = normalize( transpose( cpRot( draw.model ) ) * frame.sunDir );
	let warm = exp( ( dot( normalize( p ), Ls ) - 1.0 ) / 0.45 );
	s.emissive = vec3f( 0.4, 0.5, 0.65 ) * ( 0.0016 + 0.01 * low * ( 0.6 + 0.4 * dust ) + 0.06 * fres ) + frame.sunColor * ( 0.012 * warm + 0.004 );
`,
	} );

}

void rgb;
