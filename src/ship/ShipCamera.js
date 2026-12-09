import { Vector3, Quaternion, Matrix4 } from '../engine/index.js';
import { SHIP_SCALE } from './Ship.js';
import { cockpitView } from '../cockpit/layout.js';
import { CENTER_OFFSET } from './ShipGeometry.js';

const _m = new Matrix4();
const _up = new Vector3();
const _look = new Vector3();
const _fwd = new Vector3();
const _want = new Vector3();
const _eye = new Vector3();
const _ctr = new Vector3();

// Chase offset behind and above the nose-to-tail axis, in world units (the craft is 0.061 long, so the
// camera sits 1.4 lengths back); the camera looks 0.075 ahead of the craft and LOOK_UP above its axis, which
// pitches the view up so the whole craft, wings and fins, sits in the lower third of the frame under the hole.
const CHASE = new Vector3( 0, 0.03, 0.085 );
const LOOK_AHEAD = 0.075;
const LOOK_UP = 0.021;

// Chase and cockpit cameras for the Ship. The chase camera keeps a world-space offset from the craft and
// springs it toward the desired one (the craft's own motion adds no lag), the heading is smoothed by a
// slerp; the cockpit camera is rigid, at the canopy eye point.
export class ShipCamera {

	constructor( camera, ship ) {

		this.camera = camera;
		this.ship = ship;
		this.mode = 'chase';
		this.rel = new Vector3(); // camera - craft, world
		this.relVel = new Vector3();
		this.quat = new Quaternion();
		this.snapNext = true;
		this.cockpit = null; // a Cockpit ( src/cockpit/Cockpit.js ): the head pose and the zoom offset in cockpit mode

	}

	setMode( mode ) {

		this.mode = mode;
		this.snapNext = true;
		const cam = this.camera;
		if ( mode === 'cockpit' ) { cam.fov = 80; cam.near = 0.0004; } else { cam.fov = 62; cam.near = 0.002; }
		cam.far = 5000;
		cam.updateProjectionMatrix();
		this.ship.setView( mode === 'cockpit' ? 'cockpit' : 'external' );
		if ( this.cockpit ) this.cockpit.setActive( mode === 'cockpit' );

	}

	update( dt ) {

		const ship = this.ship, cam = this.camera;
		if ( this.mode === 'cockpit' ) {

			// 80 degrees vertical; portrait screens get cockpitView's wider or phone-tight fov ( the Cockpit adds its pitch )
			const fov = cockpitView( cam.aspect ).fov;
			if ( Math.abs( cam.fov - fov ) > 1e-3 ) { cam.fov = fov; cam.updateProjectionMatrix(); }

			// the pilot's eye, plus the head pose and zoom of the cockpit ( ship space, metres ) when one is attached
			const ck = this.cockpit;
			_eye.copy( ck ? ck.eye : ship.cockpitEye );
			cam.quaternion.copy( ship.quaternion );
			if ( ck ) cam.quaternion.multiply( ck.headQuat );
			cam.position.copy( _eye ).multiplyScalar( SHIP_SCALE ).applyQuaternion( ship.quaternion ).add( ship.position );
			return;

		}

		if ( this.snapNext ) this.quat.copy( ship.quaternion );
		this.quat.slerp( ship.quaternion, 1 - Math.exp( - dt * 4 ) );
		// a portrait screen ( a phone ) sees a narrow slice of the width: the camera backs off so the craft keeps about the same share of
		// the width it has on a landscape screen ( up to 1.9 x the distance ), clear of the readouts
		const back = cam.aspect < 1 ? Math.min( 1.9, Math.pow( 1 / cam.aspect, 0.75 ) ) : 1;
		_want.copy( CHASE ).multiplyScalar( back ).applyQuaternion( this.quat );
		if ( this.snapNext ) { this.rel.copy( _want ); this.relVel.set( 0, 0, 0 ); this.snapNext = false; }
		// critically damped spring, sub-stepped for stability at low frame rates
		const k = 70, c = 2 * Math.sqrt( k ), n = Math.max( 1, Math.ceil( dt / 0.004 ) ), h = dt / n;
		for ( let i = 0; i < n; i ++ ) {

			this.relVel.addScaledVector( _fwd.copy( _want ).sub( this.rel ).multiplyScalar( k ).addScaledVector( this.relVel, - c ), h );
			this.rel.addScaledVector( this.relVel, h );

		}

		// the hull's own centre ( the group origin is the pilot's eye, a few metres ahead of it )
		_ctr.copy( CENTER_OFFSET ).multiplyScalar( SHIP_SCALE ).applyQuaternion( ship.quaternion ).add( ship.position );
		cam.position.copy( _ctr ).add( this.rel );
		_fwd.set( 0, 0, - 1 ).applyQuaternion( this.quat );
		_up.set( 0, 1, 0 ).applyQuaternion( this.quat );
		_look.copy( _ctr ).addScaledVector( _fwd, LOOK_AHEAD ).addScaledVector( _up, LOOK_UP );
		_m.lookAt( cam.position, _look, _up );
		cam.quaternion.setFromRotationMatrix( _m );

	}

}
