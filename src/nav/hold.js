// Attitude holds. The ship's steering target ( pitch and yaw rate, rad / s ) is set from the angle between the nose and a desired world
// direction, through ShipControl's own rate limit and jet torque: a hold is a pilot with a very steady hand, not a teleport.
//
//   hold.mode            'off' | 'stability' | 'prograde' | 'retrograde' | 'normal' | 'antinormal' | 'radialin' | 'radialout' | 'maneuver'
//   hold.assist( steering, tgt, quat )       the ShipControl hook ( quat: the ship's orientation )
//   hold.desired( basis, nodeDir )           the world direction a mode points at ( null: none / stability )
import { Vector3, Quaternion } from '../engine/math/index.js';
import { RATE_LIMIT, ALPHA } from '../ship/ShipControl.js';

export const HOLDS = [
	{ id: 'stability', label: 'Stability', short: 'Stab', title: 'Stability: hold the current heading', key: 'KeyT', glyph: 'T' },
	{ id: 'prograde', label: 'Prograde', short: 'Pro', title: 'Prograde', key: 'KeyY', glyph: 'Y' },
	{ id: 'retrograde', label: 'Retrograde', short: 'Retro', title: 'Retrograde', key: 'KeyU', glyph: 'U' },
	{ id: 'normal', label: 'Normal', short: 'Norm', title: 'Normal', key: 'KeyI', glyph: 'I' },
	{ id: 'antinormal', label: 'Anti-normal', short: 'Anti', title: 'Anti-normal', key: 'KeyO', glyph: 'O' },
	{ id: 'radialin', label: 'Radial in', short: 'In', title: 'Radial in', key: 'BracketLeft', glyph: '[' },
	{ id: 'radialout', label: 'Radial out', short: 'Out', title: 'Radial out', key: 'BracketRight', glyph: ']' },
	{ id: 'maneuver', label: 'Maneuver', short: 'Node', title: 'Maneuver: point at the node, burn throttled', key: 'KeyP', glyph: 'P' },
];

const RATE_GAIN = 0.9; // 1 / s: turn rate per radian of error near the target ( overdamped against the jets' response )
const BRAKE = 0.6; // fraction of the jets' torque the approach plans to brake with: the rest is margin
const A_BRAKE = BRAKE * Math.min( ALPHA.x, ALPHA.y ); // rad / s^2
const _d = new Vector3(), _q = new Vector3(), _qi = new Quaternion();

// the world direction ( x, y, z ) in the ship's own axes ( the nose is -z, x right, y up ), written into out ( a Vector3 )
export const toShipAxes = ( quat, x, y, z, out ) => out.set( x, y, z ).applyQuaternion( _qi.copy( quat ).invert() );

export class Hold {

	constructor() {

		this.mode = 'off';
		this.target = new Vector3( 0, 0, - 1 ); // the world heading kept by stability
		this.error = 0; // rad, for the readout
		this._want = null; // world direction of the current mode, set each frame by the controller
		this._fwd = new Vector3();

	}

	set( mode ) {

		this.mode = this.mode === mode ? 'off' : mode; // the same button again releases it
		this._capture = this.mode === 'stability'; // stability keeps the heading the nose has when it is engaged

	}

	// the direction a mode wants, from the velocity basis ( orbitBasis ) and the node's burn direction
	desired( basis, nodeDir ) {

		const m = this.mode;
		if ( m === 'prograde' ) return basis.pro;
		if ( m === 'retrograde' ) return basis.pro.map( ( c ) => - c );
		if ( m === 'normal' ) return basis.nrm;
		if ( m === 'antinormal' ) return basis.nrm.map( ( c ) => - c );
		if ( m === 'radialout' ) return basis.rad;
		if ( m === 'radialin' ) return basis.rad.map( ( c ) => - c );
		if ( m === 'maneuver' ) return nodeDir;
		return null;

	}

	setWant( dir ) {

		this._want = dir;

	}

	assist( steering, tgt, quat ) {

		const f = this._fwd.set( 0, 0, - 1 ).applyQuaternion( quat );
		if ( this.mode === 'off' ) return;
		if ( this.mode === 'stability' ) {

			if ( steering || this._capture ) { this._capture = false; this.target.copy( f ); return; } // the pilot's last heading becomes the one held
			_d.copy( this.target );

		} else {

			if ( steering || ! this._want ) { this.error = Math.PI; return; } // not on the way to a direction: the burn gate must not keep an old angle
			_d.set( this._want[ 0 ], this._want[ 1 ], this._want[ 2 ] );

		}

		// the desired direction in ship axes: the nose is -z, x right, y up
		toShipAxes( quat, _d.x, _d.y, _d.z, _q );
		const angle = Math.acos( Math.min( 1, Math.max( - 1, - _q.z ) ) );
		this.error = angle;
		const s = Math.hypot( _q.x, _q.y );
		if ( angle < 1e-3 || s < 1e-9 ) { tgt.x = 0; tgt.y = 0; return; }
		const rate = Math.min( RATE_LIMIT.x, RATE_GAIN * angle, Math.sqrt( 2 * A_BRAKE * angle ) ); // the stopping-distance profile: never faster than the jets can brake
		tgt.x = rate * _q.y / s; // positive: nose up
		tgt.y = - rate * _q.x / s; // positive: nose left

	}

}
