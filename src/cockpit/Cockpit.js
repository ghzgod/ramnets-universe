import './tarsPlace.js'; // first: it sets the Tars numbers the cockpit materials bake into their shaders
import { Mesh, Vector3, Quaternion, Euler, Matrix4, BufferGeometry, Float32BufferAttribute } from '../engine/index.js';
import { Texture } from '../engine/gpu/Texture.js';
import { GPU } from '../engine/gpu/GPU.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { createScreens } from './screens/index.js';
import { TARS, DEG, cockpitView } from './layout.js';
import { screenMaterial } from './CockpitMaterials.js';
import { COCKPIT_EYE } from '../ship/ShipGeometry.js';
import * as SHIP_GEO from '../ship/ShipGeometry.js';
import { TarsRig } from './TarsRig.js';

const SCREEN_KEYS = [ 'worlds', 'nav', 'flight', 'galaxy', 'clocks', 'tars' ];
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
// by src/cockpit/screens and uploaded to GPU textures when they repaint, Tars, the head, the pointer and the zoom.
//
//   const cockpit = new Cockpit( { ship, camera } );  shipCamera.cockpit = cockpit;
//   each frame ( cockpit mode ):  cockpit.update( dt )
//   pointer:  const { action, consumed } = cockpit.pointerDown / pointerMove / pointerUp( x, y, viewW, viewH, button )
export class Cockpit {

	constructor( { ship, camera, dpr = 1 } ) {

		ship.build();
		this.ship = ship;
		this.camera = camera;
		this.screens = createScreens( { dpr } );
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
			// TARS' display is a node of his model ( TarsRig builds its material on this texture )
			if ( k !== 'tars' ) this.meshes[ k ] = ship.addInterior( 'cockpit_screen_' + k, new Mesh( quadGeometry( q, false ), screenMaterial( k, t ) ) );

		}

		this._buildTars();
		this._updateHead( 0 );

	}

	// Tars is public/tars/tars.glb ( loadTarsModel ). Nothing turns: while his audio plays the rig shifts the segments of the model
	// a few degrees and centimetres.
	_buildTars() {

		this.rig = new TarsRig( { reduced: typeof matchMedia === 'function' && matchMedia( '(prefers-reduced-motion: reduce)' ).matches } );
		this.tarsNear = 0; // seconds since the player was last in reach and looking his way

	}

	// public/tars/tars.glb: his body and display ( the display mesh carries the TARS screen texture )
	async loadTarsModel() {

		if ( this._tarsModelP ) return this._tarsModelP;
		this._tarsModelP = ( async () => {

			if ( ! this.rig || ! this.tex.tars ) return null;
			const model = await this.rig.load( this.ship, this.tex.tars, new URL( 'tars/tars.glb', document.baseURI ).href );
			if ( ! model ) return null;
			for ( const { mesh } of model.meshes ) this.ship.addInterior( 'tars_model_' + this.ship.eyeMeshes.length, mesh );
			this.tarsModel = model;
			return model;

		} )().catch( () => null );
		return this._tarsModelP;

	}

	// Tars' segments: shifted a few degrees and centimetres while his audio plays, eased, never turned toward the player
	_tarsMotion( dt ) {

		const sc = this.screens.tars;
		this.rig.update( dt, sc.speaking, sc.level );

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
		if ( this.rig ) this._tarsMotion( dt );
		this.tarsNear = Math.max( 0, this.tarsNear - dt );

		for ( const k of SCREEN_KEYS ) {

			const s = this.screens[ k ];
			s.update( dt );
			if ( this.tex[ k ].width !== s.canvas.width || this.tex[ k ].height !== s.canvas.height ) { this.tex[ k ].resize( s.canvas.width, s.canvas.height ); this.last[ k ] = - 1; }
			const gap = k === this.zoomName ? UPLOAD_EVERY_ZOOMED : UPLOAD_EVERY;
			if ( this.time - this.last[ k ] < gap && this.last[ k ] >= 0 ) continue;
			if ( ! s.draw() ) continue;
			this.last[ k ] = this.time;
			GPU.queue.copyExternalImageToTexture( { source: s.canvas }, { texture: this.tex[ k ].getGPU() }, [ s.canvas.width, s.canvas.height ] );
			generateMipmaps( this.tex[ k ] );

		}

	}

	// ---- walking: the proximity prompt ---------------------------------------------------------------

	// the nearest thing the walking player can use now: Tars ( his body, aimed at his screen ) or a screen. Within REACH of the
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
			// nearest point of the quad ( or of Tars' body box ) to the eye, and the point to aim at
			let dist, cosA;
			if ( k === 'tars' ) {

				_v.copy( eye ).sub( TARS.base );
				const lx = Math.max( - TARS.halfW, Math.min( TARS.halfW, _v.dot( TARS.right ) ) );
				const ly = Math.max( 0, Math.min( TARS.h, _v.y ) );
				const ln = Math.max( - TARS.d / 2, Math.min( TARS.d / 2, _v.dot( TARS.normal ) ) );
				_n.copy( TARS.base ).addScaledVector( TARS.right, lx ).addScaledVector( TARS.normal, ln );
				_n.y = TARS.base.y + ly;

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

		if ( best === 'tars' ) this.tarsNear = 0.25;
		if ( ! best ) return null;
		const loading = best === 'tars' && !! this.tarsLoading && this.tarsLoading(); // the voice is still loading: the pill says so and E does nothing
		const text = best === 'tars' ? ( loading ? 'Loading' : 'Talk to TARS' ) : 'Use ' + ( SCREEN_NAME[ best ] || best );
		return { key: loading ? 'tars-loading' : best, text, name: best, dist: bd, loading };

	}

	// E: use what interactTarget() names. Tars says a line ( nothing while his voice loads ); a screen gets a press where the view centre meets it ( its middle
	// if the centre is beside it ). Returns { action } for the App ( null for none ), or null when nothing is in reach.
	interact() {

		const t = this.interactTarget();
		if ( ! t ) return null;
		if ( t.name === 'tars' ) {

			if ( ! t.loading && this.onTarsClick ) this.onTarsClick();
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

	// nearest screen under the ray, with ( u, v ) from the top left; Tars' body counts as the 'tars' screen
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

		// Tars' body: his front plane, across the width of his shoulders and hips
		{

			const dn = _dir.dot( TARS.normal );
			if ( dn < - 1e-4 ) {

				_v.copy( TARS.base ).addScaledVector( TARS.normal, TARS.d / 2 );
				const t = _v.sub( _o ).dot( TARS.normal ) / dn;
				if ( t > 0 && t < bt ) {

					_v.copy( _o ).addScaledVector( _dir, t ).sub( TARS.base );
					const lx = _v.dot( TARS.right ), ly = _v.y;
					if ( Math.abs( lx ) <= TARS.halfW && ly >= 0 && ly <= TARS.h ) best = { name: 'tars', u: - 1, v: - 1, t, body: true };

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

		if ( hit.name === 'tars' && this.onTarsClick && ! ( this.tarsLoading && this.tarsLoading() ) ) this.onTarsClick(); // a tap on Tars: he says something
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
