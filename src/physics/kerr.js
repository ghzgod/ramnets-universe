import { ShaderModule } from '../engine/gpu/Shader.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { setSpinCPU } from './kerrCPU.js';

// Kerr black hole in Kerr-Schild Cartesian coordinates, G = c = M = 1.
//
//   kerrParams.set( 'timeM', t );   setSpin( 0.94 );
//   new ComputeKernel( { modules: [ kerrModule ], code: ... kerrStepRK4( P, p, 1.0, h ) ... } )
//
// Why Kerr-Schild: the metric g = eta + f l l is regular across the horizon, so rays and ships fall
// straight in without a coordinate singularity, and every quantity is a closed-form function of the
// Cartesian position (no angles, no poles). The geodesic flow is Hamiltonian,
//   H = 1/2 ( -pt^2 + |p|^2 ) - 1/2 f L^2,  L = l^mu p_mu = -pt + p . l,
// and the force term needs the spatial gradient of f and l, which forward-mode dual numbers give
// exactly in the same pass that evaluates them.
//
// Frames: world space is y-up with the hole at the origin and the spin axis along +Y. Kerr-Schild
// Cartesian (X, Y, Z) has the axis along +Z: X = x, Y = -z, Z = y (right-handed, since
// x cross ( -z ) = y). Hole and disk rotate counterclockwise about +Z_KS (world +Y seen from above).
// Photons are traced backwards: the momentum sign is flipped, so pt = +1 and the ray moves along
// the view direction. Positions and momenta are KS; only kerrInitPhoton takes a world direction.
//
// Which Kerr-Schild chart: the OUTGOING one. Backward-traced rays that fall into the hole are the
// time reverse of photons that left the white-hole (past) horizon. In the ingoing chart
// (l_mu = ( 1, +r_hat... ), regular on the future horizon) such a ray has covariant momentum
// p_r ~ 2 ( r+^2 + a^2 ) / Delta, which diverges at the horizon: RK4 loses it well before
// r = 1.01 rH (relative |H| error 1e-2 at r = 1.6 for a = 0.94) and the step size needed grows
// worse with spin. In the outgoing chart those rays cross smoothly. The outgoing null vector is the
// ingoing one with the spatial part negated and a -> -a (time reversal t -> -t followed by the
// reflection Y -> -Y, which restores counterclockwise rotation):
//   l_i = -( rX - aY, rY + aX )/( r^2 + a^2 ), -Z/r        ( ingoing: ( rX + aY, rY - aX )/( r^2 + a^2 ), Z/r )
// Everything else (g = eta + f l l, H, the circular orbit u^t, Omega, p_t, p_phi) is unchanged, so
// the disk and redshift formulas hold as written. The ship (kerrCPU.js) falls through the FUTURE
// horizon and uses the ingoing chart; the two Cartesian frames differ by an r-dependent rotation
// about Z that vanishes at infinity and for a = 0.
//
// The CPU mirror (f64, same functions in camelCase) is src/physics/kerrCPU.js.

// Spin and everything derived from it. setSpin() keeps this block and the CPU mirror in step.
export const kerrParams = new UniformBlock( 'KerrParams', {
	spin: [ 'f32', 0.9 ],
	rHorizon: [ 'f32', 1.436 ],
	rIsco: [ 'f32', 2.32 ],
	rDiskOut: [ 'f32', 22 ],
	fluxNorm: [ 'f32', 1 ], // 1 / max flux over the disk, so the peak is 1
	diskTempMax: [ 'f32', 9000 ], // Kelvin at the flux peak
	timeM: [ 'f32', 0 ], // simulation time in M
	x1: [ 'f32', 0 ], // Page-Thorne roots of x^3 - 3x + 2a = 0
	x2: [ 'f32', 0 ],
	x3: [ 'f32', 0 ],
	pad0: [ 'f32', 0 ],
	pad1: [ 'f32', 0 ],
} );

const DERIVED = [ 'spin', 'rHorizon', 'rIsco', 'rDiskOut', 'fluxNorm', 'x1', 'x2', 'x3' ];

// spin a in [ 0, 0.998 ]; rDiskOut is the outer disk radius in M. Returns the CPU parameter set.
export function setSpin( a, rDiskOut = 22 ) {

	const par = setSpinCPU( a, rDiskOut );
	for ( const k of DERIVED ) kerrParams.set( k, par[ k ] );
	return par;

}

setSpin( 0.9 );

export const kerrModule = new ShaderModule( {
	name: 'kerr',
	uniforms: kerrParams,
	code: /* wgsl */`
// ---- frames: world (y-up) <-> Kerr-Schild Cartesian, a pure axis permutation (points and vectors)
fn kerrToKS( p: vec3f ) -> vec3f { return vec3f( p.x, - p.z, p.y ); }
fn kerrFromKS( P: vec3f ) -> vec3f { return vec3f( P.x, P.z, - P.y ); }

// ---- dual numbers: value + gradient over ( X, Y, Z )
struct KerrDual { v: f32, d: vec3f };
struct KerrGeom { r: KerrDual, f: KerrDual, lx: KerrDual, ly: KerrDual, lz: KerrDual };
struct KerrDeriv { dP: vec3f, dp: vec3f };
struct KerrState { P: vec3f, p: vec3f };

fn kerrDConst( c: f32 ) -> KerrDual { return KerrDual( c, vec3f( 0.0 ) ); }
fn kerrDAdd( a: KerrDual, b: KerrDual ) -> KerrDual { return KerrDual( a.v + b.v, a.d + b.d ); }
fn kerrDSub( a: KerrDual, b: KerrDual ) -> KerrDual { return KerrDual( a.v - b.v, a.d - b.d ); }
fn kerrDMul( a: KerrDual, b: KerrDual ) -> KerrDual { return KerrDual( a.v * b.v, a.d * b.v + b.d * a.v ); }
fn kerrDScale( a: KerrDual, k: f32 ) -> KerrDual { return KerrDual( a.v * k, a.d * k ); }
fn kerrDDiv( a: KerrDual, b: KerrDual ) -> KerrDual {
	let inv = 1.0 / b.v;
	let q = a.v * inv;
	return KerrDual( q, ( a.d - b.d * q ) * inv );
}
// the floor keeps the gradient finite at the ring singularity, where nothing is rendered anyway
fn kerrDSqrt( a: KerrDual ) -> KerrDual {
	let s = sqrt( max( a.v, 1e-20 ) );
	return KerrDual( s, a.d * ( 0.5 / s ) );
}

// ---- metric functions

// Boyer-Lindquist r from KS Cartesian: w = |P|^2 - a^2, r^2 = 1/2 ( w + sqrt( w^2 + 4 a^2 Z^2 ) )
fn kerrR( P: vec3f ) -> f32 {
	let a = kerrParams.spin;
	let w = dot( P, P ) - a * a;
	return sqrt( max( 0.5 * ( w + sqrt( w * w + 4.0 * a * a * P.z * P.z ) ), 1e-20 ) );
}

// r, f and the spatial null vector l_i, each with its gradient. Covariant l_mu = ( 1, lx, ly, lz ),
// l^mu = ( -1, lx, ly, lz ); g = eta + f l l, g^-1 = eta - f l^mu l^nu, signature ( -, +, +, + ).
// l_i is the outgoing-chart vector (see the header): -( rX - aY, rY + aX )/( r^2 + a^2 ), -Z/r.
fn kerrGeom( P: vec3f ) -> KerrGeom {
	let a = kerrParams.spin;
	let X = KerrDual( P.x, vec3f( 1.0, 0.0, 0.0 ) );
	let Y = KerrDual( P.y, vec3f( 0.0, 1.0, 0.0 ) );
	let Z = KerrDual( P.z, vec3f( 0.0, 0.0, 1.0 ) );
	let ZZ = kerrDMul( Z, Z );
	let w = kerrDSub( kerrDAdd( kerrDAdd( kerrDMul( X, X ), kerrDMul( Y, Y ) ), ZZ ), kerrDConst( a * a ) );
	let r2 = kerrDScale( kerrDAdd( w, kerrDSqrt( kerrDAdd( kerrDMul( w, w ), kerrDScale( ZZ, 4.0 * a * a ) ) ) ), 0.5 );
	let r = kerrDSqrt( r2 );
	// f = 2 r^3 / ( r^4 + a^2 Z^2 )
	let f = kerrDDiv( kerrDScale( kerrDMul( r2, r ), 2.0 ), kerrDAdd( kerrDMul( r2, r2 ), kerrDScale( ZZ, a * a ) ) );
	let inv = kerrDDiv( kerrDConst( 1.0 ), kerrDAdd( r2, kerrDConst( a * a ) ) );
	var g: KerrGeom;
	g.r = r;
	g.f = f;
	g.lx = kerrDScale( kerrDMul( kerrDSub( kerrDMul( r, X ), kerrDScale( Y, a ) ), inv ), - 1.0 );
	g.ly = kerrDScale( kerrDMul( kerrDAdd( kerrDMul( r, Y ), kerrDScale( X, a ) ), inv ), - 1.0 );
	g.lz = kerrDScale( kerrDDiv( Z, r ), - 1.0 );
	return g;
}

fn kerrMetricF( P: vec3f ) -> f32 {
	let a = kerrParams.spin;
	let r = kerrR( P );
	let r2 = r * r;
	return 2.0 * r2 * r / ( r2 * r2 + a * a * P.z * P.z );
}

// spatial part of the covariant null vector l_mu (outgoing chart)
fn kerrNullVector( P: vec3f ) -> vec3f {
	let a = kerrParams.spin;
	let r = kerrR( P );
	let inv = 1.0 / ( r * r + a * a );
	return - vec3f( ( r * P.x - a * P.y ) * inv, ( r * P.y + a * P.x ) * inv, P.z / r );
}

// ---- Hamiltonian geodesic flow

// H = 1/2 g^mu_nu p_mu p_nu = 1/2 ( -pt^2 + |p|^2 ) - 1/2 f L^2, L = l^mu p_mu = -pt + p . l
fn kerrHamiltonian( P: vec3f, p: vec3f, pt: f32 ) -> f32 {
	let f = kerrMetricF( P );
	let L = - pt + dot( p, kerrNullVector( P ) );
	return 0.5 * ( - pt * pt + dot( p, p ) ) - 0.5 * f * L * L;
}

// dX^i/dl = dH/dp_i = p_i - f L l_i
// dp_i/dl = -dH/dX^i = 1/2 d_i( f L^2 ) = 1/2 ( L^2 d_i f + 2 f L d_i L )
// pt is conserved (stationary metric) and not integrated. Photons use pt = +1 (flipped sign),
// massive bodies pt < 0.
fn kerrRHS( P: vec3f, p: vec3f, pt: f32 ) -> KerrDeriv {
	let g = kerrGeom( P );
	let l = vec3f( g.lx.v, g.ly.v, g.lz.v );
	// L = -pt + p . l as a dual: the gradient part is d_i L = p . d_i l
	let L = KerrDual( - pt + dot( p, l ), p.x * g.lx.d + p.y * g.ly.d + p.z * g.lz.d );
	var o: KerrDeriv;
	o.dP = p - g.f.v * L.v * l;
	o.dp = 0.5 * ( L.v * L.v * g.f.d + 2.0 * g.f.v * L.v * L.d );
	return o;
}

fn kerrStepRK4( P: vec3f, p: vec3f, pt: f32, h: f32 ) -> KerrState {
	let k1 = kerrRHS( P, p, pt );
	let k2 = kerrRHS( P + 0.5 * h * k1.dP, p + 0.5 * h * k1.dp, pt );
	let k3 = kerrRHS( P + 0.5 * h * k2.dP, p + 0.5 * h * k2.dp, pt );
	let k4 = kerrRHS( P + h * k3.dP, p + h * k3.dp, pt );
	return KerrState(
		P + ( h / 6.0 ) * ( k1.dP + 2.0 * k2.dP + 2.0 * k3.dP + k4.dP ),
		p + ( h / 6.0 ) * ( k1.dp + 2.0 * k2.dp + 2.0 * k3.dp + k4.dp )
	);
}

// Affine step: fine near the hole, coarse far away (curvature scales with 1/r). scale is a quality knob.
// The upper clamp bound is floored so lo <= hi holds for any r. The 1 / ( 1 + f ) factor is the
// coordinate speed: a null ray covers about ( 1 + f ) coordinate lengths per unit affine parameter in
// the strong field, so without it a plunging ray moves 2 to 3 times further per step than the
// ( r - rH ) and r terms intend, and relative |H| reaches 4e-3 at a = 0.94 (4e-2 at a = 0.998).
fn kerrStepSize( P: vec3f, scale: f32 ) -> f32 {
	let r = kerrR( P );
	let h = min( max( 0.12 * ( r - kerrParams.rHorizon ) + 0.04 * r, 0.015 ), max( 0.25 * r, 0.015 ) );
	return scale * h / ( 1.0 + kerrMetricF( P ) );
}

// Camera ray, traced backwards: pt = +1 and p = s n so the ray leaves along the view direction.
// L = l^mu p_mu = -1 + s ( l . n ), and H = 0 reads
//   1/2 ( -1 + s^2 |n|^2 ) - 1/2 f ( s ( l . n ) - 1 )^2 = 0
//   s^2 ( |n|^2 - f ( l . n )^2 ) + 2 f ( l . n ) s - ( 1 + f ) = 0
// so A = |n|^2 - f ( l . n )^2, B = 2 f ( l . n ), C = -1 - f. With f >= 0 we have C < 0, so for A > 0
// exactly one root is positive: s = ( -B + sqrt( B^2 - 4 A C ) ) / ( 2 A ).
// Inside the horizon A can go negative or the discriminant below zero. There we take s from
// A s^2 = -C with A clamped to 1e-4: a finite, direction-preserving visual fallback, not physics.
// P is Kerr-Schild; nWorld is a world-space direction.
fn kerrInitPhoton( P: vec3f, nWorld: vec3f ) -> KerrState {
	let n = normalize( kerrToKS( nWorld ) );
	let f = kerrMetricF( P );
	let ln = dot( kerrNullVector( P ), n );
	let A = 1.0 - f * ln * ln;
	let B = 2.0 * f * ln;
	let C = - 1.0 - f;
	let disc = B * B - 4.0 * A * C;
	var s: f32;
	if ( disc < 0.0 || A < 1e-4 ) {
		s = sqrt( ( 1.0 + f ) / max( A, 1e-4 ) );
	} else {
		s = ( - B + sqrt( disc ) ) / ( 2.0 * A );
	}
	return KerrState( P, s * n );
}

// ---- camera for any observer (tetrad)
//
// A tetrad is the observer's 4-velocity e0 and three spatial legs e1, e2, e3 as contravariant vec4f
// ( t, X, Y, Z ) in this (outgoing) chart, orthonormal under g. A pixel looking along nLocal ( unit,
// components on e1, e2, e3 ) sees light that arrives travelling along -nLocal. Traced backwards the
// photon carries the flipped momentum, k^mu = -e0 + nLocal.x e1 + nLocal.y e2 + nLocal.z e3 (null by
// construction). Lowering it, p_mu = eta_mu_nu k^nu + f l_mu ( l_nu k^nu ), and scaling so the conserved
// energy is pt = +1 ( the convention of the trace ) gives s = 1 / p_t. The same s is the energy the
// observer measures relative to infinity, since g( k, e0 ) = 1: the camera's frequency factor, gravitational
// shift, motion Doppler and aberration all included. s <= 0 means negative energy at infinity: that ray
// cannot come from the sky ( ergosphere only ), the tracer shows it dark.
fn kerrTetradLower( P: vec3f, e0: vec4f, e1: vec4f, e2: vec4f, e3: vec4f, nLocal: vec3f ) -> vec4f {
	let k = - e0 + nLocal.x * e1 + nLocal.y * e2 + nLocal.z * e3;
	let f = kerrMetricF( P );
	let l = kerrNullVector( P );
	let lk = k.x + dot( l, k.yzw );
	return vec4f( - k.x + f * lk, k.yzw + f * l * lk );
}

fn kerrTetradEnergy( P: vec3f, e0: vec4f, e1: vec4f, e2: vec4f, e3: vec4f, nLocal: vec3f ) -> f32 {
	return 1.0 / kerrTetradLower( P, e0, e1, e2, e3, nLocal ).x;
}

fn kerrInitPhotonTetrad( P: vec3f, e0: vec4f, e1: vec4f, e2: vec4f, e3: vec4f, nLocal: vec3f ) -> KerrState {
	let c = kerrTetradLower( P, e0, e1, e2, e3, nLocal );
	return KerrState( P, c.yzw / max( c.x, 1e-4 ) );
}

// ---- Kerr numbers (values go into the uniform block from the JS side)

fn kerrHorizon( a: f32 ) -> f32 { return 1.0 + sqrt( max( 1.0 - a * a, 0.0 ) ); }

// prograde ISCO, Bardeen-Press-Teukolsky 1972
fn kerrIsco( a: f32 ) -> f32 {
	let a2 = a * a;
	let z1 = 1.0 + pow( max( 1.0 - a2, 0.0 ), 1.0 / 3.0 ) * ( pow( 1.0 + a, 1.0 / 3.0 ) + pow( max( 1.0 - a, 0.0 ), 1.0 / 3.0 ) );
	let z2 = sqrt( 3.0 * a2 + z1 * z1 );
	return 3.0 + z2 - sqrt( max( ( 3.0 - z1 ) * ( 3.0 + z1 + 2.0 * z2 ), 0.0 ) );
}

// ---- disk

// Eem is the energy the emitter measures. The photon is traced with the flipped momentum
// ( pt = +1 ), p_flipped = -p_real, so the real emitted energy -p_real . u = +p_flipped . u:
// Eem = u^t ( pt + Omega ( -Y pX + X pY ) ). In KS Cartesian the circular orbit is a rigid rotation,
// dX/dt = Omega ( -Y, X, 0 ), with Omega = 1 / ( r^1.5 + a ). g = 1 / Eem is E_observer / E_emitter
// for an observer at rest at infinity; the caller applies the camera factor. Inside the ISCO the
// orbit does not exist: the floors only keep the result finite.
fn kerrDiskRedshift( P: vec3f, p: vec3f, pt: f32 ) -> f32 {
	let a = kerrParams.spin;
	let r = kerrR( P );
	let r15 = pow( r, 1.5 );
	let omega = 1.0 / ( r15 + a );
	let ut = ( r15 + a ) / ( pow( r, 0.75 ) * sqrt( max( r15 - 3.0 * sqrt( r ) + 2.0 * a, 1e-6 ) ) );
	let Eem = ut * ( pt + omega * ( - P.y * p.x + P.x * p.y ) );
	return 1.0 / max( Eem, 1e-4 );
}

// One log term of the Page-Thorne bracket. A root with |xi| < 1e-6 is skipped: at a = 0 the root
// x2 is 0, and its coefficient 3 ( xi - a )^2 / ( xi ... ) has a numerator that vanishes with it
// (the term tends to 0), so dropping it avoids 0 / 0.
fn kerrFluxTerm( x: f32, x0: f32, xi: f32, xj: f32, xk: f32 ) -> f32 {
	if ( abs( xi ) < 1e-6 ) { return 0.0; }
	let a = kerrParams.spin;
	return 3.0 * ( xi - a ) * ( xi - a ) / ( xi * ( xi - xj ) * ( xi - xk ) ) * log( ( x - xi ) / ( x0 - xi ) );
}

// Page-Thorne 1974 flux, normalised so the peak is 1, zero inside the ISCO
fn kerrDiskFlux( r: f32 ) -> f32 {
	if ( r < kerrParams.rIsco ) { return 0.0; }
	let a = kerrParams.spin;
	let x = sqrt( r );
	let x0 = sqrt( kerrParams.rIsco );
	let x1 = kerrParams.x1;
	let x2 = kerrParams.x2;
	let x3 = kerrParams.x3;
	let bracket = x - x0 - 1.5 * a * log( x / x0 )
		- kerrFluxTerm( x, x0, x1, x2, x3 )
		- kerrFluxTerm( x, x0, x2, x1, x3 )
		- kerrFluxTerm( x, x0, x3, x1, x2 );
	let x2p = x * x;
	return 1.5 * max( bracket, 0.0 ) / ( x2p * x2p * ( x2p * x - 3.0 * x + 2.0 * a ) ) * kerrParams.fluxNorm;
}

fn kerrDiskTemperature( r: f32 ) -> f32 {
	return kerrParams.diskTempMax * pow( max( kerrDiskFlux( r ), 0.0 ), 0.25 );
}

// ---- observers

// Energy a static camera measures relative to infinity, 1 / sqrt( -g_tt ) = 1 / sqrt( 1 - f ).
// Inside the ergosphere ( f > 1 ) no static observer exists; the clamp is a visual fallback.
fn kerrStaticFactor( P: vec3f ) -> f32 {
	return 1.0 / sqrt( max( 1.0 - kerrMetricF( P ), 1e-4 ) );
}

// static-observer time dilation for the HUD
fn kerrClockRate( P: vec3f ) -> f32 {
	return sqrt( max( 1.0 - kerrMetricF( P ), 0.0 ) );
}
`,
} );
