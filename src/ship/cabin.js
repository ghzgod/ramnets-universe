import { RoundedBoxGeometry, CylinderGeometry } from '../engine/index.js';
import { Mesher, V3, clean, faceWithHoles, diff2, layPlan, xRangeAt, centroid2, clipConvex } from './mesher.js';
import {
	PLAN, LEDGE_POLY, UPPER_FACES, UPPER, CROWNS, FLOOR_Y, LEDGE_Y, AFT_Z, WALL, crossSection,
} from './shell.js';
import { PANES } from './windows.js';
import { HATCH, innerHole } from './hull.js';
import { SEAT_Z } from './seat.js';

// The cabin inside the hull: the inner skin ( floor, walls, ledge, dome ceiling ), the bulkheads, the docking tunnel,
// the furniture, and the lamps. Hull frame, metres. Meshers by material: panel ( painted panels ), quilt ( padded wall
// and cushions ), seat ( vertex colour variants ), lights ( warm strips ), cool ( cool lamps, pod lids ), lamps ( amber ).

export const PLATFORM_Y = - 0.45, STEP_Z = - 1.4;
export const BULK_Z = 2.6;
const DOOR_W = 0.9, DOOR_H = 1.8;
const WARM = [ 1.0, 0.86, 0.68 ], COOL = [ 0.45, 0.62, 1.0 ], AMBER = [ 1.0, 0.62, 0.2 ];
const planCentre = V3( ...( () => { const c = centroid2( PLAN ); return [ c[ 0 ], 0, c[ 1 ] ]; } )() );

const planX = ( z ) => xRangeAt( PLAN, z )[ 1 ];
const IN = ( y = 0 ) => ( { toward: planCentre.clone().setY( y ) } );

// a vertical-walled solid on a plan polygon ( [ x, z ] list ), outward faces
function prism( m, poly, y0, y1 ) {

	const c = centroid2( poly ), inside = V3( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ] );
	m.poly( poly.map( ( p ) => V3( p[ 0 ], y1, p[ 1 ] ) ), inside );
	m.poly( poly.map( ( p ) => V3( p[ 0 ], y0, p[ 1 ] ) ), inside );
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		m.quad( V3( a[ 0 ], y0, a[ 1 ] ), V3( b[ 0 ], y0, b[ 1 ] ), V3( b[ 0 ], y1, b[ 1 ] ), V3( a[ 0 ], y1, a[ 1 ] ), inside, 0.8 );

	}

}

// the warm crown strips ( on crown triangles beside the ridge ), and the lamp list the cabin materials light themselves from
const STRIP_TRIS = [ 2, 3, 4, 6, 7, 8 ];
const WARM_L = ( x ) => ( { a: [ x, 1.05, - 0.6 ], b: [ x, 1.05, 3.6 ], col: WARM, k: 2.2 } );
export const CABIN_LIGHTS = [
	WARM_L( - 0.8 ), WARM_L( 0.8 ),
	{ a: [ - 0.5, 1.1, - 0.5 ], b: [ 0.5, 1.1, - 0.5 ], col: WARM, k: 1.6 },
	{ a: [ - 0.9, - 0.36, - 4.3 ], b: [ 0.9, - 0.36, - 4.3 ], col: COOL, k: 0.45 },
	{ a: [ - 1.38, 0.0, 1.0 ], b: [ - 1.38, 0.0, 2.5 ], col: COOL, k: 1.0 },
	{ a: [ 1.38, 0.0, 1.0 ], b: [ 1.38, 0.0, 2.5 ], col: COOL, k: 1.0 },
	{ a: [ - 0.85, 0.05, 5.6 ], b: [ - 0.85, 0.05, 5.6 ], col: AMBER, k: 1.4, glow: true },
];

// ---------------------------------------------------------------------------------------------- walking

const hb = ( floorY, x0, z0, x1, z1 ) => ( { floor: floorY, x0, z0, x1, z1 } );
export const WALK_AREAS = [
	hb( PLATFORM_Y, - 1.05, - 4.28, 1.05, STEP_Z ), // cockpit platform
	hb( FLOOR_Y, - 0.85, STEP_Z, 0.85, BULK_Z - 0.1 ), // mid cabin
	hb( FLOOR_Y, - 0.35, BULK_Z - 0.1, 0.35, BULK_Z + 0.15 ), // the doorway
	hb( FLOOR_Y, - 0.9, BULK_Z + 0.15, 0.9, 4.4 ), // airlock
];
// the cabin's ceiling height over a hull-frame ( x, z ): the lowest facet or crown plane
export function ceilingAt( x, z ) {

	let y = Infinity;
	for ( const p of UPPER ) if ( p.n.y > 1e-3 && p.tag !== 'ledge' ) y = Math.min( y, ( p.d - p.n.x * x - p.n.z * z ) / p.n.y );
	return y;

}

// ---------------------------------------------------------------------------------------------- the build

export function buildCabin( outer ) {

	const panel = new Mesher(), frame = new Mesher(), lid = new Mesher(), quilt = new Mesher(), seat = new Mesher(), lights = new Mesher(), cool = new Mesher(), lamps = new Mesher();

	// ---- the dome: inner facets and crown, with the window openings
	UPPER_FACES.forEach( ( poly, k ) => {

		const pl = UPPER[ k ];
		if ( ! poly || ( pl.tag !== 'facet' && pl.tag !== 'crown' ) ) return;
		const n = pl.n.clone().negate();
		const panes = PANES.filter( ( p ) => ( pl.tag === 'facet' ? p.kind === 'facet' : p.kind === 'crown' ) && p.idx === pl.i );
		if ( panes.length ) faceWithHoles( frame, poly, panes.map( ( p ) => innerHole( p ).reverse() ), n );
		else frame.poly( poly, { n } );

	} );
	for ( const k of [ 'p', 'n' ] ) frame[ k ].push( ...outer.revealIn[ k ] );

	// ---- the ledge ( the shelf where the dome meets the lower walls ), the lower walls, the floor
	for ( const piece of diff2( LEDGE_POLY, PLAN ) ) layPlan( panel, piece, () => LEDGE_Y, { n: V3( 0, 1, 0 ) }, 1.5 );
	for ( let i = 0; i < PLAN.length; i ++ ) {

		const a = PLAN[ i ], b = PLAN[ ( i + 1 ) % PLAN.length ];
		if ( Math.abs( a[ 1 ] - AFT_Z ) < 1e-6 && Math.abs( b[ 1 ] - AFT_Z ) < 1e-6 ) continue;
		quilt.quad( V3( a[ 0 ], FLOOR_Y, a[ 1 ] ), V3( b[ 0 ], FLOOR_Y, b[ 1 ] ), V3( b[ 0 ], LEDGE_Y, b[ 1 ] ), V3( a[ 0 ], LEDGE_Y, a[ 1 ] ), IN( 0 ), 0.8 );

	}

	layPlan( panel, PLAN, () => FLOOR_Y, { n: V3( 0, 1, 0 ) }, 0.8 );

	// ---- the aft bulkhead ( with the hatch ) and the mid bulkhead ( with the doorway )
	const bulkhead = ( z, notch, normal, m ) => {

		const sec = crossSection( z ).map( ( p ) => [ p[ 0 ], p[ 1 ] ] );
		const contour = [];
		// the bottom edge is the first two points ( left, right ): insert the notch between them
		contour.push( V3( sec[ 0 ][ 0 ], sec[ 0 ][ 1 ], z ) );
		for ( const p of notch ) contour.push( V3( p[ 0 ], p[ 1 ], z ) );
		for ( let i = 1; i < sec.length; i ++ ) contour.push( V3( sec[ i ][ 0 ], sec[ i ][ 1 ], z ) );
		// crossSection runs [ left, right, ... ]: the notch goes left to right
		faceWithHoles( m, contour, [], normal );

	};

	{

		// the hatch: a circle segment above the floor line
		const r = HATCH.r, cy = HATCH.y, hx = Math.sqrt( r * r - ( cy - FLOOR_Y ) * ( cy - FLOOR_Y ) );
		const a0 = Math.atan2( FLOOR_Y - cy, - hx ), a1 = Math.atan2( FLOOR_Y - cy, hx ); // left ( 235 deg ) and right ( -55 deg )
		const notch = [];
		const start = a0 < 0 ? a0 + Math.PI * 2 : a0, end = a1; // sweep from the left bottom, over the top, to the right bottom
		for ( let i = 0; i <= 24; i ++ ) { const a = start + ( end - start ) * i / 24; notch.push( [ r * Math.cos( a ), cy + r * Math.sin( a ) ] ); }
		bulkhead( AFT_Z, notch, V3( 0, 0, - 1 ), quilt );

		// the ring round the hatch, the open leaf, the tunnel wall
		const ring = [];
		const ringPts = ( rr, rev ) => { const o = []; for ( let i = 0; i < 28; i ++ ) { const a = ( rev ? - 1 : 1 ) * i / 28 * Math.PI * 2; o.push( V3( HATCH.x + rr * Math.cos( a ), cy + rr * Math.sin( a ), AFT_Z - 0.05 ) ); } return o; };
		faceWithHoles( panel, ringPts( r + 0.14 ), [ ringPts( r, true ) ], V3( 0, 0, - 1 ) );
		for ( let i = 0; i < 28; i ++ ) {

			const a0r = i / 28 * Math.PI * 2, a1r = ( i + 1 ) / 28 * Math.PI * 2;
			const p = ( rr, a, z ) => V3( HATCH.x + rr * Math.cos( a ), cy + rr * Math.sin( a ), z );
			panel.quad( p( r + 0.14, a0r, AFT_Z - 0.05 ), p( r + 0.14, a1r, AFT_Z - 0.05 ), p( r + 0.14, a1r, AFT_Z ), p( r + 0.14, a0r, AFT_Z ), { toward: V3( 0, 0.1, 4 ) }, 9 );
			// the tunnel wall: inside faces
			const ax = V3( HATCH.x, cy, ( AFT_Z + 7.4 ) / 2 );
			panel.quad( p( r, a0r, AFT_Z ), p( r, a1r, AFT_Z ), p( r, a1r, 7.4 ), p( r, a0r, 7.4 ), { toward: ax }, 0.45 );

		}

		// the tunnel liner: six raised rings, and a cool-white lamp ring just aft of the inner hatch
		const band = ( m, z, r0, r1, w ) => {

			for ( let i = 0; i < 28; i ++ ) {

				const a0 = i / 28 * Math.PI * 2, a1 = ( i + 1 ) / 28 * Math.PI * 2;
				const q = ( rr, a, zz ) => V3( HATCH.x + rr * Math.cos( a ), cy + rr * Math.sin( a ), zz );
				const axis = V3( HATCH.x, cy, z );
				m.quad( q( r0, a0, z - w ), q( r0, a1, z - w ), q( r0, a1, z + w ), q( r0, a0, z + w ), { toward: axis }, 9 );
				m.quad( q( r0, a0, z - w ), q( r0, a1, z - w ), q( r1, a1, z - w ), q( r1, a0, z - w ), { n: V3( 0, 0, - 1 ) }, 9 );
				m.quad( q( r0, a0, z + w ), q( r0, a1, z + w ), q( r1, a1, z + w ), q( r1, a0, z + w ), { n: V3( 0, 0, 1 ) }, 9 );

			}

		};

		for ( let k = 0; k < 6; k ++ ) band( frame, AFT_Z + 0.55 + k * 0.26, 0.5, 0.55, 0.035 );
		band( cool, AFT_Z + 0.25, 0.52, 0.55, 0.02 );
		for ( const k of [ 'p', 'n' ] ) panel[ k ].push( ...outer.inner[ k ] ); // the hatch door seen from the tunnel
		const leaf = clean( new CylinderGeometry( 0.5, 0.5, 0.05, 24 ).rotateZ( Math.PI / 2 ).translate( 0.78, cy, AFT_Z - 0.62 ) );
		panel.addGeometry( leaf, { toward: V3( 0.78, cy, AFT_Z - 0.62 ) } );
		void ring;
		lamps.box( V3( - 0.85, 0.05, AFT_Z - 0.012 ), 0.07, 0.04, 0.008 );

		// the mid bulkhead
		const dn = [ [ - DOOR_W / 2, FLOOR_Y ], [ - DOOR_W / 2, FLOOR_Y + DOOR_H ], [ DOOR_W / 2, FLOOR_Y + DOOR_H ], [ DOOR_W / 2, FLOOR_Y ] ];
		bulkhead( BULK_Z, dn, V3( 0, 0, - 1 ), quilt );
		bulkhead( BULK_Z, dn, V3( 0, 0, 1 ), quilt );
		// the doorway reveal
		const dz0 = BULK_Z - 0.03, dz1 = BULK_Z + 0.03, h = FLOOR_Y + DOOR_H;
		panel.quad( V3( - DOOR_W / 2, FLOOR_Y, dz0 ), V3( - DOOR_W / 2, h, dz0 ), V3( - DOOR_W / 2, h, dz1 ), V3( - DOOR_W / 2, FLOOR_Y, dz1 ), { n: V3( 1, 0, 0 ) }, 9 );
		panel.quad( V3( DOOR_W / 2, FLOOR_Y, dz0 ), V3( DOOR_W / 2, h, dz0 ), V3( DOOR_W / 2, h, dz1 ), V3( DOOR_W / 2, FLOOR_Y, dz1 ), { n: V3( - 1, 0, 0 ) }, 9 );
		panel.quad( V3( - DOOR_W / 2, h, dz0 ), V3( DOOR_W / 2, h, dz0 ), V3( DOOR_W / 2, h, dz1 ), V3( - DOOR_W / 2, h, dz1 ), { n: V3( 0, - 1, 0 ) }, 9 );
		for ( const sx of [ - 1, 1 ] ) panel.box( V3( sx * ( DOOR_W / 2 + 0.04 ), ( FLOOR_Y + h ) / 2, BULK_Z - 0.04 ), 0.04, DOOR_H / 2, 0.015 );
		panel.box( V3( 0, h + 0.04, BULK_Z - 0.04 ), DOOR_W / 2 + 0.08, 0.04, 0.015 );

	}

	// ---- the cockpit platform and its step
	{

		const rectP = [ [ - 3, - 5 ], [ 3, - 5 ], [ 3, STEP_Z ], [ - 3, STEP_Z ] ];
		const plat = clipConvex( rectP, PLAN );
		layPlan( panel, plat, () => PLATFORM_Y, { n: V3( 0, 1, 0 ) }, 1.2 );
		const xr = xRangeAt( plat, STEP_Z - 1e-4 );
		panel.quad( V3( xr[ 0 ], FLOOR_Y, STEP_Z ), V3( xr[ 1 ], FLOOR_Y, STEP_Z ), V3( xr[ 1 ], PLATFORM_Y, STEP_Z ), V3( xr[ 0 ], PLATFORM_Y, STEP_Z ), { n: V3( 0, 0, 1 ) }, 0.8 );
		cool.box( V3( 0, PLATFORM_Y + 0.004, STEP_Z + 0.02 ), ( xr[ 1 ] - xr[ 0 ] ) / 2 - 0.05, 0.004, 0.012 ); // the step edge strip
		cool.box( V3( 0, - 0.36, - 4.3 ), 0.9, 0.008, 0.02 ); // the footwell strip

	}

	// ---- seats: two rows of two on the platform
	{

		const zs = [ SEAT_Z, SEAT_Z + 0.95 ];
		zs.forEach( ( z0, row ) => {

			for ( const sx of [ - 0.6, 0.6 ] ) {

				const pilot = row === 0 && sx < 0;
				seat.box( V3( sx, PLATFORM_Y + 0.17, z0 ), 0.07, 0.17, 0.07 ); // pedestal
				if ( ! pilot ) seat.box( V3( sx, 0.05, z0 ), 0.27, 0.07, 0.28 ); // cushion ( the pilot's is the dash seat )
				seat.box( V3( sx, 0.47, z0 + 0.3 ), 0.27, 0.43, 0.05 ); // back
				seat.box( V3( sx, 0.83, z0 + 0.3 ), 0.15, 0.09, 0.05 ); // headrest
				for ( const a of [ - 1, 1 ] ) if ( ! ( pilot && a < 0 ) ) seat.box( V3( sx + a * 0.3, 0.09, z0 - 0.02 ), 0.03, 0.025, 0.24 ); // armrests

			}

		} );

	}

	// ---- mid cabin: benches along both walls with lockers over them, two sleep pods
	for ( const sx of [ - 1, 1 ] ) {

		const xw = planX( 0 );
		panel.box( V3( sx * ( xw - 0.22 ), - 0.56, - 0.2 ), 0.22, 0.19, 1.0 ); // bench base
		quilt.box( V3( sx * ( xw - 0.24 ), - 0.33, - 0.2 ), 0.24, 0.03, 1.0 ); // seat pad
		quilt.box( V3( sx * ( xw - 0.04 ), - 0.15, - 0.2 ), 0.04, 0.15, 0.95 ); // back pad
		for ( let k = 0; k < 3; k ++ ) {

			const z = - 1.1 + k * 0.62;
			panel.box( V3( sx * ( xw - 0.15 ), 0.12, z + 0.26 ), 0.15, 0.13, 0.28 ); // locker, up to the ledge
			lamps.box( V3( sx * ( xw - 0.3 ), 0.05, z + 0.26 ), 0.004, 0.012, 0.1 );

		}

		const podX = sx * 1.38;
		panel.addGeometry( clean( new RoundedBoxGeometry( 0.6, 0.7, 1.66, 3, 0.07 ).translate( podX, - 0.4, 1.75 ) ), { toward: V3( podX, - 0.4, 1.75 ) } );
		lid.box( V3( podX, - 0.04, 1.75 ), 0.27, 0.012, 0.78 );

	}

	// ---- airlock: suit lockers along both walls
	for ( const sx of [ - 1, 1 ] ) {

		const z0 = BULK_Z + 0.3, z1 = 4.5, k = 0.01;
		const poly = [ [ sx * ( planX( z0 ) - k ), z0 ], [ sx * ( planX( z1 ) - k ), z1 ], [ sx * ( planX( z1 ) - 0.29 ), z1 ], [ sx * ( planX( z0 ) - 0.29 ), z0 ] ];
		prism( panel, poly, FLOOR_Y, 0.1 );
		for ( let i = 0; i < 4; i ++ ) lamps.box( V3( sx * ( planX( z0 + 0.3 + i * 0.4 ) - 0.295 ), 0.0, z0 + 0.3 + i * 0.4 ), 0.004, 0.012, 0.07 );

	}

	for ( const i of STRIP_TRIS ) {

		const c = CROWNS[ i ], [ a, b, pk ] = c.tri, off = c.n.clone().multiplyScalar( - ( WALL + 0.012 ) );
		const f = ( p, t ) => p.clone().lerp( pk, t ).add( off );
		lights.quad( f( a, 0.04 ), f( b, 0.04 ), f( b, 0.11 ), f( a, 0.11 ), { n: c.n.clone().negate() }, 9 );

	}

	return {
		panel: panel.geometry(), frame: frame.geometry(), lid: lid.geometry(), quilt: quilt.geometry(), seat: seat.geometry( { color: [ 4, 0, 0 ] } ),
		lights: lights.geometry(), cool: cool.geometry(), lamps: lamps.geometry( { color: [ 1, 0, 0 ] } ),
	};

}
