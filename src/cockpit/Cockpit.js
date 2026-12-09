import './marsPlace.js'; // first: it sets the Mars numbers the cockpit materials bake into their shaders
import { Mesh, Vector3, Quaternion, Euler, Matrix4, BufferGeometry, Float32BufferAttribute } from '../engine/index.js';
import { Texture } from '../engine/gpu/Texture.js';
import { GPU } from '../engine/gpu/GPU.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { createScreens } from './screens/index.js';
import { MARS, DEG, cockpitView } from './layout.js';
import { screenMaterial, letterMaterial } from './CockpitMaterials.js';
import { COCKPIT_EYE } from '../ship/ShipGeometry.js';
import * as SHIP_GEO from '../ship/ShipGeometry.js';
import { buildMarsSlab, buildMarsCue } from './CockpitBuild.js';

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
			const mat = k === 'mars' ? screenMaterial( k, t, { seam: MARS.gap, width: q.w } ) : screenMaterial( k, t );
			this.meshes[ k ] = ship.addInterior( 'cockpit_screen_' + k, new Mesh( quadGeometry( q, false ), mat ) );

		}

		// MARS lettering: baked once into a small canvas ( Michroma ), amber paint on the second slab
		this._buildLettering();

		this._buildMarsSlabs();
		const mm = ship.cockpitMaterials && ship.cockpitMaterials.mars;
		if ( mm && mm.uploadStencil ) mm.uploadStencil(); // the stencilled name on his side
		this._updateHead( 0 );

	}

	// Mars as four meshes instead of the ship's merged one, so two slabs can slide a few millimetres at idle
	_buildMarsSlabs() {

		const ship = this.ship;
		const merged = ship.parts.cockpit_mars;
		if ( ! merged ) { this.slabs = []; return; }
		ship.group.remove( merged );
		delete ship.parts.cockpit_mars;
		this.slabs = [ 0, 1, 2, 3 ].map( ( i ) => ship.addInterior( 'cockpit_mars_' + i, new Mesh( buildMarsSlab( i ), merged.material ) ) );
		const lamps = ship.cockpitMaterials.lamps;
		this.cueRest = ship.addInterior( 'cockpit_mars_cue_rest', new Mesh( buildMarsCue( 0.2 ), lamps ) );
		this.cueLit = ship.addInterior( 'cockpit_mars_cue_lit', new Mesh( buildMarsCue( 1 ), lamps ) );
		this.idle = { next: 6 + Math.random() * 4, t: - 1, sign: 1, a: 0, b: 3 }; // seconds to the next shift, progress of the current one

	}

	// Mars' idle: every 8 to 12 s the two outer slabs slide against each other ( up to 4 mm, eased, out and back )
	_marsIdle( dt ) {

		const m = this.idle;
		if ( ! m || ! this.slabs.length ) return;
		if ( m.t < 0 ) {

			m.next -= dt;
			if ( m.next > 0 ) return;
			m.t = 0;
			m.sign = - m.sign;

		}

		m.t += dt / 2.4;
		const k = Math.min( 1, m.t );
		const w = Math.sin( k * Math.PI ); // 0 -> 1 -> 0
		const e = w * w * ( 3 - 2 * w );
		this.slabs[ m.a ].position.y = m.sign * 0.004 * e;
		this.slabs[ m.b ].position.y = - m.sign * 0.0025 * e;
		if ( k >= 1 ) { m.t = - 1; m.next = 8 + Math.random() * 4; this.slabs[ m.a ].position.y = 0; this.slabs[ m.b ].position.y = 0; }

	}

	_buildLettering() {

		const w = 64, h = 512;
		const canvas = document.createElement( 'canvas' );
		canvas.width = w;
		canvas.height = h;
		const draw = () => {

			const c = canvas.getContext( '2d' );
			c.clearRect( 0, 0, w, h );
			c.save();
			c.translate( w / 2, h / 2 );
			c.rotate( - Math.PI / 2 );
			c.fillStyle = '#fff';
			c.textAlign = 'center';
			c.textBaseline = 'middle';
			c.font = "400 38px 'Michroma', 'Barlow', sans-serif";
			c.letterSpacing = '18px';
			c.fillText( 'MARS', 9, 2 );
			c.restore();

		};

		draw();
		const t = this.letterTex = new Texture( { label: 'mars lettering', width: w, height: h, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ], mips: true, sampler: 'anisoClamp' } );
		const up = () => {

			GPU.queue.copyExternalImageToTexture( { source: canvas }, { texture: t.getGPU() }, [ w, h ] );
			generateMipmaps( t );

		};

		t.getGPU();
		this._letterUpload = () => { draw(); up(); };
		this._letterPending = true;
		document.fonts?.load( "400 38px 'Michroma'" ).then( () => { this._letterPending = true; } ).catch( () => {} );

		// a strip on slab 2, lower half, reading upward
		const slabX = ( 1 - 1.5 ) * MARS.pitch;
		const c = MARS.base.clone().addScaledVector( MARS.right, slabX ).addScaledVector( MARS.normal, MARS.d / 2 + 0.0008 );
		c.y = MARS.base.y + MARS.h * ( 1 - 0.78 );
		const q = { center: c, right: MARS.right, up: new Vector3( 0, 1, 0 ), normal: MARS.normal, w: 0.056, h: 0.448 };
		this.ship.addInterior( 'cockpit_lettering', new Mesh( quadGeometry( q, true ), letterMaterial( t ) ) );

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
			this._letterPending = true;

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
		this._marsIdle( dt );
		if ( this.cueLit ) {

			const m = this.screens.mars, lit = m.talk > 0 && m.blink;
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

		if ( this._letterPending ) { this._letterPending = false; this._letterUpload(); }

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
				const lx = Math.max( - MARS.pitch * 2, Math.min( MARS.pitch * 2, _v.dot( MARS.right ) ) );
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

		// Mars' body: the front plane of the four slabs
		{

			const dn = _dir.dot( MARS.normal );
			if ( dn < - 1e-4 ) {

				_v.copy( MARS.base ).addScaledVector( MARS.normal, MARS.d / 2 );
				const t = _v.sub( _o ).dot( MARS.normal ) / dn;
				if ( t > 0 && t < bt ) {

					_v.copy( _o ).addScaledVector( _dir, t ).sub( MARS.base );
					const lx = _v.dot( MARS.right ), ly = _v.y;
					if ( Math.abs( lx ) <= MARS.pitch * 2 && ly >= 0 && ly <= MARS.h ) best = { name: 'mars', u: - 1, v: - 1, t, body: true };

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
