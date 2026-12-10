import { Vector3, Quaternion, Matrix4, Euler } from '../engine/index.js';
import { SHIP_SCALE } from './Ship.js';
import { cockpitView } from '../cockpit/layout.js';
import { CENTER_OFFSET } from './ShipGeometry.js';

const _m = new Matrix4();
const _up = new Vector3();
const _look = new Vector3();
const _fwd = new Vector3();
const _rt = new Vector3();
const _want = new Vector3();
const _eye = new Vector3();
const _ctr = new Vector3();
const _ax = new Vector3( 1, 0, 0 );
const _eu = new Euler();

// Chase offset behind and above the nose-to-tail axis, in world units (the craft is 0.047 long, so the
// camera sits 1.5 lengths back); the camera looks 0.075 ahead of the craft and LOOK_UP above its axis, which
// pitches the view up so the whole craft, wings and fins, sits in the lower third of the frame under the hole.
const CHASE = new Vector3( 0.012, 0.013, 0.046 ); // a little over half a craft length back, low and a little off axis: the dark delta wings fill the frame
const LOOK_AHEAD = 0.026;
const LOOK_UP = 0.004;
const LOOK_SIDE = - 0.0107; // the look point sits 3.2 m to port of the axis: with the camera close and off to starboard the hull would otherwise sit left of centre, under the keys legend

// Free look ( F in the chase view ): the camera orbits the hull, the craft takes no input. The hull box ( glb bounds, metres, hull frame ) sets
// the orbit centre and the nearest the camera may come: it stays outside the box grown by FREE_MARGIN, whatever the angle.
const HULL_MIN = new Vector3( - 3.3, - 1.2, - 7.1 ), HULL_MAX = new Vector3( 3.3, 2.25, 7.1 );
const FREE_MARGIN = 1.4; // metres clear of the hull
const FREE_MAX = 0.22; // farthest orbit radius: four craft lengths
const FREE_PITCH = 1.5; // rad: stops short of the pole, so the view never flips
const _hc = new Vector3(), _hh = new Vector3(), _dir = new Vector3(), _fq = new Quaternion();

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
		this.free = { on: false, blend: 0, yaw: 0, pitch: 0.3, r: 0.09, cyaw: 0, cpitch: 0.3, cr: 0.09 }; // free look: target ( yaw, pitch, r ) and the eased ones ( c* ); blend 0 chase .. 1 orbit
		this.cockpit = null; // a Cockpit ( src/cockpit/Cockpit.js ): the head pose and the zoom offset in cockpit mode

	}

	setMode( mode ) {

		this.mode = mode;
		this.snapNext = true;
		this.setFreeLook( false, true );
		const cam = this.camera;
		if ( mode === 'cockpit' ) { cam.fov = 80; cam.near = 0.0004; } else { cam.fov = 62; cam.near = 0.002; }
		cam.far = 5000;
		cam.updateProjectionMatrix();
		this.ship.setView( mode === 'cockpit' ? 'cockpit' : 'external' );
		if ( this.cockpit ) this.cockpit.setActive( mode === 'cockpit' );

	}

	// the camera's orientation relative to the ship's, as a pitch and a yaw ( the camera sits off the axis ), at rest ( head centred ): chase looks down a hair at the
	// craft ( the look point is below the camera ), the cockpit seat adds its portrait pitch. A switch from the free camera puts
	// the ship at free * offset^-1, so the view does not turn.
	viewOffset( mode, out = new Quaternion() ) {

		if ( mode === 'cockpit' ) return out.setFromAxisAngle( _ax, cockpitView( this.camera.aspect ).pitch );
		const a = this.camera.aspect, back = a < 1 ? Math.min( 1.9, Math.pow( 1 / a, 0.75 ) ) : 1;
		// the camera sits off the axis ( CHASE.x ) and looks at a point on it: a yaw as well as the pitch, both in the craft's frame
		const dx = LOOK_SIDE - CHASE.x * back, dy = LOOK_UP - CHASE.y * back, dz = - ( LOOK_AHEAD + CHASE.z * back );
		_eu.set( Math.atan2( dy, Math.hypot( dx, dz ) ), Math.atan2( - dx, - dz ), 0, 'YXZ' );
		return out.setFromEuler( _eu );

	}

	// the hull's box in the ship group frame: centre and half extents ( metres )
	_hullBox() {

		_hc.copy( HULL_MIN ).add( HULL_MAX ).multiplyScalar( 0.5 ).add( CENTER_OFFSET );
		_hh.copy( HULL_MAX ).sub( HULL_MIN ).multiplyScalar( 0.5 ).addScalar( FREE_MARGIN );

	}

	// the nearest orbit radius ( world ) along a unit direction in the ship frame that keeps the camera outside the grown hull box
	freeMinRadius( dx, dy, dz ) {

		this._hullBox();
		const t = Math.min( _hh.x / Math.max( Math.abs( dx ), 1e-6 ), _hh.y / Math.max( Math.abs( dy ), 1e-6 ), _hh.z / Math.max( Math.abs( dz ), 1e-6 ) );
		return t * SHIP_SCALE;

	}

	// on: the camera leaves the chase seat for an orbit that starts where the chase camera is; off: it eases back. now: no easing ( a view change )
	setFreeLook( on, now ) {

		const f = this.free;
		if ( on && this.mode !== 'chase' ) on = false;
		if ( on && ! f.on ) {

			f.yaw = f.cyaw = 0;
			f.pitch = f.cpitch = Math.atan2( CHASE.y, CHASE.z );
			f.r = f.cr = CHASE.length();

		}

		f.on = on;
		if ( now ) f.blend = on ? 1 : 0;

	}

	// mouse or touch drag ( px ), wheel notches and pinch ( px ) while free look is on
	orbit( dx, dy, wheel, pinch ) {

		const f = this.free;
		if ( ! f.on ) return;
		f.yaw -= dx * 0.0055;
		f.pitch = Math.max( - FREE_PITCH, Math.min( FREE_PITCH, f.pitch + dy * 0.0055 ) );
		f.r *= Math.exp( wheel * 0.12 - pinch * 0.004 );
		this._clampFree();

	}

	_clampFree() {

		const f = this.free, cp = Math.cos( f.pitch );
		f.r = Math.max( this.freeMinRadius( Math.sin( f.yaw ) * cp, Math.sin( f.pitch ), Math.cos( f.yaw ) * cp ), Math.min( FREE_MAX, f.r ) );

	}

	// blends the orbit pose over whatever the chase code just wrote to the camera
	_freeLook( dt ) {

		const f = this.free, ship = this.ship, cam = this.camera;
		const aim = f.on ? 1 : 0;
		f.blend += ( aim - f.blend ) * ( 1 - Math.exp( - dt * 6 ) );
		if ( Math.abs( aim - f.blend ) < 0.002 ) f.blend = aim;
		if ( ! f.on && f.blend === 0 ) return;
		// eased orbit ( the yaw takes the short way round )
		const k = 1 - Math.exp( - dt * 14 );
		this._clampFree();
		f.cyaw += ( f.yaw - f.cyaw ) * k;
		f.cpitch += ( f.pitch - f.cpitch ) * k;
		f.cr += ( f.r - f.cr ) * k;
		const cp = Math.cos( f.cpitch );
		_dir.set( Math.sin( f.cyaw ) * cp, Math.sin( f.cpitch ), Math.cos( f.cyaw ) * cp );
		const rmin = this.freeMinRadius( _dir.x, _dir.y, _dir.z ); // the eased radius never dips inside the hull either
		f.cr = Math.max( f.cr, rmin );
		this._hullBox();
		const s = f.blend * f.blend * ( 3 - 2 * f.blend );
		_ctr.copy( _hc ).multiplyScalar( SHIP_SCALE ).applyQuaternion( ship.quaternion ).add( ship.position );
		_eye.copy( _dir ).multiplyScalar( f.cr ).applyQuaternion( ship.quaternion ).add( _ctr );
		_up.set( 0, 1, 0 ).applyQuaternion( ship.quaternion );
		_m.lookAt( _eye, _ctr, _up );
		_fq.setFromRotationMatrix( _m );
		if ( s >= 1 ) { cam.position.copy( _eye ); cam.quaternion.copy( _fq ); return; }
		cam.position.lerp( _eye, s );
		cam.quaternion.slerp( _fq, s );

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
		_look.copy( _ctr ).addScaledVector( _fwd, LOOK_AHEAD ).addScaledVector( _up, LOOK_UP ).addScaledVector( _rt.set( 1, 0, 0 ).applyQuaternion( this.quat ), LOOK_SIDE );
		_m.lookAt( cam.position, _look, _up );
		cam.quaternion.setFromRotationMatrix( _m );
		this._freeLook( dt );

	}

}
