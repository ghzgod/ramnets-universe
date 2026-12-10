import * as THREE from '../engine/index.js';

const _qRoll = new THREE.Quaternion();
const _AZ = new THREE.Vector3( 0, 0, 1 );
const RESPONSE = 4.5; // 1/s: the velocity's pull toward the keys' target
const GESTURE_SECONDS = 1.5; // a pinch across the whole screen flies this long at WASD speed

// Free-fly camera: drag (or pointer lock) to look, WASD to move, Q down / E up (Space also up), Shift = fast.
// C is not handled here: it is reserved for switching to ship mode.
export class FlyCamera {

	constructor( camera, dom, input ) {

		this.camera = camera;
		this.dom = dom;
		this.input = input;
		this.yaw = 0;
		this.pitch = 0;
		this.roll = 0; // carried over from a ship view so the horizon does not snap upright; the first look input eases it out
		this.speed = 6;
		this.enabled = true;
		this.velocity = new THREE.Vector3();
		this._fwd = new THREE.Vector3();
		this._right = new THREE.Vector3();
		this._move = new THREE.Vector3();
		this._up = new THREE.Vector3();
		this._g = new THREE.Vector3();
		this._held = 0; // seconds a movement key has been held: the ease-in of the thrust

	}

	setPose( position, yaw, pitch, roll = 0 ) {

		this.camera.position.copy( position );
		this.yaw = yaw;
		this.pitch = pitch;
		this.roll = roll;
		this.apply();

	}

	apply() {

		this.camera.rotation.set( this.pitch, this.yaw, 0, 'YXZ' );
		if ( this.roll !== 0 ) this.camera.quaternion.multiply( _qRoll.setFromAxisAngle( _AZ, this.roll ) );

	}

	update( dt ) {

		if ( ! this.enabled ) return;
		const inp = this.input;
		const look = inp.consumeLook();
		if ( this.roll !== 0 && ( look.x !== 0 || look.y !== 0 ) ) this.roll = Math.abs( this.roll ) < 1e-3 ? 0 : this.roll * Math.exp( - dt * 4 );
		this.yaw -= look.x * 0.0022;
		this.pitch -= look.y * 0.0022;
		this.pitch = Math.max( - 1.55, Math.min( 1.55, this.pitch ) );
		this.apply();

		const fast = inp.down( 'ShiftLeft' ) || inp.down( 'ShiftRight' );
		const speed = this.speed * ( fast ? 6 : 1 );
		this.camera.getWorldDirection( this._fwd );
		this._right.crossVectors( this._fwd, this.camera.up ).normalize();
		const move = this._move.set( 0, 0, 0 );
		if ( inp.down( 'KeyW' ) ) move.add( this._fwd );
		if ( inp.down( 'KeyS' ) ) move.sub( this._fwd );
		if ( inp.down( 'KeyD' ) ) move.add( this._right );
		if ( inp.down( 'KeyA' ) ) move.sub( this._right );
		if ( inp.down( 'KeyE' ) || inp.down( 'Space' ) ) move.y += 1;
		if ( inp.down( 'KeyQ' ) ) move.y -= 1;
		// a gentle ease-in on top of the exponential response: the first 0.25 s of a press ramps the thrust target in, so W accelerates smoothly
		// instead of snapping to the first-order lerp's steepest slope; releasing the key decays at the plain rate
		if ( move.lengthSq() > 0 ) { this._held += dt; const r = Math.min( 1, this._held / 0.25 ); move.normalize().multiplyScalar( speed * r * r * ( 3 - 2 * r ) ); } else this._held = 0;
		// touch: a pinch moves along the view, a two-finger drag slides. A full-screen pinch is about GESTURE_SECONDS of W. The distance is
		// injected as a velocity impulse: the exponential response below carries exactly dist / 4.5 of it, so the motion eases like the keys
		const dolly = inp.consumeDolly(), pan = inp.consumePan();
		if ( dolly !== 0 || pan.x !== 0 || pan.y !== 0 ) {

			const k = this.speed * GESTURE_SECONDS / Math.max( window.innerWidth, window.innerHeight, 1 );
			this._up.crossVectors( this._right, this._fwd ).normalize();
			this._g.set( 0, 0, 0 ).addScaledVector( this._fwd, dolly * k ).addScaledVector( this._right, - pan.x * k ).addScaledVector( this._up, pan.y * k );
			this.velocity.addScaledVector( this._g, RESPONSE );

		}

		this.velocity.lerp( move, 1 - Math.exp( - dt * RESPONSE ) );
		this.camera.position.addScaledVector( this.velocity, dt );

	}

}
