// The map view: a far camera orbiting a focus ( the hole, the ship, or a planet ), looking at the real traced render. M opens it from any
// view and M again puts the previous pose back. Drag orbits, the wheel zooms, Tab cycles the focus. The camera is posed here; everything
// drawn over the scene is the overlay's.
import { Vector3 } from '../engine/math/index.js';

const FOV = 50;
const DIST_MIN = 2.5, DIST_MAX = 420;
const SENS = 0.0052; // rad per px
const ZOOM_WHEEL = 0.14; // log distance per wheel step
const ZOOM_PINCH = 0.006;
const EASE = 7; // 1 / s

export class MapView {

	constructor( app ) {

		this.app = app;
		this.active = false;
		this.focus = 0; // 0 hole, 1 ship, 2.. bodies ( model order + 2 )
		this.yaw = 0.7;
		this.pitch = 0.5;
		this.dist = 130;
		this.look = new Vector3();
		this._goal = new Vector3();
		this._saved = null;
		this.dragging = false; // a node handle is being dragged: the camera keeps still

	}

	get names() {

		return [ 'Black hole', 'Ship', ...this.app.nav.model.bodies.map( ( b ) => b.name ) ];

	}

	// the model body index of the focus, or -1
	focusBody() {

		return this.focus >= 2 ? this.focus - 2 : - 1;

	}

	_focusPos( out ) {

		const app = this.app;
		if ( this.focus === 0 ) return out.set( 0, 0, 0 );
		if ( this.focus === 1 ) return out.copy( app.ship.position );
		const b = app.nav.model.bodies[ this.focus - 2 ];
		return b ? out.copy( app.world.bodies[ b.index ].position ) : out.set( 0, 0, 0 );

	}

	open() {

		if ( this.active ) return;
		const cam = this.app.camera;
		this._saved = { pos: cam.position.clone(), quat: cam.quaternion.clone(), fov: cam.fov, near: cam.near, far: cam.far };
		this.active = true;
		this.focus = this.app.mode === 'explore' ? 0 : 1;
		this.dist = ( this.focus ? 30 : 130 ) * Math.max( 1, 1.1 / ( cam.aspect || 1 ) ); // a portrait screen is as wide as it is narrow: back off to fit
		this._focusPos( this.look );
		if ( document.pointerLockElement ) document.exitPointerLock();
		this.app.input.consumeLook();
		this.app.input.consumeWheel();

	}

	close() {

		if ( ! this.active ) return;
		const s = this._saved, cam = this.app.camera;
		this.active = false;
		cam.position.copy( s.pos ); cam.quaternion.copy( s.quat );
		cam.fov = s.fov; cam.near = s.near; cam.far = s.far;
		cam.updateProjectionMatrix();
		this.app.input.consumeLook();

	}

	cycle( dir = 1 ) {

		const n = this.names.length;
		this.focus = ( this.focus + dir + n ) % n;
		const b = this.focusBody();
		this.dist = this.focus === 0 ? 130 : this.focus === 1 ? 30 : Math.max( 6, 3.2 * this.app.nav.model.bodies[ b ].frame );

	}

	// per frame: input to the orbit, then the camera pose
	update( dt ) {

		const inp = this.app.input;
		const look = inp.consumeLook(), wheel = inp.consumeWheel(), pinch = inp.consumeDolly();
		inp.consumePan();
		if ( ! this.dragging ) {

			this.yaw -= look.x * SENS;
			this.pitch = Math.min( 1.5, Math.max( - 1.5, this.pitch + look.y * SENS ) );

		}

		this.dist = Math.min( DIST_MAX, Math.max( DIST_MIN, this.dist * Math.exp( wheel * ZOOM_WHEEL - pinch * ZOOM_PINCH ) ) );
		this._focusPos( this._goal );
		this.look.lerp( this._goal, 1 - Math.exp( - dt * EASE ) );
		const cam = this.app.camera, cp = Math.cos( this.pitch );
		cam.position.set( this.look.x + this.dist * cp * Math.sin( this.yaw ), this.look.y + this.dist * Math.sin( this.pitch ), this.look.z + this.dist * cp * Math.cos( this.yaw ) );
		cam.lookAt( this.look );
		cam.fov = FOV;
		cam.near = Math.max( 0.05, this.dist * 0.01 );
		cam.far = 5000;
		cam.updateProjectionMatrix();

	}

}
