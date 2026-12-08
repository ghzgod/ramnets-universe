// Ingoing <-> outgoing Kerr-Schild conversion for the ship (G = c = M = 1, f64).
//
// Boyer-Lindquist ( t, r, theta, phi ) relate to the two charts by shifts that depend on r only:
//   ingoing   t_in  = t + int( 2 r / Delta ) dr,  phi_in  = phi + int( a / Delta ) dr
//   outgoing  t_out = t - int( 2 r / Delta ) dr,  phi_out = phi - int( a / Delta ) dr
// with Delta = r^2 - 2 r + a^2, so t_out = t_in - 2 int( 2 r / Delta ), phi_out = phi_in - 2 int( a / Delta ):
//   int( 2 r / Delta ) = ( 2 / ( r+ - r- ) ) ( r+ ln( r - r+ ) - r- ln( r - r- ) )
//   int( a / Delta )   = a / ( r+ - r- ) ln( ( r - r+ ) / ( r - r- ) )
// The Cartesian relation in kerrCPU is x + i y = ( r + i a ) sin( theta ) e^{ i phi_in } for the ingoing
// chart and ( r - i a ) sin( theta ) e^{ i phi_out } for the outgoing one (time reversal followed by
// the Y reflection, see the kerrCPU header), z = r cos( theta ) in both. Hence only a rotation about Z
// by delta( r ) = -2 atan( a / r ) - 2 int( a / Delta ) and a shift of t separate the two charts.
// The shifts are zero at infinity for the rotation (t drifts logarithmically, a constant offset
// does not matter). The outgoing chart is singular at r+, so use this for r > 1.02 r+ only.

import { radius, inverseMetric, metric, horizon, shipParams, cpuParams } from '../physics/kerrCPU.js';

function roots( a ) {

	const s = Math.sqrt( Math.max( 1 - a * a, 0 ) );
	return [ 1 + s, 1 - s ];

}

// rotation angle about Z and time shift from ingoing to outgoing, functions of r
export function chartShift( rIn, a ) {

	const [ rp, rm ] = roots( a );
	const r = Math.max( rIn, 1.02 * rp ); // the outgoing chart is singular at r+: hold the shift below 1.02 r+
	const d = Math.max( rp - rm, 1e-9 );
	const lphi = a / d * Math.log( ( r - rp ) / ( r - rm ) );
	const lt = 2 / d * ( rp * Math.log( r - rp ) - rm * Math.log( r - rm ) );
	return { rot: - 2 * Math.atan2( a, r ) - 2 * lphi, dt: - 2 * lt };

}

// point conversion: state-free, takes ( t, P ) in the ingoing chart, returns the outgoing ( t, P )
export function pointToOut( t, P, par = shipParams ) {

	const r = radius( P, par );
	const { rot, dt } = chartShift( r, par.spin );
	const c = Math.cos( rot ), s = Math.sin( rot );
	return { t: t + dt, P: [ c * P[ 0 ] - s * P[ 1 ], s * P[ 0 ] + c * P[ 1 ], P[ 2 ] ] };

}

export function pointToIn( t, P, par = shipParams ) {

	// r is the same in both charts ( a -> -a leaves the radius formula unchanged )
	const r = radius( P, par );
	const { rot, dt } = chartShift( r, par.spin );
	const c = Math.cos( - rot ), s = Math.sin( - rot );
	return { t: t - dt, P: [ c * P[ 0 ] - s * P[ 1 ], s * P[ 0 ] + c * P[ 1 ], P[ 2 ] ] };

}

// 4x4 Jacobian d( t, X, Y, Z )_out / d( t, X, Y, Z )_in at the ingoing point, central differences
export function jacobianToOut( P, par = shipParams ) {

	const r = radius( P, par );
	const h = 1e-6 * Math.max( 1, r );
	const J = [ [ 1, 0, 0, 0 ], [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ] ];
	for ( let j = 0; j < 3; j ++ ) {

		const Pp = [ ...P ], Pm = [ ...P ];
		Pp[ j ] += h;
		Pm[ j ] -= h;
		const a = pointToOut( 0, Pp, par ), b = pointToOut( 0, Pm, par );
		J[ 0 ][ j + 1 ] = ( a.t - b.t ) / ( 2 * h );
		for ( let i = 0; i < 3; i ++ ) J[ i + 1 ][ j + 1 ] = ( a.P[ i ] - b.P[ i ] ) / ( 2 * h );

	}

	return J;

}

export function mulMV( M, v ) {

	return M.map( ( row ) => row[ 0 ] * v[ 0 ] + row[ 1 ] * v[ 1 ] + row[ 2 ] * v[ 2 ] + row[ 3 ] * v[ 3 ] );

}

export function invert4( M ) {

	// Gauss-Jordan on a copy
	const n = 4, A = M.map( ( r, i ) => [ ...r, ...[ 0, 1, 2, 3 ].map( ( j ) => ( i === j ? 1 : 0 ) ) ] );
	for ( let c = 0; c < n; c ++ ) {

		let p = c;
		for ( let i = c + 1; i < n; i ++ ) if ( Math.abs( A[ i ][ c ] ) > Math.abs( A[ p ][ c ] ) ) p = i;
		[ A[ c ], A[ p ] ] = [ A[ p ], A[ c ] ];
		const d = A[ c ][ c ];
		for ( let j = 0; j < 2 * n; j ++ ) A[ c ][ j ] /= d;
		for ( let i = 0; i < n; i ++ ) {

			if ( i === c ) continue;
			const k = A[ i ][ c ];
			for ( let j = 0; j < 2 * n; j ++ ) A[ i ][ j ] -= k * A[ c ][ j ];

		}

	}

	return A.map( ( r ) => r.slice( n ) );

}

// push a contravariant 4-vector from the ingoing chart ( at ingoing position P ) to the outgoing chart
export function vectorToOut( P, v, par = shipParams ) {

	return mulMV( jacobianToOut( P, par ), v );

}

// pull back: the vector given in the outgoing chart at the OUTGOING position Pout (uses the inverse Jacobian
// evaluated at the matching ingoing point)
export function vectorToIn( Pout, v, par = shipParams ) {

	const Pin = pointToIn( 0, Pout, par ).P;
	return mulMV( invert4( jacobianToOut( Pin, par ) ), v );

}

// ---- 4-velocity helpers, either chart ( par.chart )

export function dot4( g, a, b ) {

	let s = 0;
	for ( let i = 0; i < 4; i ++ ) for ( let j = 0; j < 4; j ++ ) s += g[ i ][ j ] * a[ i ] * b[ j ];
	return s;

}

// u^mu = g^mu_nu p_nu for the state ( p spatial covariant, pt )
export function uFromState( P, p, pt, par = shipParams ) {

	const gi = inverseMetric( P, par );
	const q = [ pt, p[ 0 ], p[ 1 ], p[ 2 ] ];
	return gi.map( ( row ) => row[ 0 ] * q[ 0 ] + row[ 1 ] * q[ 1 ] + row[ 2 ] * q[ 2 ] + row[ 3 ] * q[ 3 ] );

}

// covariant state from u^mu ( normalised here so g( u, u ) = -1 )
export function stateFromU( P, u, par = shipParams ) {

	const g = metric( P, par );
	const n = Math.sqrt( - dot4( g, u, u ) );
	const v = u.map( ( x ) => x / n );
	const low = g.map( ( row ) => row[ 0 ] * v[ 0 ] + row[ 1 ] * v[ 1 ] + row[ 2 ] * v[ 2 ] + row[ 3 ] * v[ 3 ] );
	return { P: [ ...P ], p: [ low[ 1 ], low[ 2 ], low[ 3 ] ], pt: low[ 0 ], tau: 0, t: 0 };

}

// observer 4-velocities in either chart: ZAMO u = ( 1, - omega Y, omega X, 0 ) / alpha ( rigid rotation in KS Cartesian,
// see circularOrbitState ), static u = ( 1, 0, 0, 0 ) / sqrt( 1 - f )
export function zamoU( P, par = shipParams ) {

	const a = par.spin, r = radius( P, par );
	const c2 = P[ 2 ] * P[ 2 ] / ( r * r ), s2 = 1 - c2;
	const Delta = r * r - 2 * r + a * a, Sigma = r * r + a * a * c2;
	const A = ( r * r + a * a ) ** 2 - Delta * a * a * s2;
	const omega = 2 * a * r / A, alpha = Math.sqrt( Math.max( Delta * Sigma / A, 1e-300 ) );
	return [ 1 / alpha, - omega * P[ 1 ] / alpha, omega * P[ 0 ] / alpha, 0 ];

}

// ZAMO Lorentz factor of a state: gamma = ( E - omega L ) / alpha, E = -pt, L = X pY - Y pX
export function zamoGamma( P, p, pt, par = shipParams ) {

	const a = par.spin, r = radius( P, par );
	const c2 = P[ 2 ] * P[ 2 ] / ( r * r ), s2 = 1 - c2;
	const Delta = r * r - 2 * r + a * a, Sigma = r * r + a * a * c2;
	const A = ( r * r + a * a ) ** 2 - Delta * a * a * s2;
	const omega = 2 * a * r / A, alpha = Math.sqrt( Math.max( Delta * Sigma / A, 1e-300 ) );
	return ( - pt - omega * ( P[ 0 ] * p[ 1 ] - P[ 1 ] * p[ 0 ] ) ) / alpha;

}

export { horizon, cpuParams };
