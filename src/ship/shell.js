import { Vector3 } from '../engine/index.js';
import { V3, clip2, clipConvex, insetConvex, area2, centroid2, convexFaces } from './mesher.js';

// The dome and the cabin cavity, as plain numbers ( no meshes ): every other module reads the shell from here.
// Hull frame, metres, +x starboard, +y up, forward = -z.

export const WALL = 0.1; // skin thickness
export const DECK_Y = 0.35;
export const FLOOR_Y = - 0.75;
export const LEDGE_Y = 0.25; // the vertical cabin walls end here, the inner dome facets start
export const AFT_Z = 5.74; // the airlock's aft bulkhead

// dome footprint on the deck ( x, z ), the crown ring is the footprint scaled 0.55 about ( 0, 0.6 ) at y 1.3
export const FOOT = [ [ - 1.25, - 4.6 ], [ 1.25, - 4.6 ], [ 1.85, - 3.2 ], [ 1.95, 0.5 ], [ 1.7, 4.6 ], [ 1.1, 5.8 ], [ - 1.1, 5.8 ], [ - 1.7, 4.6 ], [ - 1.95, 0.5 ], [ - 1.85, - 3.2 ] ];
export const CROWN_Y = 1.3, CROWN_PEAK = 1.38, CROWN_C = [ 0, 0.6 ], CROWN_K = 0.55;
export const CROWN = FOOT.map( ( p ) => [ CROWN_C[ 0 ] + ( p[ 0 ] - CROWN_C[ 0 ] ) * CROWN_K, CROWN_C[ 1 ] + ( p[ 1 ] - CROWN_C[ 1 ] ) * CROWN_K ] );
export const PEAK = V3( CROWN_C[ 0 ], CROWN_PEAK, CROWN_C[ 1 ] );
const MID = V3( 0, 0.7, 0.6 ); // a point inside the dome

const F3 = ( p, y ) => V3( p[ 0 ], y, p[ 1 ] );
const N = FOOT.length;

// outer facets: base edge, top edge, plane ( n . p <= d inside ); the crown triangles likewise
export const FACETS = FOOT.map( ( _, i ) => {

	const j = ( i + 1 ) % N;
	const a = F3( FOOT[ i ], DECK_Y ), b = F3( FOOT[ j ], DECK_Y ), c = F3( CROWN[ j ], CROWN_Y ), d = F3( CROWN[ i ], CROWN_Y );
	const n = new Vector3().crossVectors( b.clone().sub( a ), d.clone().sub( a ) ).normalize();
	if ( n.dot( a.clone().sub( MID ) ) < 0 ) n.negate();
	return { i, j, quad: [ a, b, c, d ], n, d: n.dot( a ) };

} );
export const CROWNS = FOOT.map( ( _, i ) => {

	const j = ( i + 1 ) % N;
	const a = F3( CROWN[ i ], CROWN_Y ), b = F3( CROWN[ j ], CROWN_Y );
	const n = new Vector3().crossVectors( b.clone().sub( a ), PEAK.clone().sub( a ) ).normalize();
	if ( n.y < 0 ) n.negate();
	return { i, j, tri: [ a, b, PEAK ], n, d: n.dot( a ) };

} );

// the cavity above the ledge: inner skin planes ( outer offset by WALL ), y >= LEDGE_Y, z <= AFT_Z
export const UPPER = [
	...FACETS.map( ( f ) => ( { n: f.n, d: f.d - WALL, tag: 'facet', i: f.i } ) ),
	...CROWNS.map( ( c ) => ( { n: c.n, d: c.d - WALL, tag: 'crown', i: c.i } ) ),
	{ n: V3( 0, - 1, 0 ), d: - LEDGE_Y, tag: 'ledge' },
	{ n: V3( 0, 0, 1 ), d: AFT_Z, tag: 'aft' },
];
export const UPPER_FACES = convexFaces( UPPER );

// the dome section by the plane y = y0, as a polygon [ x, z ]
export function upperSectionY( y0 ) {

	let poly = [ [ - 9, - 9 ], [ 9, - 9 ], [ 9, 12 ], [ - 9, 12 ] ];
	for ( const p of UPPER ) {

		if ( p.tag === 'ledge' ) continue;
		// n . ( x, y0, z ) <= d  ->  -nx x - nz z >= -( d - ny y0 )
		poly = clip2( poly, - p.n.x, - p.n.z, - ( p.d - p.n.y * y0 ) );

	}

	return poly;

}

// the lower cabin's plan: the dome section at the ledge, held 1.75 m from the centre line and clear of the lower hull
export const rimHalf = ( z ) => 3.1 + ( 1.9 - 3.1 ) * ( z + 9 ) / 16.4;
export const PLAN = ( () => {

	let q = upperSectionY( LEDGE_Y );
	q = clip2( q, - 1, 0, - 1.75 );
	q = clip2( q, 1, 0, - 1.75 );
	// x <= rimHalf( z ) - 0.56 on both sides ( a straight line in the plan )
	const k = ( 1.9 - 3.1 ) / 16.4, c0 = 3.1 + k * 9 - 0.56; // x <= c0 + k z
	q = clip2( q, - 1, k, - c0 );
	q = clip2( q, 1, k, - c0 );
	return q;

} )();
export const LEDGE_POLY = upperSectionY( LEDGE_Y );
export const CENTRE = [ ...centroid2( PLAN ), ];

export const planBounds = () => {

	const zs = PLAN.map( ( p ) => p[ 1 ] );
	return { zMin: Math.min( ...zs ), zMax: Math.max( ...zs ) };

};

// is a hull-frame point inside the cabin cavity ( with a margin ) ?
export function inCavity( p, tol = 0 ) {

	if ( p.y < FLOOR_Y - tol ) return false;
	if ( p.y <= LEDGE_Y ) return pointInConvex2( PLAN, p.x, p.z, tol );
	for ( const pl of UPPER ) if ( pl.n.dot( p ) > pl.d + tol ) return false;
	return true;

}

export function pointInConvex2( poly, x, z, tol = 0 ) {

	const ccw = area2( poly ) > 0;
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		let nx = b[ 1 ] - a[ 1 ], nz = - ( b[ 0 ] - a[ 0 ] );
		if ( ! ccw ) { nx = - nx; nz = - nz; }
		const l = Math.hypot( nx, nz );
		if ( ( nx * ( x - a[ 0 ] ) + nz * ( z - a[ 1 ] ) ) / l > tol ) return false;

	}

	return true;

}

// the cabin's cross-section at z = c as a closed polygon [ x, y ] ( counter-clockwise ): the lower walls, the ledge step, the dome
export function crossSection( c ) {

	let poly = [ [ - 9, LEDGE_Y ], [ 9, LEDGE_Y ], [ 9, 6 ], [ - 9, 6 ] ];
	for ( const p of UPPER ) {

		if ( p.tag === 'ledge' || p.tag === 'aft' ) continue;
		poly = clip2( poly, - p.n.x, - p.n.y, - ( p.d - p.n.z * c ) );

	}

	if ( poly.length < 3 ) return poly;
	// the plan half width at z = c
	let lo = Infinity, hi = - Infinity;
	for ( let i = 0; i < PLAN.length; i ++ ) {

		const a = PLAN[ i ], b = PLAN[ ( i + 1 ) % PLAN.length ];
		if ( ( a[ 1 ] - c ) * ( b[ 1 ] - c ) > 0 || a[ 1 ] === b[ 1 ] ) continue;
		const x = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * ( c - a[ 1 ] ) / ( b[ 1 ] - a[ 1 ] );
		lo = Math.min( lo, x ); hi = Math.max( hi, x );

	}

	// ledge-level corners of the dome section: the points with y = LEDGE_Y
	const base = poly.filter( ( p ) => Math.abs( p[ 1 ] - LEDGE_Y ) < 1e-6 ).sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
	const xl = base.length ? base[ 0 ][ 0 ] : lo, xr = base.length ? base[ base.length - 1 ][ 0 ] : hi;
	// order the dome polygon counter-clockwise starting after the right base corner
	const ccw = area2( poly ) > 0 ? poly : poly.slice().reverse();
	const k = ccw.findIndex( ( p ) => Math.abs( p[ 1 ] - LEDGE_Y ) < 1e-6 && Math.abs( p[ 0 ] - xr ) < 1e-6 );
	const rot = ccw.slice( k ).concat( ccw.slice( 0, k ) ); // starts at the right base corner, runs up and over, ends at the left
	const out = [ [ lo, FLOOR_Y ], [ hi, FLOOR_Y ], [ hi, LEDGE_Y ] ];
	if ( xr > hi + 1e-6 ) out.push( [ xr, LEDGE_Y ] ); else rot[ 0 ] = [ hi, LEDGE_Y ];
	for ( let i = 1; i < rot.length; i ++ ) out.push( rot[ i ] );
	const last = out[ out.length - 1 ];
	if ( xl < lo - 1e-6 ) { /* the ledge step on the left */ }
	if ( Math.abs( last[ 0 ] - lo ) > 1e-6 || Math.abs( last[ 1 ] - LEDGE_Y ) > 1e-6 ) out.push( [ lo, LEDGE_Y ] );
	return out;

}

void clipConvex; void insetConvex;
