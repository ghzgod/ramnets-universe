import { Vector3 } from '../engine/index.js';
import { V3, clip2, clipConvex, insetConvex, area2, centroid2 } from './mesher.js';
import { FACETS, CROWNS, WALL } from './shell.js';

// The 18 panes of the dome, as polygons on the OUTER plane of the facet or crown triangle they sit in ( hull frame ).
//   front facet           4 panes, two each side of a 0.14 m centre spine
//   each front side facet 2 panes
//   each side facet       3 triangles ( apex up, down, up ) on the forward half
//   crown                 4 irregular quads forward of the centre, two each side of the spine
// Every pane is inset 0.1 m from its facet edge, with 0.12 m mullions between panes.

const MULL = 0.06; // half a mullion

// the 2D frame of a facet: origin at the first base corner, e1 along the base, e2 up the slope
function frameOf( q ) {

	const [ a, b, , d ] = q;
	const e1 = b.clone().sub( a ).normalize();
	const up = d.clone().sub( a );
	const e2 = up.addScaledVector( e1, - up.dot( e1 ) ).normalize();
	return { o: a, e1, e2, to2: ( p ) => [ p.clone().sub( a ).dot( e1 ), p.clone().sub( a ).dot( e2 ) ], to3: ( p ) => a.clone().addScaledVector( e1, p[ 0 ] ).addScaledVector( e2, p[ 1 ] ) };

}

const shrink = ( poly ) => insetConvex( poly, MULL );

function frontPanes( R, fr ) {

	const xs = R.map( ( p ) => p[ 0 ] ), ys = R.map( ( p ) => p[ 1 ] );
	const mid = ( Math.min( ...xs ) + Math.max( ...xs ) ) / 2, vm = ( Math.min( ...ys ) + Math.max( ...ys ) ) / 2;
	const out = [];
	for ( const side of [ - 1, 1 ] ) {

		const half = clip2( R, side, 0, side * mid + 0.01 ); // the half on one side of the spine
		for ( const up of [ - 1, 1 ] ) out.push( shrink( clip2( half, 0, up, up * vm ) ) );

	}

	void fr;
	return out;

}

function halves( R ) {

	const vs = R.map( ( p ) => p[ 1 ] ), vm = ( Math.min( ...vs ) + Math.max( ...vs ) ) / 2;
	return [ - 1, 1 ].map( ( up ) => shrink( clip2( R, 0, up, up * vm ) ) );

}

function triangles( R, fr, zOf ) {

	// the forward half of the region: cut by the line joining the mid points of its bottom and top edges
	const vs = R.map( ( p ) => p[ 1 ] ), v0 = Math.min( ...vs ), v1 = Math.max( ...vs );
	const bot = R.filter( ( p ) => p[ 1 ] < v0 + 1e-6 ), top = R.filter( ( p ) => p[ 1 ] > v1 - 1e-6 );
	const mb = [ ( bot[ 0 ][ 0 ] + bot[ bot.length - 1 ][ 0 ] ) / 2, v0 ], mt = [ ( top[ 0 ][ 0 ] + top[ top.length - 1 ][ 0 ] ) / 2, v1 ];
	const dx = mt[ 0 ] - mb[ 0 ], dy = mt[ 1 ] - mb[ 1 ];
	let best = null;
	for ( const s of [ - 1, 1 ] ) {

		const nx = s * dy, ny = - s * dx;
		const half = clip2( R, nx, ny, nx * mb[ 0 ] + ny * mb[ 1 ] );
		if ( half.length < 3 ) continue;
		const zc = zOf( centroid2( half ) );
		if ( ! best || zc < best.z ) best = { half, z: zc };

	}

	const H = best.half;
	const hv = H.map( ( p ) => p[ 1 ] ), h0 = Math.min( ...hv ), h1 = Math.max( ...hv );
	const bp = H.filter( ( p ) => p[ 1 ] < h0 + 1e-6 ).sort( ( a, b ) => a[ 0 ] - b[ 0 ] ), tp = H.filter( ( p ) => p[ 1 ] > h1 - 1e-6 ).sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
	const b0 = bp[ 0 ], b1 = bp[ bp.length - 1 ], t0 = tp[ 0 ], t1 = tp[ tp.length - 1 ];
	const lp = ( a, b, t ) => [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ];
	const bm = lp( b0, b1, 0.5 ), ta = lp( t0, t1, 1 / 3 ), tb = lp( t0, t1, 2 / 3 );
	void fr;
	return [ [ b0, bm, ta ], [ ta, tb, bm ], [ bm, b1, tb ] ].map( ( t ) => shrink( t ) );

}

// crown windows in ( x, z ) on the first crown triangle ( the front one ), left side, mirrored for the right
const CROWN_LEFT = [
	[ [ - 0.12, - 2.0 ], [ - 0.5, - 2.0 ], [ - 0.4, - 1.5 ], [ - 0.12, - 1.4 ] ],
	[ [ - 0.12, - 1.22 ], [ - 0.34, - 1.28 ], [ - 0.19, - 0.62 ], [ - 0.12, - 0.6 ] ],
];

function buildPanes() {

	const panes = [];
	for ( const f of FACETS ) {

		const fr = frameOf( f.quad );
		const poly2 = f.quad.map( fr.to2 );
		const R = insetConvex( poly2, 0.1 - MULL );
		let list = [];
		if ( f.i === 0 ) list = frontPanes( R, fr );
		else if ( f.i === 1 || f.i === 9 ) list = halves( R );
		else if ( f.i === 2 || f.i === 8 ) list = triangles( R, fr, ( c ) => fr.to3( c ).z );
		for ( const p of list ) panes.push( { kind: 'facet', idx: f.i, n: f.n, poly: p.map( ( q ) => fr.to3( q ) ) } );

	}

	// crown
	const c0 = CROWNS[ 0 ];
	const [ a, b, pk ] = c0.tri;
	const y = ( x, z ) => ( c0.d - c0.n.x * x - c0.n.z * z ) / c0.n.y;
	const tri2 = [ a, b, pk ].map( ( p ) => [ p.x, p.z ] );
	const room = insetConvex( tri2, 0.1 );
	const all = [ ...CROWN_LEFT, ...CROWN_LEFT.map( ( w ) => w.map( ( p ) => [ - p[ 0 ], p[ 1 ] ] ).reverse() ) ];
	for ( const w of all ) {

		const q = clipConvex( w, room );
		if ( q.length < 3 || Math.abs( area2( q ) ) < 1e-4 ) continue;
		panes.push( { kind: 'crown', idx: 0, n: c0.n, poly: q.map( ( p ) => V3( p[ 0 ], y( p[ 0 ], p[ 1 ] ), p[ 1 ] ) ) } );

	}

	return panes;

}

export const PANES = buildPanes();
export const pane = ( p, t ) => p.poly.map( ( q ) => q.clone().addScaledVector( p.n, - t ) ); // the polygon t metres under the outer plane
export const INNER = ( p ) => pane( p, WALL );
export const MID_PLANE = ( p ) => pane( p, WALL / 2 );
void Vector3;
