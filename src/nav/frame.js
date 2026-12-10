// The ship's velocity as navigation reads it, and the six directions built from it. World axes throughout.
//
//   shipMotion( s, field, out )  out = { dir, speed, rel, dist, frame, pos, T }: the velocity direction and speed against the ZAMO
//                                 there, or against the planet inside its frame; rel is the position relative to the frame centre
//                                 ( the hole at the origin, or the planet ), frame the body index or -1
//   orbitBasis( dir, rel, out )  out = { pro, nrm, rad }: prograde, normal ( rel x velocity, the orbit's angular momentum ) and
//                                 radial out, an orthonormal right-handed triple
import * as K from '../physics/kerrCPU.js';
import { pointToOut, jacobianToOut, uFromState, mulMV, dot4, zamoU } from '../flight/charts.js';
import { buildTetrad } from '../flight/tetrad.js';

const sp = K.shipParams, op = K.cpuParams;
const WORLD = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
const _v = [ 0, 0, 0 ], _pv = [ 0, 0, 0 ];

export const makeMotion = () => ( { dir: [ 0, 0, 1 ], speed: 0, rel: [ 0, 0, 0 ], dist: 0, frame: - 1, pos: [ 0, 0, 0 ], T: 0 } );

export const cross3 = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
export const dot3 = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
export const unit3 = ( a, fallback = [ 0, 1, 0 ] ) => {

	const l = Math.hypot( a[ 0 ], a[ 1 ], a[ 2 ] );
	return l > 1e-12 ? [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ] : fallback.slice();

};

// timeOffset: world time minus the state's outgoing-chart time ( ShipFlight.timeOffset )
export function shipMotion( s, field, timeOffset, out = makeMotion() ) {

	const o = pointToOut( s.t, s.P, sp );
	const T = o.t + timeOffset;
	const pos = K.fromKS( o.P );
	field.pull( T, pos );
	const uOut = mulMV( jacobianToOut( s.P, sp ), uFromState( s.P, s.p, s.pt, sp ) );
	out.T = T;
	out.pos[ 0 ] = pos[ 0 ]; out.pos[ 1 ] = pos[ 1 ]; out.pos[ 2 ] = pos[ 2 ];
	out.frame = field.frame;
	out.rel[ 0 ] = field.rel[ 0 ]; out.rel[ 1 ] = field.rel[ 1 ]; out.rel[ 2 ] = field.rel[ 2 ];
	out.dist = field.dist;
	if ( field.frame < 0 ) out.dist = Math.hypot( pos[ 0 ], pos[ 1 ], pos[ 2 ] );

	let v;
	if ( field.frame >= 0 ) {

		// inside a frame: coordinate velocity minus the planet's
		const w = K.fromKS( [ uOut[ 1 ] / uOut[ 0 ], uOut[ 2 ] / uOut[ 0 ], uOut[ 3 ] / uOut[ 0 ] ] );
		field.velocity( field.frame, T, _pv );
		v = [ w[ 0 ] - _pv[ 0 ], w[ 1 ] - _pv[ 1 ], w[ 2 ] - _pv[ 2 ] ];
		out.speed = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );

	} else {

		// the ZAMO's frame: legs along the world axes, the velocity the spatial part of u in them
		const g = K.metric( o.P, op );
		const uz = zamoU( o.P, op );
		const t = buildTetrad( o.P, uz, WORLD, op );
		const gam = - dot4( g, uOut, uz );
		v = [ dot4( g, uOut, t.e1 ), dot4( g, uOut, t.e2 ), dot4( g, uOut, t.e3 ) ];
		out.speed = gam > 1 ? Math.sqrt( 1 - 1 / ( gam * gam ) ) : 0;

	}

	const d = unit3( v, out.dir );
	out.dir[ 0 ] = d[ 0 ]; out.dir[ 1 ] = d[ 1 ]; out.dir[ 2 ] = d[ 2 ];
	return out;

}

export function orbitBasis( dir, rel, out = { pro: [ 0, 0, 1 ], nrm: [ 0, 1, 0 ], rad: [ 1, 0, 0 ] } ) {

	const pro = unit3( dir );
	let n = cross3( rel, pro );
	if ( Math.hypot( n[ 0 ], n[ 1 ], n[ 2 ] ) < 1e-6 * Math.max( 1, Math.hypot( rel[ 0 ], rel[ 1 ], rel[ 2 ] ) ) ) n = cross3( [ 0, 1, 0 ], pro ); // a radial path: any normal
	if ( Math.hypot( n[ 0 ], n[ 1 ], n[ 2 ] ) < 1e-6 ) n = cross3( [ 1, 0, 0 ], pro );
	n = unit3( n );
	out.pro = pro; out.nrm = n; out.rad = unit3( cross3( pro, n ) );
	return out;

}
