import { Vector3, LatheGeometry, ConeGeometry, Vector2, BufferGeometry, Float32BufferAttribute } from '../engine/index.js';
import '../cockpit/marsPlace.js';
import { buildCockpitGeometry } from '../cockpit/CockpitBuild.js';
import { merge, clean } from './mesher.js';
import { SEAT_X, SEAT_Y, SEAT_Z } from './seat.js';
import { FOOT, inCavity } from './shell.js';
import { buildOuter, HULL, NOZZLES, EXIT_Z, THROAT_Z, STERN_HOLES, STERN_Z } from './hull.js';
import { buildCabin, CABIN_LIGHTS, WALK_AREAS, ceilingAt } from './cabin.js';

// One model: the craft's hull is a closed shell 0.1 m thick with real window, tunnel and duct openings, and the cabin is
// the inside of that same shell. Everything is built in the hull frame ( metres, +X starboard, +Y up, forward = -Z ) by
// hull.js, cabin.js and the cockpit furniture ( src/cockpit ). The ship group's origin is the pilot's eye; the hull hangs
// off a child group offset by -SEAT, so a hull coordinate minus SEAT is a ship-group coordinate.

export { HULL, NOZZLES, EXIT_Z, THROAT_Z, STERN_HOLES, CABIN_LIGHTS };
export const SEAT = new Vector3( SEAT_X, SEAT_Y, SEAT_Z );
export const COCKPIT_EYE = new Vector3( 0, 0, 0 );
export const HULL_OFFSET = SEAT.clone().negate();
export const CENTER_OFFSET = HULL_OFFSET.clone();
export const HULL_WIDE = 1; // plan texture scale ( the new plan is drawn in metres )
export const RING_P = FOOT; // the dome footprint, drawn as a ring on the deck map

// ---- RCS: two front blocks and four stern holes
let outerCache = null;
const outerOnce = () => outerCache ??= buildOuter();
export const RCS_QUADS = outerOnce().blocks.map( ( b, i ) => ( { name: i === 0 ? 'nose port' : 'nose starboard', x: b.x, y: b.y, z: b.z } ) );
STERN_HOLES.forEach( ( h, i ) => RCS_QUADS.push( { name: 'tail ' + i, x: h.x, y: h.y, z: STERN_Z, tail: true } ) );

export const RCS_THRUSTERS = [];
for ( const q of RCS_QUADS ) {

	const side = Math.sign( q.x ) || 1;
	const dirs = q.tail ? [ [ 0, 0, 1 ] ] : [ [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, - 1 ], [ side, 0, 0 ] ];
	for ( const d of dirs ) {

		const dir = new Vector3( ...d );
		const pos = new Vector3( q.x, q.y, q.z ).addScaledVector( dir, q.tail ? 0.05 : 0.3 );
		const torque = pos.clone().cross( dir.clone().negate() );
		RCS_THRUSTERS.push( { quad: q.name, dir, pos, torque } );

	}

}

// ---- what the walk controller needs ( ship group frame: the eye at the helm is the origin )
const box = ( a ) => ( {
	min: [ a.x0 - SEAT_X, a.floor - SEAT_Y, a.z0 - SEAT_Z ],
	max: [ a.x1 - SEAT_X, a.floor - SEAT_Y + 0.02, a.z1 - SEAT_Z ],
} );
export const CABIN_WALK = {
	eye: 1.65,
	seat: [ - 1.0 - SEAT_X, - 0.45 - SEAT_Y, SEAT_Z - SEAT_Z ],
	floor: - 0.75 - SEAT_Y,
	areas: WALK_AREAS.map( box ),
	// the cabin's ceiling over a hull-frame ( x, z ), for the head clamp
	ceilingAt: ( x, z ) => ceilingAt( x + SEAT_X, z + SEAT_Z ) - SEAT_Y,
};

// ---- unit plume shapes
export function plumeGeometry() {

	return clean( new ConeGeometry( 1, 1, 28, 10, true ).translate( 0, 0.5, 0 ).rotateX( Math.PI / 2 ) );

}

export function exhaustGeometry() {

	const pts = [];
	for ( let i = 0; i <= 14; i ++ ) { const t = i / 14; pts.push( new Vector2( 1 + 0.5 * t, t ) ); }
	return clean( new LatheGeometry( pts, 24 ).rotateX( Math.PI / 2 ) );

}

// unit quad ( side 2, facing +z ): the duct throat glow
export function throatGeometry() {

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( [ - 1, - 1, 0, 1, - 1, 0, 1, 1, 0, - 1, - 1, 0, 1, 1, 0, - 1, 1, 0 ], 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( [ 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1 ], 3 ) );
	g.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( 12 ), 2 ) );
	return g;

}

// ---- the one build: hull ( exterior + cabin shell ) and the eye-frame furniture, merged per material
export function buildShipGeometry() {

	const o = outerOnce(), c = buildCabin( o );
	const cockpit = buildCockpitGeometry();
	// the dash and the screens run on past the shell: drop whatever lies outside the cabin ( hull frame )
	cockpit.dash = cullOutside( cockpit.dash );
	cockpit.lamps = cullOutside( cockpit.lamps );
	cockpit.seat = cullOutside( cockpit.seat );
	return {
		hull: o.white.geometry(), tiles: o.tile.geometry(), carbon: merge( [ o.carbon.geometry(), o.revealOut.geometry() ] ), metal: o.metal.geometry(),
		duct: merge( [ o.duct.geometry(), o.throat.geometry() ] ),
		glass: o.glass.geometry(),
		lights: o.lights, cabin: c, cockpit,
		plume: plumeGeometry(), exhaust: exhaustGeometry(), throat: throatGeometry(),
	};

}

function cullOutside( g ) {

	const src = g.index ? g.toNonIndexed() : g, pos = src.attributes.position, keep = [];
	const t = new Vector3(), cen = new Vector3();
	for ( let i = 0; i < pos.count; i += 3 ) {

		cen.set( 0, 0, 0 );
		for ( let k = 0; k < 3; k ++ ) cen.add( t.fromBufferAttribute( pos, i + k ) );
		cen.multiplyScalar( 1 / 3 ).add( SEAT );
		if ( inCavity( cen, 0.02 ) ) keep.push( i );

	}

	if ( keep.length * 3 === pos.count && ! g.index ) return g;
	const out = new BufferGeometry();
	for ( const name of Object.keys( src.attributes ) ) {

		const a = src.attributes[ name ], s = a.itemSize, arr = new Float32Array( keep.length * 3 * s );
		keep.forEach( ( i, j ) => arr.set( a.array.subarray( i * s, ( i + 3 ) * s ), j * 3 * s ) );
		out.setAttribute( name, new Float32BufferAttribute( arr, s ) );

	}

	out.userData = g.userData;
	return out;

}
