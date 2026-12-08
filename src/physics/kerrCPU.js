// f64 mirror of src/physics/kerr.js (same maths, same names without the WGSL `kerr` prefix) plus the
// timelike ship integrator. The ship flight model and HUD readouts run on this; the physics tests
// compare it against the GPU module.
//
// Units G = c = M = 1. Positions and covariant momenta are in Kerr-Schild Cartesian coordinates
// (X, Y, Z) with the spin axis along +Z; world space is y-up with the hole at the origin:
//   X = x, Y = - z, Z = y   (right-handed: x cross ( - z ) = y)
// Signature ( -, +, +, + ). Photons are traced backwards (momentum sign flipped, pt = +1); massive
// bodies use the plain convention (pt < 0, future-directed).
//
// Every function takes an optional trailing `par` (default: the shared `cpuParams`, kept in step
// with the uniform block by setSpin() in kerr.js) so a state for another spin can be built without
// touching the shared one.
//
// Two Kerr-Schild charts, selected by par.chart:
//   'out' (default; photons, disk, the GPU module): outgoing form, regular across the PAST horizon.
//         Backward-traced camera rays that fall into the hole are the time reverse of photons
//         leaving the white-hole horizon, so they must cross a chart that is regular there.
//   'in'  (ship; cpuParams.chart is 'out', shipParams.chart is 'in'): ingoing form, regular across
//         the FUTURE horizon, which a falling ship crosses.
// The only difference is the null vector: l_i(in) = ( rX + aY, rY - aX )/( r^2 + a^2 ), Z/r and
// l_i(out) = -l_i(in)|_(a -> -a) = -( rX - aY, rY + aX )/( r^2 + a^2 ), -Z/r. See kerr.js.

const PI = Math.PI;

export const cpuParams = {
	spin: 0.9, rHorizon: 1, rIsco: 1, rDiskOut: 22, fluxNorm: 1, diskTempMax: 9000, timeM: 0, x1: 0, x2: 0, x3: 0, chart: 'out',
};

// the same parameters in the ingoing chart: the default for everything about the ship
export const shipParams = { ...cpuParams, chart: 'in' };

// ---------------------------------------------------------------------------------- coordinates

// world (y-up) <-> Kerr-Schild Cartesian; a pure axis permutation, so it serves points and vectors
export function toKS( p ) {

	return [ p[ 0 ], - p[ 2 ], p[ 1 ] ];

}

export function fromKS( P ) {

	return [ P[ 0 ], P[ 2 ], - P[ 1 ] ];

}

// ---------------------------------------------------------------------------------- dual numbers

// forward-mode duals [ value, d/dX, d/dY, d/dZ ]: one pass gives the metric functions and their
// spatial gradient, which is all the Hamiltonian flow needs (the metric is stationary)
export const dConst = ( c ) => [ c, 0, 0, 0 ];
export const dAdd = ( a, b ) => [ a[ 0 ] + b[ 0 ], a[ 1 ] + b[ 1 ], a[ 2 ] + b[ 2 ], a[ 3 ] + b[ 3 ] ];
export const dSub = ( a, b ) => [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ], a[ 3 ] - b[ 3 ] ];
export const dMul = ( a, b ) => [ a[ 0 ] * b[ 0 ], a[ 1 ] * b[ 0 ] + b[ 1 ] * a[ 0 ], a[ 2 ] * b[ 0 ] + b[ 2 ] * a[ 0 ], a[ 3 ] * b[ 0 ] + b[ 3 ] * a[ 0 ] ];
export const dScale = ( a, k ) => [ a[ 0 ] * k, a[ 1 ] * k, a[ 2 ] * k, a[ 3 ] * k ];

export function dDiv( a, b ) {

	const inv = 1 / b[ 0 ];
	const q = a[ 0 ] * inv;
	return [ q, ( a[ 1 ] - b[ 1 ] * q ) * inv, ( a[ 2 ] - b[ 2 ] * q ) * inv, ( a[ 3 ] - b[ 3 ] * q ) * inv ];

}

export function dSqrt( a ) {

	const s = Math.sqrt( Math.max( a[ 0 ], 1e-300 ) );
	const k = 0.5 / s;
	return [ s, a[ 1 ] * k, a[ 2 ] * k, a[ 3 ] * k ];

}

// ---------------------------------------------------------------------------------- metric

// Boyer-Lindquist r from KS Cartesian: r^2 = 1/2 ( w + sqrt( w^2 + 4 a^2 Z^2 ) ), w = |P|^2 - a^2
// (named `radius`: the WGSL kerrR would strip to a bare `r`, which every caller shadows)
export function radius( P, par = cpuParams ) {

	const a = par.spin;
	const w = P[ 0 ] * P[ 0 ] + P[ 1 ] * P[ 1 ] + P[ 2 ] * P[ 2 ] - a * a;
	return Math.sqrt( Math.max( 0.5 * ( w + Math.sqrt( w * w + 4 * a * a * P[ 2 ] * P[ 2 ] ) ), 1e-300 ) );

}

// r, f and the spatial null vector as duals
function geom( P, par ) {

	const a = par.spin;
	const X = [ P[ 0 ], 1, 0, 0 ], Y = [ P[ 1 ], 0, 1, 0 ], Z = [ P[ 2 ], 0, 0, 1 ];
	const ZZ = dMul( Z, Z );
	const w = dSub( dAdd( dAdd( dMul( X, X ), dMul( Y, Y ) ), ZZ ), dConst( a * a ) );
	const r2 = dScale( dAdd( w, dSqrt( dAdd( dMul( w, w ), dScale( ZZ, 4 * a * a ) ) ) ), 0.5 );
	const r = dSqrt( r2 );
	const f = dDiv( dScale( dMul( r2, r ), 2 ), dAdd( dMul( r2, r2 ), dScale( ZZ, a * a ) ) );
	const inv = dDiv( dConst( 1 ), dAdd( r2, dConst( a * a ) ) );
	// ingoing: s = 1, al = a; outgoing: s = -1, al = -a (l(out) = -l(in) with a -> -a)
	const s = par.chart === 'in' ? 1 : - 1, al = s * a;
	return {
		r, f,
		lx: dScale( dMul( dAdd( dMul( r, X ), dScale( Y, al ) ), inv ), s ),
		ly: dScale( dMul( dSub( dMul( r, Y ), dScale( X, al ) ), inv ), s ),
		lz: dScale( dDiv( Z, r ), s ),
	};

}

// f = 2 r^3 / ( r^4 + a^2 Z^2 )
export function metricF( P, par = cpuParams ) {

	return geom( P, par ).f[ 0 ];

}

// spatial part of the covariant null vector l_mu = ( 1, lx, ly, lz )
export function nullVector( P, par = cpuParams ) {

	const g = geom( P, par );
	return [ g.lx[ 0 ], g.ly[ 0 ], g.lz[ 0 ] ];

}

// g_mu_nu = eta + f l_mu l_nu (4x4, order t X Y Z)
export function metric( P, par = cpuParams ) {

	const f = metricF( P, par );
	const l = [ 1, ...nullVector( P, par ) ];
	const eta = [ - 1, 1, 1, 1 ];
	return l.map( ( li, i ) => l.map( ( lj, j ) => ( i === j ? eta[ i ] : 0 ) + f * li * lj ) );

}

// g^mu_nu = eta - f l^mu l^nu with l^mu = ( -1, lx, ly, lz )
export function inverseMetric( P, par = cpuParams ) {

	const f = metricF( P, par );
	const l = [ - 1, ...nullVector( P, par ) ];
	const eta = [ - 1, 1, 1, 1 ];
	return l.map( ( li, i ) => l.map( ( lj, j ) => ( i === j ? eta[ i ] : 0 ) - f * li * lj ) );

}

// ---------------------------------------------------------------------------------- geodesic flow

// H = 1/2 g^mu_nu p_mu p_nu = 1/2 ( -pt^2 + |p|^2 ) - 1/2 f L^2, L = l^mu p_mu = -pt + p . l
export function hamiltonian( P, p, pt, par = cpuParams ) {

	const f = metricF( P, par );
	const l = nullVector( P, par );
	const L = - pt + p[ 0 ] * l[ 0 ] + p[ 1 ] * l[ 1 ] + p[ 2 ] * l[ 2 ];
	return 0.5 * ( - pt * pt + p[ 0 ] * p[ 0 ] + p[ 1 ] * p[ 1 ] + p[ 2 ] * p[ 2 ] ) - 0.5 * f * L * L;

}

// dX^i/dl = dH/dp_i = p_i - f L l_i ; dp_i/dl = -dH/dX^i = 1/2 d_i( f L^2 ) = 1/2 ( L^2 d_i f + 2 f L d_i L )
// pt is conserved (stationary metric) and not integrated.
export function rhs( P, p, pt, par = cpuParams ) {

	const g = geom( P, par );
	const l = [ g.lx[ 0 ], g.ly[ 0 ], g.lz[ 0 ] ];
	const L = - pt + p[ 0 ] * l[ 0 ] + p[ 1 ] * l[ 1 ] + p[ 2 ] * l[ 2 ];
	const f = g.f[ 0 ];
	const dP = [ 0, 1, 2 ].map( ( i ) => p[ i ] - f * L * l[ i ] );
	const dp = [ 1, 2, 3 ].map( ( k ) => {

		const dL = p[ 0 ] * g.lx[ k ] + p[ 1 ] * g.ly[ k ] + p[ 2 ] * g.lz[ k ];
		return 0.5 * ( L * L * g.f[ k ] + 2 * f * L * dL );

	} );
	return { dP, dp };

}

const axpy = ( a, k, b ) => [ a[ 0 ] + k * b[ 0 ], a[ 1 ] + k * b[ 1 ], a[ 2 ] + k * b[ 2 ] ];

// classic RK4; `extra` is a constant addition to dp/dl (ship thrust), zero for photons
export function stepRK4( P, p, pt, h, par = cpuParams, extra = null ) {

	const f = ( Q, q ) => {

		const d = rhs( Q, q, pt, par );
		if ( extra ) d.dp = d.dp.map( ( v, i ) => v + extra[ i ] );
		return d;

	};

	const k1 = f( P, p );
	const k2 = f( axpy( P, 0.5 * h, k1.dP ), axpy( p, 0.5 * h, k1.dp ) );
	const k3 = f( axpy( P, 0.5 * h, k2.dP ), axpy( p, 0.5 * h, k2.dp ) );
	const k4 = f( axpy( P, h, k3.dP ), axpy( p, h, k3.dp ) );
	const sum = ( a, b, c, d ) => [ 0, 1, 2 ].map( ( i ) => ( a[ i ] + 2 * b[ i ] + 2 * c[ i ] + d[ i ] ) * h / 6 );
	const dP = sum( k1.dP, k2.dP, k3.dP, k4.dP );
	const dp = sum( k1.dp, k2.dp, k3.dp, k4.dp );
	return { P: [ P[ 0 ] + dP[ 0 ], P[ 1 ] + dP[ 1 ], P[ 2 ] + dP[ 2 ] ], p: [ p[ 0 ] + dp[ 0 ], p[ 1 ] + dp[ 1 ], p[ 2 ] + dp[ 2 ] ] };

}

export function stepSize( P, scale = 1, par = cpuParams ) {

	// the 1 / ( 1 + f ) factor is the strong-field coordinate speed of a null ray (see kerr.js)
	const r = radius( P, par );
	return scale * Math.min( Math.max( 0.12 * ( r - par.rHorizon ) + 0.04 * r, 0.015 ), Math.max( 0.25 * r, 0.015 ) ) / ( 1 + metricF( P, par ) );

}

// Camera ray: trace backwards, so pt = +1 and p = s n. L = -1 + s ( l . n ), and H = 0 reads
//   1/2 ( -1 + s^2 |n|^2 ) - 1/2 f ( s ( l . n ) - 1 )^2 = 0
//   s^2 ( |n|^2 - f ( l . n )^2 ) + 2 f ( l . n ) s - ( 1 + f ) = 0
// so A = |n|^2 - f ( l . n )^2, B = 2 f ( l . n ), C = -1 - f. C < 0 for f > -1, so with A > 0 there
// is exactly one positive root. Inside the horizon A can go negative or the discriminant can drop
// below zero; there s from A s^2 = -C with A clamped is a visual fallback.
// P is KS; nWorld is a world-space direction (converted here).
export function initPhoton( P, nWorld, par = cpuParams ) {

	const k = toKS( nWorld );
	const len = Math.hypot( k[ 0 ], k[ 1 ], k[ 2 ] );
	const n = [ k[ 0 ] / len, k[ 1 ] / len, k[ 2 ] / len ];
	const f = metricF( P, par );
	const l = nullVector( P, par );
	const ln = l[ 0 ] * n[ 0 ] + l[ 1 ] * n[ 1 ] + l[ 2 ] * n[ 2 ];
	const A = 1 - f * ln * ln, B = 2 * f * ln, C = - 1 - f;
	const disc = B * B - 4 * A * C;
	const s = disc < 0 || A < 1e-4 ? Math.sqrt( ( 1 + f ) / Math.max( A, 1e-4 ) ) : ( - B + Math.sqrt( disc ) ) / ( 2 * A );
	return { P: [ P[ 0 ], P[ 1 ], P[ 2 ] ], p: [ s * n[ 0 ], s * n[ 1 ], s * n[ 2 ] ] };

}

// ---------------------------------------------------------------------------------- Kerr numbers

export function horizon( a ) {

	return 1 + Math.sqrt( 1 - a * a );

}

// prograde ISCO, Bardeen-Press-Teukolsky 1972
export function isco( a ) {

	const z1 = 1 + Math.cbrt( 1 - a * a ) * ( Math.cbrt( 1 + a ) + Math.cbrt( 1 - a ) );
	const z2 = Math.sqrt( 3 * a * a + z1 * z1 );
	return 3 + z2 - Math.sqrt( ( 3 - z1 ) * ( 3 + z1 + 2 * z2 ) );

}

// Page-Thorne roots of x^3 - 3x + 2a = 0 (x = sqrt( r )); at a = 0 they are sqrt( 3 ), 0, -sqrt( 3 )
export function pageThorneRoots( a ) {

	const t = Math.acos( a );
	return [ 2 * Math.cos( ( t - PI ) / 3 ), 2 * Math.cos( ( t + PI ) / 3 ), - 2 * Math.cos( t / 3 ) ];

}

// ---------------------------------------------------------------------------------- disk

// Eem is the energy the emitter measures. The photon is traced with the flipped momentum
// ( pt = +1 ), p_flipped = -p_real, so the real emitted energy -p_real . u = +p_flipped . u:
// Eem = u^t ( pt + Omega ( -Y pX + X pY ) ). g = 1 / Eem is E_observer / E_emitter for an observer
// at rest at infinity ( E = 1 ); the caller applies the camera factor.
export function diskRedshift( P, p, pt, par = cpuParams ) {

	const a = par.spin;
	const r = radius( P, par );
	const omega = 1 / ( Math.pow( r, 1.5 ) + a );
	const ut = ( Math.pow( r, 1.5 ) + a ) / ( Math.pow( r, 0.75 ) * Math.sqrt( Math.max( Math.pow( r, 1.5 ) - 3 * Math.sqrt( r ) + 2 * a, 1e-6 ) ) );
	const Eem = ut * ( pt + omega * ( - P[ 1 ] * p[ 0 ] + P[ 0 ] * p[ 1 ] ) );
	return 1 / Math.max( Eem, 1e-4 );

}

// Page-Thorne 1974 radiative flux, normalised by par.fluxNorm so the peak is 1; zero inside the ISCO.
// A root with |x_i| < 1e-6 is skipped: at a = 0 the root x2 is 0 and its coefficient
// 3 ( x_i - a )^2 / ( x_i ... ) has a numerator that vanishes with it (the term tends to 0).
export function diskFlux( r, par = cpuParams ) {

	if ( r < par.rIsco ) return 0;
	const a = par.spin, x = Math.sqrt( r ), x0 = Math.sqrt( par.rIsco );
	const term = ( xi, xj, xk ) => Math.abs( xi ) < 1e-6 ? 0 : 3 * ( xi - a ) * ( xi - a ) / ( xi * ( xi - xj ) * ( xi - xk ) ) * Math.log( ( x - xi ) / ( x0 - xi ) );
	const { x1, x2, x3 } = par;
	const bracket = x - x0 - 1.5 * a * Math.log( x / x0 ) - term( x1, x2, x3 ) - term( x2, x1, x3 ) - term( x3, x1, x2 );
	return 1.5 * Math.max( bracket, 0 ) / ( x * x * x * x * ( x * x * x - 3 * x + 2 * a ) ) * par.fluxNorm;

}

export function diskTemperature( r, par = cpuParams ) {

	return par.diskTempMax * Math.pow( diskFlux( r, par ), 0.25 );

}

// Energy a static camera measures relative to infinity. Inside the ergosphere ( f > 1 ) no static
// observer exists; the clamp is a visual fallback.
export function staticFactor( P, par = cpuParams ) {

	return 1 / Math.sqrt( Math.max( 1 - metricF( P, par ), 1e-4 ) );

}

// static-observer time dilation: -g_tt = 1 - f
export function clockRate( P, par = cpuParams ) {

	return Math.sqrt( Math.max( 1 - metricF( P, par ), 0 ) );

}

// All derived fields for a spin, with fluxNorm from 2000 flux samples over [ rIsco, rDiskOut ]
export function deriveParams( a, rDiskOut = 22, diskTempMax = 9000, chart = 'out' ) {

	const [ x1, x2, x3 ] = pageThorneRoots( a );
	const par = { spin: a, rHorizon: horizon( a ), rIsco: isco( a ), rDiskOut, fluxNorm: 1, diskTempMax, timeM: 0, x1, x2, x3, chart };
	let peak = 0;
	const N = 2000;
	for ( let i = 0; i < N; i ++ ) peak = Math.max( peak, diskFlux( par.rIsco + ( rDiskOut - par.rIsco ) * i / ( N - 1 ), par ) );
	par.fluxNorm = peak > 0 ? 1 / peak : 1;
	return par;

}

// update the shared CPU parameters in place (timeM and diskTempMax are kept)
export function setSpinCPU( a, rDiskOut = 22 ) {

	const d = deriveParams( a, rDiskOut, cpuParams.diskTempMax );
	d.timeM = cpuParams.timeM;
	Object.assign( cpuParams, d );
	Object.assign( shipParams, d, { chart: 'in' } );
	return cpuParams;

}

// ---------------------------------------------------------------------------------- ship

// Ship functions default to shipParams (ingoing chart). A state built here is not in the photon
// chart: the two Cartesian frames differ by a rotation about Z that depends on r (it vanishes at
// infinity and for a = 0), so a camera on the ship needs that conversion before it seeds a ray.

// dt/dtau = g^t_mu p_mu = eta^tt pt - f l^t ( l^mu p_mu ) with eta^tt = -1 and l^t = -1,
//         = -pt + f L
export function shipTimeRate( P, p, pt, par = shipParams ) {

	const f = metricF( P, par );
	const l = nullVector( P, par );
	const L = - pt + p[ 0 ] * l[ 0 ] + p[ 1 ] * l[ 1 ] + p[ 2 ] * l[ 2 ];
	return - pt + f * L;

}

// Mass 1 normalisation g^mu_nu p_mu p_nu = -1 (H = -1/2) with L = -pt + q, q = p . l, is
//   -( 1 + f ) pt^2 + 2 f q pt + |p|^2 - f q^2 + 1 = 0
//   pt = ( f q +- sqrt( f^2 q^2 + ( 1 + f ) ( |p|^2 - f q^2 + 1 ) ) ) / ( 1 + f )
// Future-directed massive bodies have energy -pt > 0, so take the negative (lower) root. When
// |p|^2 - f q^2 + 1 > 0 the roots have opposite signs and this is the only negative one.
export function solvePt( P, p, par = shipParams ) {

	const f = metricF( P, par );
	const l = nullVector( P, par );
	const q = p[ 0 ] * l[ 0 ] + p[ 1 ] * l[ 1 ] + p[ 2 ] * l[ 2 ];
	const pp = p[ 0 ] * p[ 0 ] + p[ 1 ] * p[ 1 ] + p[ 2 ] * p[ 2 ];
	const D = f * f * q * q + ( 1 + f ) * ( pp - f * q * q + 1 );
	return ( f * q - Math.sqrt( Math.max( D, 0 ) ) ) / ( 1 + f );

}

// state = { P: [X,Y,Z] KS, p: [pX,pY,pZ] covariant, pt, tau, t }, mutated and returned.
// thrustWorld: acceleration in world axes (c per M). RK4 substeps hold pt fixed (the RHS only
// depends on it through L) and add the KS-converted thrust to dp_i/dtau; pt is then re-solved
// from the mass-shell constraint, which is where thrust changes the energy.
// t advances by the trapezoid of dt/dtau at both ends of the step.
export function shipStep( state, thrustWorld, h, par = shipParams ) {

	const rate0 = shipTimeRate( state.P, state.p, state.pt, par );
	const next = stepRK4( state.P, state.p, state.pt, h, par, toKS( thrustWorld || [ 0, 0, 0 ] ) );
	state.P = next.P;
	state.p = next.p;
	state.pt = solvePt( state.P, state.p, par );
	const rate1 = shipTimeRate( state.P, state.p, state.pt, par );
	state.t += 0.5 * h * ( rate0 + rate1 );
	state.tau += h;
	return state;

}

// Prograde circular equatorial orbit at Boyer-Lindquist radius r. On the equator X^2 + Y^2 = r^2 + a^2.
// u^mu = u^t ( 1, -Omega Y, Omega X, 0 ) is a rigid rotation in KS Cartesian; p_mu = g_mu_nu u^nu =
// eta_mu_nu u^nu + f l_mu ( l_nu u^nu ).
export function circularOrbitState( r, a, phase = 0, chart = 'in' ) {

	const par = deriveParams( a, 22, 9000, chart );
	const rho = Math.sqrt( r * r + a * a );
	const P = [ rho * Math.cos( phase ), rho * Math.sin( phase ), 0 ];
	const omega = 1 / ( Math.pow( r, 1.5 ) + a );
	const ut = ( Math.pow( r, 1.5 ) + a ) / ( Math.pow( r, 0.75 ) * Math.sqrt( Math.pow( r, 1.5 ) - 3 * Math.sqrt( r ) + 2 * a ) );
	const u = [ ut, - ut * omega * P[ 1 ], ut * omega * P[ 0 ], 0 ];
	const f = metricF( P, par );
	const l = [ 1, ...nullVector( P, par ) ];
	const lu = l[ 0 ] * u[ 0 ] + l[ 1 ] * u[ 1 ] + l[ 2 ] * u[ 2 ] + l[ 3 ] * u[ 3 ];
	return {
		P,
		p: [ u[ 1 ] + f * l[ 1 ] * lu, u[ 2 ] + f * l[ 2 ] * lu, u[ 3 ] + f * l[ 3 ] * lu ],
		pt: - u[ 0 ] + f * l[ 0 ] * lu,
		tau: 0,
		t: 0,
	};

}

// Ship at rest relative to the static frame: u^mu = u^t ( 1, 0, 0, 0 ), u^t = 1 / sqrt( 1 - f ),
// p_mu = g_mu_t u^t = ( ( f - 1 ) u^t, f l_i u^t ). Only meaningful outside the ergosphere.
export function staticState( P, par = shipParams ) {

	const f = metricF( P, par );
	const l = nullVector( P, par );
	const ut = 1 / Math.sqrt( 1 - f );
	return { P: [ ...P ], p: [ f * l[ 0 ] * ut, f * l[ 1 ] * ut, f * l[ 2 ] * ut ], pt: ( f - 1 ) * ut, tau: 0, t: 0 };

}

// coordinate velocity dX/dt in KS: ( dX/dtau ) / ( dt/dtau )
function shipVelocityKS( state, par ) {

	const d = rhs( state.P, state.p, state.pt, par ).dP;
	const ut = shipTimeRate( state.P, state.p, state.pt, par );
	return [ d[ 0 ] / ut, d[ 1 ] / ut, d[ 2 ] / ut ];

}

// coordinate 3-speed |dX/dt|, clamped below 0.999 (coordinate speeds can exceed 1 near the horizon)
export function shipSpeed( state, par = shipParams ) {

	const v = shipVelocityKS( state, par );
	const s = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );
	return Number.isFinite( s ) ? Math.min( s, 0.999 ) : 0.999;

}

// velocity 3-vector in world axes, magnitude clamped like shipSpeed
export function shipBeta( state, par = shipParams ) {

	const v = shipVelocityKS( state, par );
	const s = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );
	if ( ! Number.isFinite( s ) || s === 0 ) return [ 0, 0, 0 ];
	const k = Math.min( s, 0.999 ) / s;
	return fromKS( [ v[ 0 ] * k, v[ 1 ] * k, v[ 2 ] * k ] );

}

setSpinCPU( cpuParams.spin, cpuParams.rDiskOut );
