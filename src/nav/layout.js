// Where things are on screen, for the HUD that has to keep clear of them.
//
//   hullRect( project, ship, out )   the craft's hull as a screen rect [ x0, y0, x1, y1 ] ( CSS px ), or null when it is behind the camera
//   legendRect( ui )                 the keys legend's rect, or null when it is not shown
import { Vector3 } from '../engine/math/index.js';
import { SHIP_SCALE } from '../ship/Ship.js';
import { SHIP_CONSTANTS } from '../ship/shipConstants.js';

// the hull in hull axes ( metres, x starboard, y up, nose -z, stern and nozzles +z ): the lofted plan from the one constants file
// ( HULL: a half-width at each station along z ), so the box follows the wings and not a tight cuboid, from the keel to the cabin roof.
// Projecting the stations is exact for a piecewise-linear loft, and the stern station is the one nearest the chase camera.
const STATIONS = SHIP_CONSTANTS.HULL;
const KEEL = 0, ROOF = 2.3; // y is up from the belly plane ( tools/ranger/shape.py ): the keel is the plane, the cabin roof is just over 2 m
const MIN_W = 0.01; // the chase camera sits about 0.02 units from the stern, inside the default 0.05 cut the nav lines use ( the near plane is 0.01 aboard )
const PAD = 8; // px of margin on the projected box
const _v = new Vector3(), _q = [ 0, 0, 0 ];

export function hullRect( project, ship, out = [ 0, 0, 0, 0 ] ) {

	const off = ship.hull.position;
	let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
	for ( const st of STATIONS ) for ( const x of [ - st.w, st.w ] ) for ( const y of [ KEEL, ROOF ] ) {

		_v.set( x + off.x, y + off.y, st.z + off.z ).applyQuaternion( ship.quaternion ).multiplyScalar( SHIP_SCALE ).add( ship.position );
		if ( ! project( _v.x, _v.y, _v.z, _q, MIN_W ) ) return null;
		x0 = Math.min( x0, _q[ 0 ] ); y0 = Math.min( y0, _q[ 1 ] ); x1 = Math.max( x1, _q[ 0 ] ); y1 = Math.max( y1, _q[ 1 ] );

	}

	out[ 0 ] = x0 - PAD; out[ 1 ] = y0 - PAD; out[ 2 ] = x1 + PAD; out[ 3 ] = y1 + PAD;
	return out;

}

export function legendRect( ui, out = [ 0, 0, 0, 0 ] ) {

	const b = ui.$.hotkeys.getBoundingClientRect();
	if ( b.width < 1 || b.height < 1 ) return null;
	out[ 0 ] = b.left; out[ 1 ] = b.top; out[ 2 ] = b.right; out[ 3 ] = b.bottom;
	return out;

}
