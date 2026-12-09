import './marsPlace.js'; // first: it sets the Mars numbers the cockpit materials bake into their shaders
import { Mesh, Vector3, Quaternion, Euler, Matrix4, BufferGeometry, Float32BufferAttribute } from '../engine/index.js';
import { Texture } from '../engine/gpu/Texture.js';
import { GPU } from '../engine/gpu/GPU.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { createScreens } from './screens/index.js';
import { MARS, DEG, cockpitView } from './layout.js';
import { screenMaterial } from './CockpitMaterials.js';
import { COCKPIT_EYE } from '../ship/ShipGeometry.js';
import * as SHIP_GEO from '../ship/ShipGeometry.js';
import { buildMarsHead, buildMarsCue, marsNeck } from './CockpitBuild.js';

const SCREEN_KEYS = [ 'worlds', 'nav', 'flight', 'galaxy', 'clocks', 'mars' ];
const YAW_LIM = 100 * DEG, PITCH_MIN = - 60 * DEG, PITCH_MAX = 50 * DEG;
const DRAG_RAD_PER_PX = 0.0034; // 0.2 degrees per pixel
const CLICK_SLOP = 5; // px
const UPLOAD_EVERY = 0.1; // s, per screen
const UPLOAD_EVERY_ZOOMED = 1 / 30; // the screen being read
const ZOOM_TIME = 1.2; // s
const FILL = 0.85; // the zoomed screen fills this share of the view height

const _v = new Vector3();
const _e = new Euler( 0, 0, 0, 'YXZ' );

// walking the cabin ( F ): metres per second, and the mouse's turn under pointer lock
const WALK_SPEED = 1.4, RUN_SPEED = 2.6, WALK_LOOK = 0.0022, WALK_PITCH = 80 * DEG;

// the walkable floor: the ship's CABIN_WALK ( boxes of allowed feet positions, ship-local metres; min.y is the floor ),
// else a small standing area beside the pilot seat
function walkSpec() {

	const c = SHIP_GEO.CABIN_WALK;
	if ( c && c.areas && c.areas.length ) return c;
	const e = COCKPIT_EYE, floor = e.y - 1.2;
	return { eye: 1.65, seat: [ e.x, floor, e.z + 0.5 ], areas: [ { min: [ e.x - 0.5, floor, e.z + 0.2 ], max: [ e.x + 0.5, floor + 2, e.z + 1.6 ] } ] };

}
const _m = new Matrix4();
const _q = new Quaternion();
const _dir = new Vector3();
const _o = new Vector3();
const _fw = new Vector3();
const _n = new Vector3();

// walking: what E can use. Within REACH metres and within VIEW_HALF of the view centre; the nearest one wins
const REACH = 1.6, VIEW_HALF = 35 * DEG;
const SCREEN_NAME = { worlds: 'Worlds', nav: 'Nav', flight: 'Flight', galaxy: 'Galaxy', clocks: 'Clocks' };

const HEAD_YAW = 15 * DEG, HEAD_TILT = 4 * DEG;
const _up = new Vector3( 0, 1, 0 );
const ease = ( k ) => k < 0.5 ? 4 * k * k * k : 1 - Math.pow( - 2 * k + 2, 3 ) / 2;

function quadGeometry( q, withColor ) {

	const hw = q.w / 2, hh = q.h / 2;
	const P = [];
	const corner = ( sx, sy ) => _v.copy( q.center ).addScaledVector( q.right, sx * hw ).addScaledVector( q.up, sy * hh ).toArray();
	// uv: ( 0, 0 ) is the top left, as in the canvas
	const tl = corner( - 1, 1 ), tr = corner( 1, 1 ), br = corner( 1, - 1 ), bl = corner( - 1, - 1 );
	P.push( ...tl, ...bl, ...br, ...tl, ...br, ...tr );
	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( P ), 3 ) );
	const n = [];
	for ( let i = 0; i < 6; i ++ ) n.push( q.normal.x, q.normal.y, q.normal.z );
	g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( n ), 3 ) );
	g.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( [ 0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0 ] ), 2 ) );
	if ( withColor ) g.setAttribute( 'color', new Float32BufferAttribute( new Float32Array( 18 ), 3 ) );
	g.userData.keepUV = true;
	return g;

}

// The first-person cockpit: the windshield cabin ( built by the Ship, see ShipGeometry ), six canvas screens drawn
// by src/cockpit/screens and uploaded to GPU textures when they repaint, Mars, the head, the pointer and the zoom.
//
//   const cockpit = new Cockpit( { ship, camera } );  shipCamera.cockpit = cockpit;
//   each frame ( cockpit mode ):  cockpit.update( dt )
//   pointer:  const { action, consumed } = cockpit.pointerDown / pointerMove / pointerUp( x, y, viewW, viewH, button )
export class Cockpit {

	constructor( { ship, camera } ) {

		ship.build();
		this.ship = ship;
		this.camera = camera;
		this.screens = createScreens();
		this.quads = ship.cockpitQuads;
		this.active = false;

		// head: yaw / pitch ( radians, relative to the ship ), targets and smoothed values
		this.yawT = 0; this.pitchT = 0; this.yaw = 0; this.pitch = 0;
		this.eye = COCKPIT_EYE.clone(); // camera position, ship space metres ( the seat, or the zoom pose )
		this.headQuat = new Quaternion(); // camera orientation relative to the ship
		this.walking = false; // on foot in the cabin ( F ): the eye follows feet + eye height, the mouse turns the head
		this.feet = new Vector3();
		this.walkYaw = 0; this.walkPitch = 0;
		this._walk = null;
		this.seatQuat = new Quaternion();

		// zoom: toward a screen along its normal, 1.2 s cubic ease
		this.zoomName = null;
		this.zoomDir = 0; // +1 going in, -1 going back, 0 at the seat
		this.zoomK = 0;
		this.zoomPos = new Vector3();
		this.zoomQuat = new Quaternion();
		this.aspect = 16 / 9;

		this.down = null; // { x, y, moved }
		this.hoverName = null;
		this.cursor = 'grab';
		this.time = 0;

		// GPU textures, one per screen, created once and refreshed in place
		this.tex = {};
		this.meshes = {};
		this.last = {};
		for ( const k of SCREEN_KEYS ) {

			const s = this.screens[ k ];
			const t = this.tex[ k ] = new Texture( {
				label: 'cockpit ' + k, width: s.canvas.width, height: s.canvas.height, format: 'rgba8unorm-srgb',
				usage: [ 'sample', 'copyDst', 'render' ], mips: true, sampler: 'anisoClamp',
			} );
			t.getGPU();
			this.last[ k ] = - 1;
			const q = this.quads[ k ];
			const mat = screenMaterial( k, t );
			this.meshes[ k ] = ship.addInterior( 'cockpit_screen_' + k, new Mesh( quadGeometry( q, false ), mat ) );

		}

		this._buildMars();
		const mm = ship.cockpitMaterials && ship.cockpitMaterials.mars;
		if ( mm && mm.uploadDecals ) mm.uploadDecals(); // his chest stencil and the plate on his back
		this._updateHead( 0 );

	}

	// Mars: the ship's merged mesh holds the body, neck and arms ( static ). The head, its visor glass and the status ring are
	// three more meshes that share one transform, so he can tilt and turn them together about the neck.
	_buildMars() {

		const ship = this.ship;
		const body = ship.parts.cockpit_mars;
		this.marsHead = null;
		if ( ! body ) return;
		const lamps = ship.cockpitMaterials.lamps;
		this.marsHead = ship.addInterior( 'cockpit_mars_head', new Mesh( buildMarsHead(), body.material ) );
		this.cueRest = ship.addInterior( 'cockpit_mars_cue_rest', new Mesh( buildMarsCue( 0.06 ), lamps ) );
		this.cueLit = ship.addInterior( 'cockpit_mars_cue_lit', new Mesh( buildMarsCue( 1 ), lamps ) );
		this.marsParts = [ this.marsHead, this.meshes.mars, this.cueRest, this.cueLit ];
		this.neck = marsNeck();
		this.turn = { yaw: 0, tilt: 0, quat: new Quaternion() };
		this.reduced = typeof matchMedia === 'function' && matchMedia( '(prefers-reduced-motion: reduce)' ).matches;
		this.marsNear = 0; // seconds since the player was last in reach and looking his way

	}

	// Mars' head: while he speaks it tilts up to 4 degrees and turns up to 15 toward the player, eased; otherwise it is still
	// ( and with reduced motion it never moves ). The head, visor and ring move as one about the neck.
	_marsHead( dt ) {

		const t = this.turn;
		if ( ! t ) return;
		let yawT = 0, tiltT = 0;
		if ( ! this.reduced && this.screens.mars.talk > 0 ) {

			_v.copy( this.eye ).sub( this.neck );
			const lat = _v.dot( MARS.right ), fwd = _v.dot( MARS.normal );
			yawT = Math.max( - HEAD_YAW, Math.min( HEAD_YAW, Math.atan2( lat, fwd ) ) );
			tiltT = HEAD_TILT;

		}

		const k = 1 - Math.exp( - dt * 4 );
		let yaw = t.yaw + ( yawT - t.yaw ) * k, tilt = t.tilt + ( tiltT - t.tilt ) * k;
		if ( Math.abs( yawT - yaw ) < 1e-4 && Math.abs( tiltT - tilt ) < 1e-4 ) { yaw = yawT; tilt = tiltT; }
		if ( t.set && yaw === t.yaw && tilt === t.tilt ) return;
		t.yaw = yaw; t.tilt = tilt; t.set = true;
		// yaw about the up axis, then the nod about his own right axis ( the face lifts )
		t.quat.setFromAxisAngle( _up, yaw );
		_q.setFromAxisAngle( MARS.right, - tilt );
		t.quat.multiply( _q );
		_o.copy( this.neck ).applyQuaternion( t.quat ).negate().add( this.neck );
		for ( const m of this.marsParts ) { m.quaternion.copy( t.quat ); m.position.copy( _o ); }

	}

	// ---- activation ---------------------------------------------------------------------------------

	setActive( on ) {

		this.active = !! on;
		if ( ! on ) {

			this.zoomName = null; this.zoomDir = 0; this.zoomK = 0; this.down = null;
			this._hover( null, 0, 0 );
			this.walking = false; // leaving the cockpit view puts the pilot back in the seat
			this.yaw = this.yawT = 0; this.pitch = this.pitchT = 0;

		} else {

			for ( const k of SCREEN_KEYS ) { this.screens[ k ].dirty = true; this.last[ k ] = - 1; }

		}

	}

	// ---- zoom ---------------------------------------------------------------------------------------

	get zoomed() {

		return this.zoomName !== null && this.zoomDir > 0;

	}

	zoomTo( name ) {

		if ( ! name || ! this.quads[ name ] ) {

			if ( this.zoomName !== null ) this.zoomDir = - 1;
			return;

		}

		// target pose: in front of the screen along its normal, the screen filling FILL of the view height
		// ( or of the width, whichever limits )
		const q = this.quads[ name ];
		const th = Math.tan( this.camera.fov * DEG / 2 );
		const d = Math.max( q.h / FILL / ( 2 * th ), q.w / 0.92 / ( 2 * th * this.aspect ) );
		this.zoomPos.copy( q.center ).addScaledVector( q.normal, d );
		_m.makeBasis( q.right, q.up, q.normal );
		this.zoomQuat.setFromRotationMatrix( _m );
		this.zoomName = name;
		this.zoomDir = 1;

	}

	escape() {

		if ( this.zoomName === null || this.zoomDir < 0 ) return false;
		this.zoomTo( null );
		return true;

	}

	// ---- per frame ----------------------------------------------------------------------------------

	_updateHead( dt ) {

		if ( this.walking ) {

			this.headQuat.setFromEuler( _e.set( this.walkPitch, this.walkYaw, 0 ) );
			const w = this._walk, head = w.ceilingAt ? w.ceilingAt( this.feet.x, this.feet.z ) - this.feet.y - 0.22 : w.eye;
			this.eye.set( this.feet.x, this.feet.y + Math.max( 0.9, Math.min( w.eye, head ) ), this.feet.z );
			return;

		}

		const k = dt > 0 ? 1 - Math.exp( - dt * 12 ) : 1;
		this.yaw += ( this.yawT - this.yaw ) * k;
		this.pitch += ( this.pitchT - this.pitch ) * k;
		this.seatQuat.setFromEuler( _e.set( this.pitch + cockpitView( this.aspect ).pitch, this.yaw, 0 ) );
		const z = ease( this.zoomK );
		this.headQuat.copy( this.seatQuat );
		this.eye.copy( COCKPIT_EYE );
		if ( z > 0 ) {

			this.headQuat.slerp( this.zoomQuat, z );
			this.eye.lerp( this.zoomPos, z );

		}

	}

	// stand up from the seat and walk the cabin, or sit back down facing forward
	setWalking( on ) {

		on = !! on && this.active;
		if ( on === this.walking ) return;
		this.walking = on;
		this.down = null;
		this.zoomName = null; this.zoomDir = 0; this.zoomK = 0;
		if ( on ) {

			const w = this._walk = walkSpec();
			this.feet.set( w.seat[ 0 ], w.seat[ 1 ], w.seat[ 2 ] );
			this.walkYaw = this.yaw;
			this.walkPitch = 0;

		} else { this.yaw = this.yawT = 0; this.pitch = this.pitchT = 0; }

		this._updateHead( 0 );

	}

	// one frame on foot: fwd / strafe in -1..1 ( W S / D A ), run ( Shift ), look in mouse pixels ( pointer lock )
	walkStep( dt, fwd, strafe, run, lookX, lookY ) {

		if ( ! this.walking ) return;
		this.walkYaw -= lookX * WALK_LOOK;
		this.walkPitch = Math.min( WALK_PITCH, Math.max( - WALK_PITCH, this.walkPitch - lookY * WALK_LOOK ) );
		const v = ( run ? RUN_SPEED : WALK_SPEED ) * dt, sy = Math.sin( this.walkYaw ), cy = Math.cos( this.walkYaw );
		const dx = ( - sy * fwd + cy * strafe ) * v, dz = ( - cy * fwd - sy * strafe ) * v;
		const f = this.feet;
		// slide along the walls: the whole step if it stays on the floor, else the part along one axis
		for ( const [ mx, mz ] of [ [ dx, dz ], [ dx, 0 ], [ 0, dz ] ] ) if ( ( mx || mz ) && this._floorAt( f.x + mx, f.z + mz ) ) { f.x += mx; f.z += mz; break; }
		const a = this._floorAt( f.x, f.z );
		if ( a ) f.y += ( a.min[ 1 ] - f.y ) * Math.min( 1, dt * 10 ); // steps and ramps ease the eye up or down

	}

	_floorAt( x, z ) {

		for ( const a of this._walk.areas ) if ( x >= a.min[ 0 ] && x <= a.max[ 0 ] && z >= a.min[ 2 ] && z <= a.max[ 2 ] ) return a;
		return null;

	}

	update( dt ) {

		if ( ! this.active ) return;
		this.time += dt;
		if ( this.camera.aspect ) this.aspect = this.camera.aspect;

		if ( this.zoomDir !== 0 ) {

			this.zoomK = Math.min( 1, Math.max( 0, this.zoomK + this.zoomDir * dt / ZOOM_TIME ) );
			if ( this.zoomDir < 0 && this.zoomK <= 0 ) { this.zoomName = null; this.zoomDir = 0; }

		}

		this._updateHead( dt );
		this._marsHead( dt );
		if ( this.cueLit ) {

			// the status ring: dim at rest, bright while he speaks and while someone is in reach and looking his way
			this.marsNear = Math.max( 0, this.marsNear - dt );
			const lit = this.screens.mars.talk > 0 || this.marsNear > 0;
			this.cueLit.visible = lit;
			this.cueRest.visible = ! lit;

		}

		for ( const k of SCREEN_KEYS ) {

			const s = this.screens[ k ];
			s.update( dt );
			const gap = k === this.zoomName ? UPLOAD_EVERY_ZOOMED : UPLOAD_EVERY;
			if ( this.time - this.last[ k ] < gap && this.last[ k ] >= 0 ) continue;
			if ( ! s.draw() ) continue;
			this.last[ k ] = this.time;
			GPU.queue.copyExternalImageToTexture( { source: s.canvas }, { texture: this.tex[ k ].getGPU() }, [ s.canvas.width, s.canvas.height ] );
			generateMipmaps( this.tex[ k ] );

		}

	}

	// ---- walking: the proximity prompt ---------------------------------------------------------------

	// the nearest thing the walking player can use now: Mars ( his body, aimed at his screen ) or a screen. Within REACH of the
	// eye and within VIEW_HALF of the view centre. Returns { key, text, name } or null; allocates nothing but the result.
	interactTarget() {

		if ( ! this.active || ! this.walking ) return null;
		const eye = this.eye;
		_fw.set( 0, 0, - 1 ).applyQuaternion( this.headQuat );
		const lim = Math.cos( VIEW_HALF );
		let best = null, bd = REACH;
		for ( const k of SCREEN_KEYS ) {

			const q = this.quads[ k ];
			if ( ! q ) continue;
			// nearest point of the quad ( or of Mars' body box ) to the eye, and the point to aim at
			let dist, cosA;
			if ( k === 'mars' ) {

				_v.copy( eye ).sub( MARS.base );
				const lx = Math.max( - MARS.halfW, Math.min( MARS.halfW, _v.dot( MARS.right ) ) );
				const ly = Math.max( 0, Math.min( MARS.h, _v.y ) );
				const ln = Math.max( - MARS.d / 2, Math.min( MARS.d / 2, _v.dot( MARS.normal ) ) );
				_n.copy( MARS.base ).addScaledVector( MARS.right, lx ).addScaledVector( MARS.normal, ln );
				_n.y = MARS.base.y + ly;

			} else {

				_v.copy( eye ).sub( q.center );
				const lx = Math.max( - q.w / 2, Math.min( q.w / 2, _v.dot( q.right ) ) ), ly = Math.max( - q.h / 2, Math.min( q.h / 2, _v.dot( q.up ) ) );
				_n.copy( q.center ).addScaledVector( q.right, lx ).addScaledVector( q.up, ly );

			}

			dist = _n.distanceTo( eye );
			if ( dist > bd ) continue;
			// in view: the nearest point or the screen's centre is within the cone
			_v.copy( _n ).sub( eye );
			cosA = dist > 1e-4 ? _v.dot( _fw ) / dist : 1;
			_v.copy( q.center ).sub( eye );
			const cl = _v.length();
			cosA = Math.max( cosA, cl > 1e-4 ? _v.dot( _fw ) / cl : 1 );
			if ( cosA < lim ) continue;
			bd = dist;
			best = k;

		}

		if ( best === 'mars' ) this.marsNear = 0.25;
		if ( ! best ) return null;
		const text = best === 'mars' ? 'Talk to Mars' : 'Use ' + ( SCREEN_NAME[ best ] || best );
		return { key: best, text, name: best, dist: bd };

	}

	// E: use what interactTarget() names. Mars says a line; a screen gets a press where the view centre meets it ( its middle
	// if the centre is beside it ). Returns { action } for the App ( null for none ), or null when nothing is in reach.
	interact() {

		const t = this.interactTarget();
		if ( ! t ) return null;
		if ( t.name === 'mars' ) {

			if ( this.onMarsClick ) this.onMarsClick();
			return { action: null, target: t };

		}

		const q = this.quads[ t.name ];
		let u = 0.5, v = 0.5;
		_fw.set( 0, 0, - 1 ).applyQuaternion( this.headQuat );
		const dn = _fw.dot( q.normal );
		if ( dn < - 1e-4 ) {

			const tt = _v.copy( q.center ).sub( this.eye ).dot( q.normal ) / dn;
			if ( tt > 0 ) {

				_v.copy( this.eye ).addScaledVector( _fw, tt ).sub( q.center );
				const lx = _v.dot( q.right ), ly = _v.dot( q.up );
				if ( Math.abs( lx ) <= q.w / 2 && Math.abs( ly ) <= q.h / 2 ) { u = lx / q.w + 0.5; v = 0.5 - ly / q.h; }

			}

		}

		return { action: this.screens[ t.name ].hit( u, v ) || null, target: t };

	}

	// ---- picking ------------------------------------------------------------------------------------

	// ray through the pointer, ship space ( origin = the camera, direction unit )
	_ray( x, y, w, h ) {

		this.aspect = w / h;
		const th = Math.tan( this.camera.fov * DEG / 2 );
		_dir.set( ( x / w * 2 - 1 ) * th * this.aspect, ( 1 - y / h * 2 ) * th, - 1 ).normalize().applyQuaternion( this.headQuat );
		_o.copy( this.eye );

	}

	// nearest screen under the ray, with ( u, v ) from the top left; Mars' body counts as the 'mars' screen
	_pick( x, y, w, h ) {

		this._ray( x, y, w, h );
		let best = null, bt = 1e9;
		for ( const k of SCREEN_KEYS ) {

			const q = this.quads[ k ];
			const dn = _dir.dot( q.normal );
			if ( dn >= - 1e-4 ) continue;
			const t = _v.copy( q.center ).sub( _o ).dot( q.normal ) / dn;
			if ( t <= 0 || t >= bt ) continue;
			_v.copy( _o ).addScaledVector( _dir, t ).sub( q.center );
			const lx = _v.dot( q.right ), ly = _v.dot( q.up );
			if ( Math.abs( lx ) > q.w / 2 || Math.abs( ly ) > q.h / 2 ) continue;
			bt = t;
			best = { name: k, u: lx / q.w + 0.5, v: 0.5 - ly / q.h, t, body: false };

		}

		// Mars' body: his front plane, across the width of his shoulders and hips
		{

			const dn = _dir.dot( MARS.normal );
			if ( dn < - 1e-4 ) {

				_v.copy( MARS.base ).addScaledVector( MARS.normal, MARS.d / 2 );
				const t = _v.sub( _o ).dot( MARS.normal ) / dn;
				if ( t > 0 && t < bt ) {

					_v.copy( _o ).addScaledVector( _dir, t ).sub( MARS.base );
					const lx = _v.dot( MARS.right ), ly = _v.y;
					if ( Math.abs( lx ) <= MARS.halfW && ly >= 0 && ly <= MARS.h ) best = { name: 'mars', u: - 1, v: - 1, t, body: true };

				}

			}

		}

		return best;

	}

	_hover( name, u, v ) {

		if ( this.hoverName && this.hoverName !== name ) this.screens[ this.hoverName ].hover( - 1, - 1 );
		this.hoverName = name;
		if ( name ) this.screens[ name ].hover( u, v );

	}

	pointerDown( x, y, w, h, button = 0 ) {

		if ( ! this.active || button !== 0 ) return { action: null, consumed: false };
		this.down = { x, y, px: x, py: y, moved: 0 };
		return { action: null, consumed: true };

	}

	pointerMove( x, y, w, h ) {

		if ( ! this.active ) return { action: null, consumed: false, cursor: '' };
		const d = this.down;
		if ( d ) {

			d.moved = Math.max( d.moved, Math.hypot( x - d.x, y - d.y ) );
			if ( ! this.zoomName && ! this.walking && d.moved >= 3 ) {

				// grab the view: dragging right turns the head left, like a panorama
				this.yawT = Math.min( YAW_LIM, Math.max( - YAW_LIM, this.yawT - ( x - d.px ) * DRAG_RAD_PER_PX ) );
				this.pitchT = Math.min( PITCH_MAX, Math.max( PITCH_MIN, this.pitchT + ( y - d.py ) * DRAG_RAD_PER_PX ) );

			}

			d.px = x; d.py = y;
			this.cursor = this.zoomName ? 'default' : 'grabbing';
			return { action: null, consumed: true, cursor: this.cursor };

		}

		if ( this.walking ) { this._hover( null, 0, 0 ); this.cursor = ''; return { action: null, consumed: true, cursor: '' }; } // on foot the E prompt is the way in
		const hit = this._pick( x, y, w, h );
		if ( hit && ! hit.body ) this._hover( hit.name, hit.u, hit.v ); else this._hover( null, 0, 0 );
		this.cursor = hit ? 'pointer' : this.zoomName ? 'default' : 'grab';
		return { action: null, consumed: true, cursor: this.cursor };

	}

	pointerUp( x, y, w, h, button = 0 ) {

		const d = this.down;
		this.down = null;
		if ( ! this.active || ! d || button !== 0 ) return { action: null, consumed: !! d };
		if ( d.moved >= CLICK_SLOP || this.walking ) return { action: null, consumed: true }; // a click does not use things on foot: E does

		const hit = this._pick( x, y, w, h );
		if ( ! hit ) {

			if ( this.zoomName ) this.zoomTo( null );
			return { action: null, consumed: true };

		}

		if ( ! hit.body ) {

			const action = this.screens[ hit.name ].hit( hit.u, hit.v );
			if ( action ) return { action, consumed: true };

		}

		if ( hit.name === 'mars' && this.onMarsClick ) this.onMarsClick(); // a tap on Mars: he says something
		if ( this.zoomName !== hit.name || this.zoomDir < 0 ) this.zoomTo( hit.name );
		return { action: null, consumed: true };

	}

	// wheel over the worlds screen scrolls it
	wheel( x, y, dy, w, h ) {

		if ( ! this.active ) return false;
		const hit = this._pick( x, y, w, h );
		if ( ! hit || hit.name !== 'worlds' ) return false;
		this.screens.worlds.wheel( dy );
		return true;

	}

}

void _q;
