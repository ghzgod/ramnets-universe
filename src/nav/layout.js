// Where things are on screen, for the HUD that has to keep clear of them.
//
//   hullRect( project, ship, out )   the craft's hull as a screen rect [ x0, y0, x1, y1 ] ( CSS px ), or null when it is behind the camera
//   legendRect( ui )                 the keys legend's rect, or null when it is not shown
import { Vector3 } from '../engine/math/index.js';
import { SHIP_SCALE } from '../ship/Ship.js';

// the hull's bounding box in hull axes ( metres, x starboard, y up, forward -z ), tight on what is drawn: the nose to just short of the
// stern, the wing tips, the keel to the cabin roof. Checked against the rendered silhouette at 1280x720 and 390x844.
const HULL = { hw: 3.7, y0: - 1, y1: 0.6, z0: - 9, z1: 6 };
const PAD = 8; // px of margin on the projected box
const _v = new Vector3(), _q = [ 0, 0, 0 ];

export function hullRect( project, ship, out = [ 0, 0, 0, 0 ] ) {

	const off = ship.hull.position;
	let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
	for ( const x of [ - HULL.hw, HULL.hw ] ) for ( const y of [ HULL.y0, HULL.y1 ] ) for ( const z of [ HULL.z0, HULL.z1 ] ) {

		_v.set( x + off.x, y + off.y, z + off.z ).applyQuaternion( ship.quaternion ).multiplyScalar( SHIP_SCALE ).add( ship.position );
		if ( ! project( _v.x, _v.y, _v.z, _q ) ) return null;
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
