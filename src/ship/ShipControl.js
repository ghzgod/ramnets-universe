import { Vector3, Quaternion, MathUtils } from '../engine/index.js';

const AX = new Vector3( 1, 0, 0 ), AY = new Vector3( 0, 1, 0 ), AZ = new Vector3( 0, 0, 1 );
const _qx = new Quaternion(), _qy = new Quaternion(), _qz = new Quaternion();
const _f = new Vector3();

const ACCEL = 0.5; // world units / s^2 at full throttle
export const MAX_RATE = 1.4; // rad / s
const SENS = 0.0022; // rad per pixel of mouse
const ROLL_RATE = 1.1;
const KEY_RATE = 0.6 * MAX_RATE; // rad / s: arrow keys pitch and yaw
const ASSIST_DEADBAND = 0.02; // rad / s of pilot steering that releases a hold's steering
const LOOK_K = 25; // 1/s: smoothing of the pending mouse angle ( about 40 ms )

// PLACEHOLDER flight model: Newtonian thrust along the nose, rate-limited rotation. W / S throttle
// forward / back, mouse pitch and yaw, arrow keys pitch and yaw, A / D roll, Shift doubles thrust. A general-relativistic model
// replaces this later by writing the same Ship fields (position, quaternion, velocity, throttle).
export class ShipControl {

	constructor( ship, input ) {

		this.ship = ship;
		this.input = input;
		this.omega = new Vector3(); // local angular rate (rad/s): x pitch, y yaw, z roll
		this.rcs = new Vector3();
		this.forced = null; // tests: { throttle, rcs: [ x, y, z ] }
		this.assist = null; // ( dt, steering, tgt ) => void: an attitude hold; writes tgt.x / tgt.y ( rad / s ) when the pilot is not steering
		this.mouseSteer = true; // false: the mouse does not steer (the cockpit moves the pilot's head with it); keys still work
		this._tgt = new Vector3();
		this._lookX = 0; // pending mouse angle (rad) not yet turned
		this._lookY = 0;

	}

	update( dt, active ) {

		const s = this.ship, inp = this.input;
		let cmd = 0, roll = 0, fast = 1;
		const tgt = this._tgt.set( 0, 0, 0 );
		if ( active ) {

			const look = inp.consumeLook();
			if ( ! this.mouseSteer ) { look.x = 0; look.y = 0; this._lookX = this._lookY = 0; }
			cmd = ( inp.down( 'KeyW' ) ? 1 : 0 ) - ( inp.down( 'KeyS' ) ? 1 : 0 );
			roll = ( inp.down( 'KeyD' ) ? 1 : 0 ) - ( inp.down( 'KeyA' ) ? 1 : 0 );
			fast = inp.down( 'ShiftLeft' ) || inp.down( 'ShiftRight' ) ? 2 : 1;
			// the mouse delivers an angle per frame, not a rate. Pending angle is spent through an exponential low-pass ( 1 - exp( - dt k ) ):
			// the same total angle at any frame time, and a jittery frame does not jerk the turn
			const a = 1 - Math.exp( - dt * LOOK_K );
			this._lookX += look.x * SENS;
			this._lookY += look.y * SENS;
			const dx = this._lookX * a, dy = this._lookY * a;
			this._lookX -= dx;
			this._lookY -= dy;
			tgt.set( - dy / dt, - dx / dt, - roll * ROLL_RATE );
			tgt.x = MathUtils.clamp( tgt.x, - MAX_RATE, MAX_RATE );
			tgt.y = MathUtils.clamp( tgt.y, - MAX_RATE, MAX_RATE );
			// arrow keys steer in every ship view ( the cockpit too, where the mouse only turns the head ), through the same omega smoothing
			tgt.x = MathUtils.clamp( tgt.x + ( ( inp.down( 'ArrowDown' ) ? 1 : 0 ) - ( inp.down( 'ArrowUp' ) ? 1 : 0 ) ) * KEY_RATE, - MAX_RATE, MAX_RATE ); // flight-stick convention: Up pushes the nose down
			tgt.y = MathUtils.clamp( tgt.y + ( ( inp.down( 'ArrowLeft' ) ? 1 : 0 ) - ( inp.down( 'ArrowRight' ) ? 1 : 0 ) ) * KEY_RATE, - MAX_RATE, MAX_RATE );

			// an attitude hold ( nav/hold.js ) writes the pitch and yaw rate target while the pilot is not steering
			if ( this.assist ) this.assist( dt, Math.abs( tgt.x ) + Math.abs( tgt.y ) > ASSIST_DEADBAND, tgt );

		}

		if ( this.forced ) cmd = this.forced.throttle;
		// angular rate follows the target; the difference is what the RCS jets are doing
		const k = 1 - Math.exp( - dt * 8 );
		this.rcs.copy( tgt ).sub( this.omega ).multiplyScalar( 1 / MAX_RATE );
		this.rcs.x = MathUtils.clamp( this.rcs.x, - 1, 1 );
		this.rcs.y = MathUtils.clamp( this.rcs.y, - 1, 1 );
		this.rcs.z = MathUtils.clamp( this.rcs.z, - 1, 1 );
		if ( this.forced && this.forced.rcs ) this.rcs.set( ...this.forced.rcs );
		this.omega.lerp( tgt, k );
		_qx.setFromAxisAngle( AX, this.omega.x * dt );
		_qy.setFromAxisAngle( AY, this.omega.y * dt );
		_qz.setFromAxisAngle( AZ, this.omega.z * dt );
		s.quaternion.multiply( _qy ).multiply( _qx ).multiply( _qz ).normalize();

		// thrust along the nose; the plume follows forward throttle only
		_f.set( 0, 0, - 1 ).applyQuaternion( s.quaternion );
		s.velocity.addScaledVector( _f, ( this.forced ? 0 : cmd ) * ACCEL * fast * dt );
		s.position.addScaledVector( s.velocity, dt );
		const throttle = this.forced ? this.forced.throttle : Math.max( cmd, 0 ) * ( fast > 1 ? 1 : 0.55 );
		s.update( dt, { throttle: s.throttle + ( throttle - s.throttle ) * ( 1 - Math.exp( - dt * 5 ) ), rcs: this.rcs } );

	}

}
