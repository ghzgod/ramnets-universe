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

// ---- Mars' markings: one small atlas canvas, drawn once ------------------------------------------------------------------
// The chest panel carries his name, "MARS", in grey stencil paint 5 cm tall ( 3000 px per metre, crisp edges, a little wear ).
// The back carries an engraved unit plate, "SR-2". Both live in one texture sampled inside marsMaterial: no extra mesh or draw call.
export const DECAL = { w: 640, h: 352, ppm: 3000, chest: [ 0, 0, 600, 210 ], plate: [ 0, 240, 252, 108 ] };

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

// the four letters, origin at each letter's lower left, y up. Each is cut in pieces ( bridges ) the way a stencil plate
// must be, so no counter or island floats free. Squared forms with one diagonal each, so they read as a product mark.
function stencilLetters( c, H, W, T, g ) {

	const step = W + T * 0.9;
	const poly = ( pts ) => { c.beginPath(); pts.forEach( ( [ x, y ], i ) => ( i ? c.lineTo( x, y ) : c.moveTo( x, y ) ) ); c.closePath(); c.fill(); };
	const mid = H * 0.5;

	// M: two stems, each cut once, a vee in two halves that stop short of each other
	c.fillRect( 0, 0, T, mid - g / 2 ); c.fillRect( 0, mid + g / 2, T, mid - g / 2 );
	c.fillRect( W - T, 0, T, mid - g / 2 ); c.fillRect( W - T, mid + g / 2, T, mid - g / 2 );
	poly( [ [ T + g, H ], [ T + g + T * 0.95, H ], [ W / 2 - g * 0.5, H * 0.44 ], [ W / 2 - g * 0.5, H * 0.44 - T * 0.9 ] ] );
	poly( [ [ W - T - g, H ], [ W - T - g - T * 0.95, H ], [ W / 2 + g * 0.5, H * 0.44 ], [ W / 2 + g * 0.5, H * 0.44 - T * 0.9 ] ] );

	// A: two legs apart at the apex, a crossbar clear of both
	c.save();
	c.translate( step, 0 );
	poly( [ [ 0, 0 ], [ T * 1.05, 0 ], [ W / 2 - g / 2, H - T * 1.7 ], [ W / 2 - g / 2, H ], [ W / 2 - g / 2 - T * 1.05, H ] ] );
	poly( [ [ W, 0 ], [ W - T * 1.05, 0 ], [ W / 2 + g / 2, H - T * 1.7 ], [ W / 2 + g / 2, H ], [ W / 2 + g / 2 + T * 1.05, H ] ] );
	c.fillRect( W * 0.3, H * 0.27, W * 0.4, T * 0.75 );
	c.restore();

	// R: stem cut mid-height, a squared bowl standing off the stem, a leg standing off the bowl
	c.save();
	c.translate( 2 * step, 0 );
	c.fillRect( 0, 0, T, mid - g / 2 ); c.fillRect( 0, mid + g / 2, T, mid - g / 2 );
	const bt = T * 0.8;
	c.fillRect( T + g, H - bt, W - T - g - bt * 0.6, bt );
	c.fillRect( T + g, mid - bt / 2 + H * 0.06, W - T - g - bt * 0.6, bt );
	poly( [ [ W - bt * 1.1, H - bt ], [ W, H - bt * 1.6 ], [ W, mid + H * 0.06 + bt * 0.2 ], [ W - bt * 1.1, mid + H * 0.06 + bt / 2 ] ] );
	poly( [ [ W * 0.38, mid - g * 1.5 ], [ W * 0.38 + T * 1.1, mid - g * 1.5 ], [ W, 0 ], [ W - T * 1.15, 0 ] ] );
	c.restore();

	// S: three bars and two stems, every corner open
	c.save();
	c.translate( 3 * step, 0 );
	c.fillRect( g, H - T, W - g, T );
	c.fillRect( g, mid - T / 2, W - 2 * g, T );
	c.fillRect( 0, 0, W - g, T );
	c.fillRect( 0, mid + T / 2 + g, T, mid - 1.5 * T - 2 * g );
	c.fillRect( W - T, T + g, T, mid - 1.5 * T - 2 * g );
	c.restore();

}

// "SR-2" in squared strokes, y down, h tall: engraved lettering for the unit plate
function plateGlyphs( c, x0, y0, h, w, gap ) {

	const paths = [
		[ [ w, 0 ], [ 0, 0 ], [ 0, h / 2 ], [ w, h / 2 ], [ w, h ], [ 0, h ] ], // S
		[ [ 0, h ], [ 0, 0 ], [ w, 0 ], [ w, h / 2 ], [ 0, h / 2 ], [ w, h ] ], // R
		[ [ w * 0.15, h / 2 ], [ w * 0.85, h / 2 ] ], // hyphen
		[ [ 0, 0 ], [ w, 0 ], [ w, h / 2 ], [ 0, h / 2 ], [ 0, h ], [ w, h ] ], // 2
	];
	paths.forEach( ( pts, i ) => {

		c.beginPath();
		pts.forEach( ( [ x, y ], k ) => ( k ? c.lineTo( x0 + i * ( w + gap ) + x, y0 + y ) : c.moveTo( x0 + i * ( w + gap ) + x, y0 + y ) ) );
		c.stroke();

	} );

}

function drawDecals( canvas ) {

	const { w, h, chest, plate } = DECAL;
	const R = rng( 2203 );
	const c = canvas.getContext( '2d' );
	c.clearRect( 0, 0, w, h );

	// chest: the name, 150 px ( 5 cm ) tall, crisp edge ( a quarter pixel of softening only ), centred in its panel
	const cv = document.createElement( 'canvas' );
	cv.width = chest[ 2 ]; cv.height = chest[ 3 ];
	{

		const k = cv.getContext( '2d' );
		const H = 150, W = 104, T = 19, gap = 6;
		const total = 4 * W + 3 * T * 0.9;
		k.fillStyle = k.strokeStyle = '#fff';
		k.setTransform( 1, 0, 0, - 1, ( chest[ 2 ] - total ) / 2, ( chest[ 3 ] + H ) / 2 );
		stencilLetters( k, H, W, T, gap );
		k.setTransform( 1, 0, 0, 1, 0, 0 );
		// very light wear: a few pinholes and hairline scratches where a hand or a sleeve would touch
		k.globalCompositeOperation = 'destination-out';
		for ( let i = 0; i < 46; i ++ ) {

			k.globalAlpha = 0.5 + R() * 0.5;
			k.beginPath(); k.arc( R() * chest[ 2 ], 30 + R() * 150, 0.5 + R() * 1.0, 0, Math.PI * 2 ); k.fill();

		}

		k.globalAlpha = 0.7;
		k.lineWidth = 0.9;
		k.strokeStyle = '#000';
		for ( let i = 0; i < 5; i ++ ) {

			const x = 60 + R() * 480, y = 40 + R() * 130, a = ( R() - 0.5 ) * 1.2, l = 18 + R() * 40;
			k.beginPath(); k.moveTo( x, y ); k.lineTo( x + Math.cos( a ) * l, y + Math.sin( a ) * l ); k.stroke();

		}

	}

	c.filter = 'blur( 0.35px )';
	c.drawImage( cv, chest[ 0 ], chest[ 1 ] );
	c.filter = 'none';

	// plate: a groove round the edge and the engraved name, alpha = depth of cut
	c.strokeStyle = '#fff';
	c.lineJoin = 'miter';
	c.lineCap = 'butt';
	c.lineWidth = 3;
	const [ px, py, pw, ph ] = plate;
	c.beginPath();
	c.roundRect( px + 9, py + 9, pw - 18, ph - 18, 8 );
	c.stroke();
	c.lineWidth = 6;
	plateGlyphs( c, px + 41, py + 27, 54, 32, 14 );

}

// the atlas texture, drawn on first use and uploaded when a GPU device exists ( the cockpit calls uploadDecals )
function makeDecals() {

	const canvas = document.createElement( 'canvas' );
	canvas.width = DECAL.w;
	canvas.height = DECAL.h;
	drawDecals( canvas );
	const texture = new Texture( { label: 'mars decals', width: DECAL.w, height: DECAL.h, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ], mips: true, sampler: 'anisoClamp' } );
	let done = false;
	const upload = () => {

		if ( done ) return;
		done = true;
		GPU.queue.copyExternalImageToTexture( { source: canvas }, { texture: texture.getGPU() }, [ DECAL.w, DECAL.h ] );
		generateMipmaps( texture );

	};

	return { canvas, texture, upload };

}

// Mars: an off-white matte ceramic shell ( albedo 0.78, roughness 0.45 ) with fine panel seams cut into the shading, a mid-grey
// rubber bumper at hip height, a graphite skirt, dark neck and joints, and a head with a recessed visor opening. Laid out in his
// own frame ( lx across, ly up from the floor, lz the way he faces ). Vertex colour r: 0 body shell, 1 head, 2 arm, 3 dark graphite.
export function marsMaterial() {

	const decals = makeDecals();
	const m = lit( 'mars ceramic', {
		roughness: 0.45, metalness: 0, modules: [ cabinModule, marsModule ],
		textures: { cpDecalTex: decals.texture },
		surface: PRE + /* wgsl */`
	let q = p - MARS_O;
	let lx = dot( q, MARS_R );
	let ly = q.y;
	let lz = dot( q, MARS_N );
	let variant = in.color.r;
	let isHead = step( 0.5, variant ) * step( variant, 1.5 );
	let isArm = step( 1.5, variant ) * step( variant, 2.5 );
	let isDark = step( 2.5, variant );
	let isBody = 1.0 - step( 0.5, variant );
	let facing = dot( ln, MARS_N );
	let rightN = dot( ln, MARS_R );
	let fine = mx_noise_float3( p * 900.0 );
	let mottle = mx_fractal_noise_float3( p * 9.0, 3, 2.0, 0.5 );

	// the shell: matte ceramic
	var alb = vec3f( 0.78, 0.78, 0.775 ) * ( 0.985 + 0.012 * fine + 0.02 * mottle );
	var rough = 0.45 + 0.03 * fine + 0.03 * mottle;

	// panel seams: hairline grooves, darker and tilting the normal either side of the cut
	var seam = 0.0;
	var tiltY = 0.0;
	var tiltX = 0.0;
	var ys = array<f32, 5>( 0.18, 0.46, 0.66, 0.86, 1.07 );
	for ( var i = 0; i < 5; i = i + 1 ) {
		let d = ly - ys[ i ];
		let g = marsGroove( d, 0.0018 ) * isBody * step( 0.178, ys[ i ] );
		seam = max( seam, g );
		tiltY += sign( d ) * g * 0.45;
	}
	let sideSeam = marsGroove( abs( lx ) - 0.13, 0.0018 ) * isBody * step( 0.19, ly ) * step( ly, 0.715 ) * smoothstep( 0.5, 0.8, abs( facing ) );
	seam = max( seam, sideSeam );
	tiltX += sign( abs( lx ) - 0.13 ) * sign( lx ) * sideSeam * 0.4;
	let chestD = marsRR( lx, ly - 0.95, 0.115, 0.093, 0.02 );
	let chestSeam = marsGroove( chestD, 0.0018 ) * isBody * smoothstep( 0.7, 0.9, facing );
	seam = max( seam, chestSeam );
	let hs = marsGroove( abs( lx ) - 0.168, 0.0018 ) * isHead * step( ly, 1.38 ) * smoothstep( 0.4, 0.7, abs( rightN ) + abs( facing ) );
	seam = max( seam, hs );
	alb *= 1.0 - 0.42 * seam;

	// the skirt below 0.18 m: dark graphite, a little glossier
	let skirt = isBody * ( 1.0 - smoothstep( 0.1778, 0.1822, ly ) );
	alb = mix( alb, vec3f( 0.032, 0.033, 0.036 ) * ( 0.9 + 0.2 * fine ), skirt );
	rough = mix( rough, 0.55, skirt );
	// the bumper: a mid-grey rubber band 6 cm tall at 0.75 m
	let bumper = isBody * smoothstep( 0.7185, 0.7215, ly ) * ( 1.0 - smoothstep( 0.7785, 0.7815, ly ) );
	alb = mix( alb, vec3f( 0.3, 0.302, 0.306 ) * ( 0.9 + 0.2 * fine ), bumper );
	rough = mix( rough, 0.88, bumper );
	// neck, plinth and joint caps
	alb = mix( alb, vec3f( 0.024, 0.025, 0.028 ) * ( 0.9 + 0.2 * fine ), isDark );
	rough = mix( rough, 0.6, isDark );

	// the head: a dark lip round the visor opening, tilting the normal toward the glass like a recessed bezel
	let vd = marsRR( lx, ly - VISOR_Y, VISOR_W / 2, VISOR_H / 2, 0.012 );
	let onFace = isHead * smoothstep( 0.9, 0.97, facing );
	let lip = onFace * ( 1.0 - smoothstep( 0.0058, 0.0068, vd ) );
	alb = mix( alb, vec3f( 0.018, 0.019, 0.022 ), lip );
	rough = mix( rough, 0.3, lip );
	let toGlass = normalize( vec2f( - lx, - ( ly - VISOR_Y ) ) + vec2f( 1e-5 ) );
	tiltX += toGlass.x * lip * 0.5;
	tiltY += toGlass.y * lip * 0.5;
	// a faint hazing of the face plate next to the lip, where a hand would rest
	alb *= 1.0 - 0.1 * onFace * ( 1.0 - smoothstep( 0.0068, 0.05, vd ) ) * ( 1.0 - lip );

	// the chest: his name in mid-grey paint, 5 cm letters, on the front panel
	let cu = ( lx + 0.10 ) / 0.20;
	let cvv = ( 0.995 - ly ) / 0.07;
	let inChest = step( 0.0, cu ) * ( 1.0 - step( 1.0, cu ) ) * step( 0.0, cvv ) * ( 1.0 - step( 1.0, cvv ) ) * smoothstep( 0.8, 0.95, facing ) * isBody;
	let cuv = vec2f( clamp( cu, 0.0, 1.0 ) * ${ f( DECAL.chest[ 2 ] / DECAL.w ) }, clamp( cvv, 0.0, 1.0 ) * ${ f( DECAL.chest[ 3 ] / DECAL.h ) } );
	let paint = textureSample( cpDecalTex, smpAnisoClamp, cuv ).a * inChest;
	alb = mix( alb, vec3f( 0.27, 0.275, 0.285 ) * ( 0.95 + 0.06 * fine ), paint );
	rough = mix( rough, 0.62, paint );

	// the back: a brushed unit plate, "SR-2" engraved in it
	let pu = ( 0.042 - lx ) / 0.084;
	let pv = ( 0.998 - ly ) / 0.036;
	let inPlate = step( 0.0, pu ) * ( 1.0 - step( 1.0, pu ) ) * step( 0.0, pv ) * ( 1.0 - step( 1.0, pv ) ) * smoothstep( 0.8, 0.95, - facing ) * isBody;
	let pbase = vec2f( ${ f( DECAL.plate[ 0 ] / DECAL.w ) }, ${ f( DECAL.plate[ 1 ] / DECAL.h ) } );
	let pspan = vec2f( ${ f( DECAL.plate[ 2 ] / DECAL.w ) }, ${ f( DECAL.plate[ 3 ] / DECAL.h ) } );
	let puv = pbase + vec2f( clamp( pu, 0.0, 1.0 ), clamp( pv, 0.0, 1.0 ) ) * pspan;
	let e0 = textureSample( cpDecalTex, smpAnisoClamp, puv ).a;
	let ex = textureSample( cpDecalTex, smpAnisoClamp, puv + vec2f( 1.5 / ${ f( DECAL.w ) }, 0.0 ) ).a;
	let ey = textureSample( cpDecalTex, smpAnisoClamp, puv + vec2f( 0.0, 1.5 / ${ f( DECAL.h ) } ) ).a;
	let brush = 0.96 + 0.05 * mx_noise_float3( vec3f( lx * 1600.0, ly * 40.0, 2.0 ) );
	alb = mix( alb, vec3f( 0.46, 0.465, 0.47 ) * brush, inPlate );
	rough = mix( rough, 0.38, inPlate );
	alb *= 1.0 - 0.7 * e0 * inPlate;
	tiltX += ( e0 - ex ) * 0.9 * inPlate * - 1.0;
	tiltY += ( e0 - ey ) * 0.9 * inPlate;

	// shading cues: contact darkening where the skirt meets the floor, and the ceramic seen edge-on
	alb *= mix( 0.72, 1.0, smoothstep( 0.0, 0.07, ly ) );

	// an arm is darker where it faces the body it lies against
	let radial = normalize( vec2f( lx, lz ) + vec2f( 1e-5 ) );
	let inward = - dot( vec2f( rightN, facing ), radial );
	alb *= 1.0 - 0.5 * isArm * smoothstep( 0.05, 0.65, inward );

	var nl = ln + MARS_R * tiltX + vec3f( 0.0, 1.0, 0.0 ) * tiltY;
	nl = normalize( nl );
	let nw = rot * nl;
	s.normal = nw;
	s.albedo = alb;
	s.roughness = clamp( rough, 0.2, 1.0 );
	s.metalness = 0.0;
	s.emissive = vec3f( 0.0 );
` + post( 0.9, 0.22, 0.46, '0.0', 0.06, 0.22 ) + /* wgsl */`
	// form: lighter on top and toward the aisle, darker underneath and behind ( the cabin has no radiosity to give it )
	let keyDir = normalize( MARS_N * 0.55 + MARS_R * 0.3 + vec3f( 0.0, 0.8, 0.0 ) );
	s.emissive *= mix( 0.6, 1.08, pow( dot( ln, keyDir ) * 0.5 + 0.5, 1.5 ) );
`,
		defines: { MATERIAL_SUN_MODULATION: 1 },
	} );
	m.uploadDecals = decals.upload;
	m.decalCanvas = decals.canvas;
	return m;

}

const marsModule = new ShaderModule( {
	name: 'cockpitMars',
	deps: [ commonModule ],
	code: /* wgsl */`
const MARS_O: vec3f = ${ v3( MARS.base ) };
const MARS_R: vec3f = ${ v3( MARS.right ) };
const MARS_N: vec3f = ${ v3( MARS.normal ) };
const VISOR_Y: f32 = ${ f( MARS.visorY ) };
const VISOR_W: f32 = ${ f( MARS.visorW ) };
const VISOR_H: f32 = ${ f( MARS.visorH ) };
// signed distance of ( x, y ) from a rounded rectangle of half size ( hw, hh ), corner radius r
fn marsRR( x: f32, y: f32, hw: f32, hh: f32, r: f32 ) -> f32 {
	let d = abs( vec2f( x, y ) ) - vec2f( hw - r, hh - r );
	return length( max( d, vec2f( 0.0 ) ) ) + min( max( d.x, d.y ), 0.0 ) - r;
}
// 1 on the line d = 0, falling to 0 a width w away
fn marsGroove( d: f32, w: f32 ) -> f32 { return 1.0 - smoothstep( w * 0.3, w, abs( d ) ); }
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

// An emissive screen quad: a canvas texture, unlit, plus a slight glass reflection ( Mars' visor uses the same glass ).
export function screenMaterial( name, texture ) {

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
	s.albedo = vec3f( 0.0 );
	s.emissive = e;
`,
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
