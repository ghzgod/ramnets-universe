// Orthonormal observer frames in Kerr-Schild Cartesian ( t, X, Y, Z ), f64, either chart ( par.chart ).
//   tetrad = { e0, e1, e2, e3, basis } : e0 the observer 4-velocity, e1..e3 spatial legs, all contravariant;
//   basis = [ right, up, back ] in WORLD axes: a pixel's world view direction is split on these to get nLocal.
// The legs are the observer's rest-space projection of the seed vectors, then symmetrically (Loewdin)
// orthonormalised, G^-1/2 with G_ab = g( v_a, v_b ): the nearest orthonormal triad to the seeds, so a leg
// stays aligned with the axis it came from (Gram-Schmidt would tilt the later legs).

import { metric, metricF, toKS, cpuParams } from '../physics/kerrCPU.js';
import { dot4, zamoU } from './charts.js';

// inverse square root of a symmetric 3x3 by Jacobi rotations
function invSqrtSym3( G ) {

	const A = G.map( ( r ) => [ ...r ] );
	const V = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
	for ( let sweep = 0; sweep < 30; sweep ++ ) {

		let off = 0;
		for ( const [ p, q ] of [ [ 0, 1 ], [ 0, 2 ], [ 1, 2 ] ] ) {

			off += A[ p ][ q ] * A[ p ][ q ];
			if ( Math.abs( A[ p ][ q ] ) < 1e-300 ) continue;
			const th = 0.5 * Math.atan2( 2 * A[ p ][ q ], A[ q ][ q ] - A[ p ][ p ] );
			const c = Math.cos( th ), s = Math.sin( th );
			for ( let k = 0; k < 3; k ++ ) {

				const akp = A[ k ][ p ], akq = A[ k ][ q ];
				A[ k ][ p ] = c * akp - s * akq;
				A[ k ][ q ] = s * akp + c * akq;

			}

			for ( let k = 0; k < 3; k ++ ) {

				const apk = A[ p ][ k ], aqk = A[ q ][ k ];
				A[ p ][ k ] = c * apk - s * aqk;
				A[ q ][ k ] = s * apk + c * aqk;
				const vkp = V[ k ][ p ], vkq = V[ k ][ q ];
				V[ k ][ p ] = c * vkp - s * vkq;
				V[ k ][ q ] = s * vkp + c * vkq;

			}

		}

		if ( off < 1e-30 ) break;

	}

	const d = [ 0, 1, 2 ].map( ( i ) => 1 / Math.sqrt( Math.max( A[ i ][ i ], 1e-300 ) ) );
	return [ 0, 1, 2 ].map( ( i ) => [ 0, 1, 2 ].map( ( j ) => d[ 0 ] * V[ i ][ 0 ] * V[ j ][ 0 ] + d[ 1 ] * V[ i ][ 1 ] * V[ j ][ 1 ] + d[ 2 ] * V[ i ][ 2 ] * V[ j ][ 2 ] ) );

}

const unit4 = ( g, u ) => {

	const n = Math.sqrt( Math.max( - dot4( g, u, u ), 1e-300 ) );
	return u.map( ( x ) => x / n );

};

// tetrad for observer velocity u0 ( any scale ) at P, spatial seeds given as world-space unit vectors
export function buildTetrad( P, u0, seedsWorld, par = cpuParams ) {

	const g = metric( P, par );
	const e0 = unit4( g, u0 );
	const v = seedsWorld.map( ( w ) => {

		const k = toKS( w );
		const s = [ 0, k[ 0 ], k[ 1 ], k[ 2 ] ];
		const c = dot4( g, s, e0 );
		return s.map( ( x, i ) => x + c * e0[ i ] );

	} );
	const G = v.map( ( a ) => v.map( ( b ) => dot4( g, a, b ) ) );
	const S = invSqrtSym3( G );
	const e = [ 0, 1, 2 ].map( ( a ) => [ 0, 1, 2, 3 ].map( ( i ) => S[ a ][ 0 ] * v[ 0 ][ i ] + S[ a ][ 1 ] * v[ 1 ][ i ] + S[ a ][ 2 ] * v[ 2 ][ i ] ) );
	return { e0, e1: e[ 0 ], e2: e[ 1 ], e3: e[ 2 ], basis: seedsWorld.map( ( s ) => [ ...s ] ) };

}

const WORLD = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];

// explore camera: a static observer where one exists with margin ( -g_tt = 1 - f > 0.1 ), otherwise a ZAMO;
// legs follow the world axes
export function exploreTetrad( P, par = cpuParams ) {

	const f = metricF( P, par );
	const u0 = f < 0.9 ? [ 1, 0, 0, 0 ] : zamoU( P, par );
	return buildTetrad( P, u0, WORLD, par );

}

// Lorentz boost of the whole frame by beta ( world-axis components, as a fraction of c in the frame's own
// legs ): the observer then moves with beta, and aberration and Doppler follow from the tetrad
export function boostTetrad( t, beta ) {

	const b = Math.hypot( beta[ 0 ], beta[ 1 ], beta[ 2 ] );
	if ( b < 1e-9 ) return t;
	const gam = 1 / Math.sqrt( 1 - b * b );
	// beta in the leg basis: legs follow the seeds, so world components = leg components when the basis is the world axes;
	// for a general basis project onto it
	const bl = t.basis.map( ( s ) => beta[ 0 ] * s[ 0 ] + beta[ 1 ] * s[ 1 ] + beta[ 2 ] * s[ 2 ] );
	const bh = bl.map( ( x ) => x / b );
	const legs = [ t.e1, t.e2, t.e3 ];
	const bE = [ 0, 1, 2, 3 ].map( ( i ) => bh[ 0 ] * legs[ 0 ][ i ] + bh[ 1 ] * legs[ 1 ][ i ] + bh[ 2 ] * legs[ 2 ][ i ] );
	const e0 = [ 0, 1, 2, 3 ].map( ( i ) => gam * ( t.e0[ i ] + b * bE[ i ] ) );
	const nl = legs.map( ( L, a ) => L.map( ( x, i ) => x + bh[ a ] * ( ( gam - 1 ) * bE[ i ] + gam * b * t.e0[ i ] ) ) );
	return { e0, e1: nl[ 0 ], e2: nl[ 1 ], e3: nl[ 2 ], basis: t.basis };

}

// The picture a moving craft shows. Below about 0.3 c the motion's own aberration and Doppler are left out ( the view is the local
// ZAMO's, lensing and the disk's shifts stay ): from a ship that has just lit its engine, aberration pulls the scene ahead into a
// narrowing cone faster than the approach makes it grow, and flying forward reads as backing away. The effect fades in by 0.6 c, so
// the afterburner and a deep fall still show the full relativistic view. u0: the craft's 4-velocity at P; seeds as for buildTetrad.
export function viewTetrad( P, u0, seedsWorld, par = cpuParams ) {

	const z = buildTetrad( P, zamoU( P, par ), seedsWorld, par );
	const g = metric( P, par );
	const u = unit4( g, u0 );
	const gam = - dot4( g, u, z.e0 );
	const bl = [ z.e1, z.e2, z.e3 ].map( ( e ) => dot4( g, u, e ) / gam ); // velocity in the ZAMO's legs
	const b = Math.hypot( ...bl );
	const s = Math.min( 1, Math.max( 0, ( b - 0.3 ) / 0.3 ) );
	const k = s * s * ( 3 - 2 * s );
	if ( k <= 0 ) return z;
	const beta = [ 0, 1, 2 ].map( ( i ) => k * ( bl[ 0 ] * seedsWorld[ 0 ][ i ] + bl[ 1 ] * seedsWorld[ 1 ][ i ] + bl[ 2 ] * seedsWorld[ 2 ][ i ] ) );
	return boostTetrad( z, beta );

}
