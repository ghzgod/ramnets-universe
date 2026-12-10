import { Engine } from './engine/Engine.js';
import { GPU } from './engine/gpu/GPU.js';
import { Texture } from './engine/gpu/Texture.js';
import { FrameUniforms, G } from './engine/render/Frame.js';
import { Vector2, Vector3, Quaternion, Euler, MathUtils } from './engine/math/index.js';
import { Input } from './core/Input.js';
import { FlyCamera } from './player/FlyCamera.js';
import { Starfield } from './render/Starfield.js';
import { Blackbody } from './render/Blackbody.js';
import { Trace } from './render/Trace.js';
import { SpacePost } from './post/SpacePost.js';
import { Ship } from './ship/Ship.js';
import { ShipRenderer, applyDiskLight } from './ship/ShipRenderer.js';
import { ShipCamera } from './ship/ShipCamera.js';
import { ShipControl } from './ship/ShipControl.js';
import { World } from './world/World.js';
import { ShipFlight } from './flight/ShipFlight.js';
import { EarthClock } from './flight/earthClock.js';
import { setTideUniforms } from './ship/ShipMaterials.js';
import { SpaceAudio, TRACKS } from './audio/SpaceAudio.js';
import { TarsVoice } from './audio/TarsVoice.js';
import { TARS_CALLS } from './audio/tarsLines.js';
import { Cockpit } from './cockpit/Cockpit.js';
import { plotRadius } from './cockpit/screens/NavScreen.js';
import { formatTide } from './cockpit/screens/FlightScreen.js';
import { startFeed } from './data/feed.js';
import { loadHome } from './data/home.js';
import { withSpecial } from './data/special.js';
import { loadGalaxy, indexGraph, loadUncharted, registerSystem, rateLimitMessage } from './data/galaxy.js';
import { UI } from './ui/UI.js';
import { HudLayer } from './ui/HudLayer.js';
import { Nav } from './nav/Nav.js';
import { TagPass } from './render/TagPass.js';
import { setSpin, kerrParams } from './physics/kerr.js';
import * as K from './physics/kerrCPU.js';
import { circularClockRate, zamoOrbitalSpeed } from './physics/orbits.js';

// GPU frame time the adaptive quality aims for (ms). Every step re-creates the internal targets, so it is calm:
// a 2 s window median over 1.3 x target jumps at once to the rung that should fit ( 2 s apart at most ); between 1 x and 1.3 x it takes
// 3 consecutive windows to step one rung; up only after 6 s well under target, never while moving, and never twice within 4 s
const TARGET_MS = 16.5;
const JUMP_OVER = 1.3, JUMP_AIM = 0.85, JUMP_GAP_MS = 2000, JUDGE_DELAY_MS = 1000;
const STEPS_REST = 600, STEPS_MOVING = 300, STEPS_CUT_REST = 450, STEPS_CUT_MOVING = 220; // Trace.js defaults and the last rung's budget
const PLUNGE_R = 3; // M: an explore camera inside this radius ( the photon sphere region ) hands over to the ship's flight model
const PLUNGE_BETA_MAX = 0.5; // the camera's speed in c at the handoff is capped here
const SCALE_MIN = 0.5, SCALE_MAX = 1;
const SCALE_WINDOW_MS = 2000, SCALE_DOWN_WINDOWS = 3, SCALE_UP_MS = 6000, SCALE_GAP_MS = 4000, SCALE_UP_FRAC = 0.6;
const GPU_SAMPLE_EVERY = 4; // frames between GPU time samples
const GPU_WINDOW = 8; // samples per median ( about 32 frames )

const floor05 = ( v ) => Math.floor( v * 20 + 1e-6 ) / 20;
// the quality ladder, best first: output dpr D with scale 1 .. 0.5, then dpr 1.5 and dpr 1 ( where D is above them ) from the scale that
// keeps the internal pixel count continuous, then a last rung at dpr 1, scale 0.5 with the trace's step budget cut. pinned ( ?dpr ): only D.
// cockpit: the craft is drawn at output resolution whatever the scale, so the ladder gives up trace steps first ( one rung at full
// scale with the step budget cut ) and only then render scale; every later rung keeps the cut.
export function buildLadder( D, pinned = false, cockpit = false ) {

	const L = [];
	if ( cockpit ) L.push( { dpr: D, scale: 1, cut: false } );
	for ( let s = 20; s >= 10; s -- ) L.push( { dpr: D, scale: s / 20, cut: cockpit } );
	let last = D * 0.5;
	for ( const d of pinned ? [] : [ 1.5, 1 ].filter( ( x ) => D > x ) ) {

		const s0 = Math.round( Math.min( 1, Math.max( 0.5, floor05( last / d ) ) ) * 20 );
		for ( let s = s0; s >= 10; s -- ) L.push( { dpr: d, scale: s / 20, cut: cockpit } );
		last = d * 0.5;

	}

	L.push( { dpr: pinned ? D : 1, scale: 0.5, cut: true } );
	return L;

}

const rungPixels = ( r ) => ( r.dpr * r.scale ) ** 2;
const DT_MIN = 1 / 240, DT_MAX = 1 / 20, DT_EMA = 2 / ( 8 + 1 ); // the simulation's smoothed dt: an EMA over about 8 frames
// simulation time in M per real second
const TIME_RATE = 10;
// the free views ( no ship ) run the world's coordinate time at a fixed, calm rate: a planet at the inner edge turns about 2 deg per second
const FREE_TIME_RATE = 2;
const FLY_SECONDS = 2.5; // the onFly glide
const FLY_BODY_RADII = 6; // viewpoint distance from the body
const CLICK_SLOP = 5; // px: less movement than this is a click, not a drag
const HOVER_EVERY = 4; // frames between hover picks
const FLIGHT_HZ = 8; // the cockpit's flight and clock screens
const NAV_EVERY = 0.25; // s between the bodies' plot checks
const NAV_PX = 0.5; // canvas px: a body or the craft must move this far before the nav screen repaints
const NAV_S = 4, NAV_CX = 127, NAV_SQ = 22 / 96; // NavScreen's canvas scale, centre and ellipse squash
const REVEAL_FRAMES = 3, REVEAL_MAX_MS = 6000;
const HOME = 'Ramnet-Lab';
const VIEW_KEYS = [ [ 'Digit1', 'cockpit' ], [ 'Numpad1', 'cockpit' ], [ 'Digit2', 'chase' ], [ 'Numpad2', 'chase' ], [ 'Digit3', 'explore' ], [ 'Numpad3', 'explore' ] ];
const TRAVEL_DIVE = 1.6, TRAVEL_THROAT = 0.3, TRAVEL_EMERGE = 1.6, TRAVEL_ABORT = 0.6; // s: about 3.5 s in all
const TRAVEL_FOV = 0.45; // the field of view at the throat, as a fraction of the mode's own
const TRAVEL_DIM = 0.35; // exposure at the midpoint
const SPACE_REF_LUM = 0.012, SPACE_MAX_EXPOSURE = 2.0; // SpacePost's own auto exposure defaults
const COCKPIT_REF_LUM = 0.05, CABIN_REF_LUM = 0.06, COCKPIT_MAX_EXPOSURE = 24; // the lit cabin meters like an interior
const WORMHOLE_TRIGGER = 1.5; // body radii
const LABELS_KEY = 'ru.labels';
const FORECAST_BUDGET_MS = 1; // main-thread time per frame for the escape forecast ( a full one can take 10 ms )
const readLabels = () => { try { return localStorage.getItem( LABELS_KEY ) === '1'; } catch { return false; } };
const MOVE_KEYS = [ 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space' ];
const easeInOut = ( t ) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow( - 2 * t + 2, 3 ) / 2;
const lerpAngle = ( a, b, t ) => a + Math.atan2( Math.sin( b - a ), Math.cos( b - a ) ) * t;

// the snapshot data when the live merge fails ( the unauthenticated API limit answers 403 ): never an uncaught error
async function homeData() {

	try {

		return await loadHome();

	} catch {

		const snap = await ( await fetch( './data/home.json' ) ).json();
		for ( const r of snap.repos ) r.kind = r.fork ? 'fork' : 'planet';
		return { account: snap.account, repos: withSpecial( snap.repos ), built: snap.built, live: false };

	}

}

async function galaxyData() {

	try {

		return await loadGalaxy();

	} catch {

		return indexGraph( await ( await fetch( './data/graph.json' ) ).json() );

	}

}

const _offQ = new Quaternion();
const _offA = new Quaternion();
const _tmp = new Vector3(), _tmp2 = new Vector3(), _tmp3 = new Vector3();

// Ramnets Universe: engine, camera, input, sky, post chain and the interface. One frame is recorded like
// Tidewater's: beginFrame (internal size, TAA jitter, camera uniforms), the scene (the Kerr tracer, the craft),
// the HUD composited into the HDR frame, the post chain into the canvas, endFrame, one submit.
export class App {

	constructor( container ) {

		this.container = container;
		this.adaptive = true;
		this.renderScale = 1;
		this.gpuMs = undefined; // smoothed GPU time of a frame (ms)
		this._lastScaleChange = 0;
		this._judgeAt = Infinity; // performance.now() from which the quality controller judges ( set 1 s after the reveal )
		this._ladder = [ { dpr: 1, scale: 1, cut: false } ];
		this._rung = 0;
		this._plungeFrom = null;
		this._prevCam = new Vector3();
		this._havePrevCam = false;
		this._gpuStart = 0;
		this._gpuPending = false;
		this._gpuWin = new Float32Array( GPU_WINDOW );
		this._gpuN = 0;
		this._sorted = new Float32Array( GPU_WINDOW );
		this._winStart = 0; // the current 2 s scale window
		this._winMeds = []; // the sample medians seen in it
		this._overRun = 0; // consecutive windows over target
		this._underSince = 0;
		this._lastMoveT = 0;
		this._prevSpeedC = 0;
		this._moving = false;
		this._sdt = 0; // smoothed simulation dt
		this._readD = NaN;
		this._readC = NaN;
		this._fwdA = [ 0, 0, 0 ];
		this._upA = [ 0, 0, 0 ];
		this._flightCtl = { forward: this._fwdA, up: this._upA, throttle: 0, afterburner: false };
		this._shipS = { speedC: 0, radiusM: 0, rHorizon: 0, rPhoton: 0, rIsco: 0, thrust: 0, shipClock: 0, outsideClock: 0, earthRatio: 1, warn: 'none', nearest: null, bearingDeg: 0, course: null, tide: null, fpm: null, cockpit: false };
		this._nearest = { name: '', dist: 0 };
		this._fpm = { x: 0, y: 0 };
		this._onGpuDone = () => {

			this._gpuPending = false;
			this._onGpuSample( performance.now() - this._gpuStart );

		};
		this._v = new Vector2();
		this.clockPaused = false; // the galaxy chart is open
		this.selected = - 1; // body index
		this.hoverId = - 1;
		this._hoverXY = null;
		this._hoverBusy = false;
		this._clickBusy = false;
		this._down = null;
		this._fly = null; // { index, t, from: { pos, yaw, pitch } }
		this._thrust = 0;
		this._prevShipPos = new Vector3();
		this._shipVel = new Vector3();
		this._hasPrevShip = false;
		this._lostShown = false;
		this.tags = [];
		this.labels = readLabels(); // planet labels ( key L ), kept in localStorage 'ru.labels'
		this.cockpit = null;
		this.tarsVoice = null;
		this.course = null; // name of the laid-in course
		this._courseIdx = - 1;
		this._courseS = { name: '', bearingDeg: 0 };
		this._flightT = 1; // s since the last flight and clock screen update
		this._navT = 1;
		this._flightQ = { speedC: 0, radiusM: 0, tideGPerM: 0, hull: 'OK', spin: 0, proximity: 0, warn: false };
		this._navList = [];
		this._navPos = []; // plotted canvas px of each listed body: x0, y0, x1, y1 ...
		this._navShip = { angle: 0, r: 12 };
		this._navShipPx = [ NaN, NaN ];
		this.revealed = false;
		this._travel = null; // the wormhole jump in progress: { login, phase, t, ... }
		this.travelPhases = []; // the phases the last jump went through, in order
		this._fovBase = null;
		this._wormBlock = '';
		this._jumps = []; // Tars lines for the jumps made, kept across a feed refresh

	}

	async init() {

		const qs = new URLSearchParams( location.search );
		const dataLoading = Promise.all( [ homeData(), galaxyData() ] ); // network, overlaps the GPU setup below
		const engine = this.engine = new Engine( this.container );
		await engine.init();
		// black-screen guard: the canvas stays hidden behind a dark loading state until the pipelines have compiled and a few
		// frames have been presented ( see _revealWhenReady ), so a first present before shader compile is never seen
		this._bootEl = this._bootCover( engine.canvas );
		// output resolution: device pixels (the internal render scale then trades them for speed)
		engine.setRenderScale( qs.has( 'dpr' ) ? Number( qs.get( 'dpr' ) ) || 1 : Math.min( window.devicePixelRatio || 1, 2 ) );

		const camera = this.camera = engine.camera;
		camera.fov = 60;
		camera.near = 0.05;
		camera.far = 5000;
		camera.updateProjectionMatrix();

		this.input = new Input( engine.canvas );
		this.input.onTouch = () => this.ui && this.ui.setTouch( true );
		this.fly = new FlyCamera( camera, engine.canvas, this.input );
		this.fly.setPose( new Vector3( 0, 6, 38 ), 0, Math.atan2( - 6, 38 ) ); // looking at the origin

		// the scene's internal-resolution targets (sized by the post chain every frame)
		// 'render' too: the craft is drawn into the same colour and velocity targets after the trace
		this.color = new Texture( { label: 'scene color', format: 'rgba16float', usage: [ 'sample', 'storage', 'render', 'copySrc' ] } );
		this.velocity = new Texture( { label: 'scene velocity', format: 'rgba16float', usage: [ 'sample', 'storage', 'render' ] } );
		this.depth = new Texture( { label: 'scene depth', format: 'depth32float', usage: [ 'sample', 'render', 'copySrc' ] } );

		this.starfield = new Starfield( { seed: qs.has( 'seed' ) ? Number( qs.get( 'seed' ) ) : 0, size: 2048 } );
		this.starfield.bake();
		this.blackbody = new Blackbody(); // for the real tracer's disk
		this.trace = new Trace( { starfield: this.starfield, blackbody: this.blackbody, color: this.color, velocity: this.velocity, depth: this.depth } );
		const [ home, galaxy ] = await dataLoading;
		this.home = home;
		this.timeM = 0;
		this.world = new World( { trace: this.trace, starfield: this.starfield, home, galaxy } );
		this.post = new SpacePost( { camera, color: this.color, depth: this.depth, velocity: this.velocity } );
		this.tagPass = new TagPass();
		this._installHud();
		this._buildUi( home, galaxy );
		this._watchPanels();

		// the player's craft: spawns at ( 0, 4, 40 ) facing the hole; modes explore / chase / cockpit (C)
		this.ship = new Ship( { blackbody: this.blackbody } );
		this.ship.position.set( 0, 4, 40 );
		this.ship.lookAt( new Vector3( 0, 0, 0 ) );
		this.shipRenderer = new ShipRenderer( { engine, ship: this.ship, depth: this.depth } );
		this.post.shipLayer = this.shipRenderer; // drawn at output resolution after the temporal upscale ( SpacePost )
		this.shipControl = new ShipControl( this.ship, this.input );
		// relativistic flight model: owns the craft's position in ship modes ( ShipControl keeps the steering )
		this.flight = new ShipFlight( { startWorld: [ 0, 4, 40 ], timeRate: TIME_RATE } );
		this.clocks = new EarthClock(); // the SHIP clock is the local time of day, the EARTH clock starts equal to it and runs at dtdtau; survives a respawn
		this.shipCamera = new ShipCamera( camera, this.ship );
		this.nav = new Nav( this ); // orbital navigation ( src/nav ): planet gravity, prediction, the ball, the warp drive, the map
		// the first-person cockpit: its screens are drawn by src/cockpit/screens and uploaded when they repaint
		this.galaxy = galaxy;
		// built only on entering cockpit mode ( _ensureCockpit ): nothing of the cockpit is made or uploaded before it is needed
		this.mode = 'explore';
		this.setMode( qs.get( 'mode' ) || 'explore' );
		// a first visit opens in the free-fly view; ?mode=cockpit or ?mode=chase starts aboard
		this._booted = true;
		this._bindPointer( engine.canvas );
		this._initAudio();
		this.ui.setLabels( this.labels );
		if ( ! qs.has( 'ui' ) ) this.ui.setHidden( true ); // the interface starts hidden behind the Controls button ( ?ui=1 shows it )

		this._initQuality( qs );
		if ( qs.has( 'scale' ) ) {

			this.adaptive = false;
			this.setRenderScale( Number( qs.get( 'scale' ) ) || 1 );

		}

		// the fps / gpu / scale text is a debug aid: ?debug=1
		if ( qs.get( 'debug' ) === '1' ) {

			const el = this.fpsEl = document.createElement( 'div' );
			el.style.cssText = 'position:fixed;left:8px;top:6px;z-index:50;font:12px/1 ui-monospace,Menlo,monospace;color:#8a8a8a;pointer-events:none';
			document.body.appendChild( el );

		}

		await GPU.pipelinesReady();
		window.__app = this;
		window.__flight = this.flight;
		window.__resetFlight = () => this.onReturn();
		engine.start( ( dt ) => this._frame( dt ) );
		this._revealWhenReady();

	}

	// ------------------------------------------------------------------ interface

	// ---------------------------------------------------------------- hook points

	// audio: created at boot, the engine sounds start on the first pointer or key press ( browsers need a gesture ), fed every frame
	_initAudio() {

		const a = this.audio = new SpaceAudio();
		if ( this.tarsVoice ) this.tarsVoice.audio = a; // a cockpit opened at boot ( ?mode=cockpit ) is built before the audio
		this._audioS = { proximity: 0, thrust: 0, stress: 0, inside: false };
		a.onMusicError( () => this.ui.setMusicError( true ) );
		a.onTrackChange( ( t ) => this.ui.setTrack( Object.keys( TRACKS ).find( ( k ) => TRACKS[ k ].url === t.url ) ) ); // the Sound panel follows the playlist
		// music is on by default: try now ( browsers that allow autoplay start it at once ), the first gesture starts it otherwise
		if ( this.ui.musicOn ) a.playMusic();
		const idle = window.requestIdleCallback || ( ( f ) => setTimeout( f, 1500 ) );
		idle( () => { try { a.prepare(); } catch { /* no audio device: start() retries on the first gesture */ } } );
		const first = () => {

			window.removeEventListener( 'pointerdown', first, true );
			window.removeEventListener( 'keydown', first, true );
			a.start().catch( () => {} );
			if ( this.ui.musicOn ) a.playMusic(); // resumes the playing track: the playlist may already have moved on

		};

		window.addEventListener( 'pointerdown', first, true );
		window.addEventListener( 'keydown', first, true );

	}

	_audioFrame( dt, shipMode ) {

		const a = this.audio;
		if ( ! a || ! a.started ) return;
		const f = this.flight, st = this._audioS, t = f.tide;
		const r = shipMode ? f.radiusM : this.camera.position.length();
		st.proximity = Math.min( 1, Math.max( 0, 1 - ( r - f.rHorizon ) / 30 ) );
		// S, reverse thrust, is thrust too ( W without Shift reads 0.55 on the plume ); a burn is heard as the engine spools, shift or not
		st.thrust = ! shipMode || ( this.cockpit && this.cockpit.walking ) ? 0 : Math.min( 1, Math.max( 0, this.ship.throttle, - this.shipControl.engine * 0.55 ) ); // follows the spooled engine, not the key
		st.stress = shipMode && t ? Math.min( 1, Math.max( 0, t.tideGPerM / 1e-4 ) ) : 0;
		st.inside = shipMode && !! t && t.phase !== 'outside';
		a.update( st );

	}

	// the Sound button: ambience and music together
	_onSound( on ) {

		this.audio.setMuted( ! on );

	}

	_onMusic( on ) {

		if ( on ) this.audio.playMusic(); else this.audio.pauseMusic();

	}

	_onTrack( key ) {

		this.audio.setTrack( TRACKS[ key ] || TRACKS.main );

	}

	_onVolume( v ) {

		this.audio.setVolume( v );
		this.audio.setMusicVolume( v );

	}

	// the tide: the flight model's readouts drive the hull's vertex uniforms. At the first stretching frame the view goes to
	// chase ( the cockpit would sit inside the stretching hull ), the throttle is cut and Tars speaks. Back outside, the intact ship.
	// explore mode: the free camera inside the photon sphere region ( or crossing it between two frames ) becomes the ship. The flight
	// model is placed at the camera with its velocity, the view switches to chase and the plunge, the tide, the lost screen and the
	// respawn run as in a ship mode; onReturn goes back to explore.
	_plungeCheck() {

		const p = this.camera.position;
		if ( this.mode !== 'explore' || this._travel || this._fly || this.flight.state !== 'flying' ) { this._havePrevCam = false; return; }
		const a = this._prevCam, had = this._havePrevCam;
		let hit = p.length() < PLUNGE_R ? p : null;
		if ( ! hit && had ) {

			// the segment from last frame's position to this one against the sphere of radius PLUNGE_R
			const dx = p.x - a.x, dy = p.y - a.y, dz = p.z - a.z;
			const A = dx * dx + dy * dy + dz * dz, B = 2 * ( a.x * dx + a.y * dy + a.z * dz ), C = a.lengthSq() - PLUNGE_R * PLUNGE_R;
			const disc = B * B - 4 * A * C;
			if ( A > 1e-12 && disc >= 0 ) {

				const t = ( - B - Math.sqrt( disc ) ) / ( 2 * A );
				if ( t >= 0 && t <= 1 ) hit = _tmp.set( a.x + dx * t, a.y + dy * t, a.z + dz * t );

			}

		}

		a.copy( p );
		this._havePrevCam = true;
		if ( ! hit ) return;
		const v = this.fly.velocity, speed = v.length();
		const dir = speed > 1e-3 ? [ v.x / speed, v.y / speed, v.z / speed ] : [ - hit.x, - hit.y, - hit.z ];
		this.flight.setPose( { world: [ hit.x, hit.y, hit.z ], beta: Math.min( PLUNGE_BETA_MAX, speed / TIME_RATE ), dir, observer: 'zamo' } );
		this.ship.quaternion.copy( this.camera.quaternion );
		this.ship.position.copy( hit );
		this._plungeFrom = 'explore';
		this._havePrevCam = false;
		this._lostShown = false;
		this._stretchSeen = false;
		this.setMode( 'chase' );
		this._plungeFrom = 'explore'; // setMode clears it for a manual switch; the handoff is not one

	}

	_tideFrame() {

		const t = this.flight.tide;
		if ( ! t ) return;
		const live = t.phase !== 'outside';
		if ( live || this._tideLive ) setTideUniforms( t );
		this._tideLive = live;
		if ( t.phase === 'stretching' && ! this._stretchSeen ) {

			this._stretchSeen = true;
			this._modeBeforeStretch = this._plungeFrom || this.mode;
			if ( this.mode !== 'chase' ) this.setMode( 'chase' );
			this.ship.throttle = 0;
			if ( this.cockpit ) this.cockpit.screens.tars.say( TARS_CALLS.horizon, 'warn' );

		}

	}

	// ---------------------------------------------------------------- loading cover and the first present

	_bootCover( canvas ) {

		canvas.style.opacity = '0';
		const el = document.createElement( 'div' );
		el.setAttribute( 'role', 'status' );
		el.style.cssText = "position:fixed;inset:0;z-index:5;background:#050607;color:#8f8d86;font:400 13px/1 'Barlow',sans-serif;display:flex;align-items:center;justify-content:center;transition:opacity .4s ease;pointer-events:none";
		el.textContent = 'Starting the engines';
		this.container.appendChild( el );
		return el;

	}

	// a first present can come before the shader compile finishes: reveal only after the pipelines are ready, a few frames
	// have been presented and the GPU has finished them. Later frames are never held.
	async _revealWhenReady() {

		const t0 = performance.now();
		const canvas = this.engine.canvas;
		try {

			await GPU.pipelinesReady();
			const f0 = this.engine.frame;
			while ( this.engine.frame < f0 + REVEAL_FRAMES && performance.now() - t0 < REVEAL_MAX_MS ) await new Promise( ( r ) => setTimeout( r, 16 ) );
			await GPU.pipelinesReady(); // pipelines the first frames created lazily
			await GPU.queue.onSubmittedWorkDone();

		} catch { /* reveal anyway: a black screen is worse than a late shader */ }

		canvas.style.transition = 'opacity .4s ease';
		canvas.style.opacity = '1';
		const el = this._bootEl;
		if ( el ) { el.style.opacity = '0'; setTimeout( () => el.remove(), 450 ); }
		this.revealed = true;
		this._judgeAt = performance.now() + JUDGE_DELAY_MS;

	}

	// ---------------------------------------------------------------- cockpit screens

	// the cockpit, built once on first need: geometry, materials, screen canvases and their data. No feed yet.
	_ensureCockpit() {

		if ( this.cockpit ) return this.cockpit;
		this.cockpit = new Cockpit( { ship: this.ship, camera: this.camera, dpr: this._displayDpr() } );
		this.shipCamera.cockpit = this.cockpit;
		this.cockpit.setActive( this.mode === 'cockpit' );
		// Tars' voice: the pre-rendered clips load now ( the pill reads Loading until the greeting is decoded ); the live model for
		// lines outside the manifest starts at idle after the first frame
		this.tarsVoice = new TarsVoice( this.audio );
		this.tarsVoice.attach( this.cockpit.screens.tars );
		this.tarsVoice.preload();
		this.cockpit.tarsLoading = () => this.tarsVoice.loading;
		const idleT = window.requestIdleCallback || ( ( f ) => setTimeout( f, 1500 ) );
		requestAnimationFrame( () => idleT( () => { if ( this.tarsVoice ) this.tarsVoice.warmLive(); if ( this.cockpit ) this.cockpit.loadTarsModel(); } ) );
		this.cockpit.screens.tars.onSay = ( text ) => { if ( this.mode === 'cockpit' ) this.tarsVoice.say( text ); };
		this.cockpit.onTarsClick = () => { if ( this.mode === 'cockpit' ) this.tarsVoice.click(); };
		this.cockpit.screens.worlds.setWorlds( this._cockpitWorlds(), this.world.login );
		this._galaxyScreen();
		this.galaxy.onFull( () => this._galaxyScreen() );
		return this.cockpit;

	}

	// the data feed polls only once the cockpit has been entered
	_startFeed() {

		if ( this._feed || ! this.cockpit ) return;
		const sc = this.cockpit.screens;
		this._feed = startFeed( { home: this.home, galaxy: this.galaxy, onUpdate: ( items ) => { sc.tars.setFeed( items ); for ( const j of this._jumps ) sc.tars.push( j ); }, onPoll: ( s ) => sc.tars.setLastPoll( s ) } );

	}

	_galaxyScreen() {

		if ( ! this.cockpit ) return;
		const galaxy = this.galaxy;
		const root = galaxy.accounts && galaxy.accounts.get( galaxy.root );
		const followed = root ? ( root.follows || [] ).filter( ( l ) => galaxy.accounts.has( l ) ).length : 0;
		this.cockpit.screens.galaxy.setGalaxy( { systems: galaxy.total || ( galaxy.accounts ? galaxy.accounts.size : 0 ), followed } );

	}

	// the current system's repos in the interface's own shape: the home snapshot, or the planets built from another account's graph entry
	_repoList() {

		if ( this.world.login === HOME ) return this.home.repos || [];
		return this.world.bodies.filter( ( b ) => b.kind === 'planet' || b.kind === 'fork' ).map( ( b ) => {

			const r = b.repo;
			return { name: r.name, fork: false, language: r.lang || '', description: r.d || '', pushed: null, url: r.url || ( r.full ? 'https://github.com/' + r.full : '' ), stars: r.sg || 0, branches: r.moons || [], homepage: '' };

		} );

	}

	_cockpitWorlds() {

		return this._repoList().map( ( r ) => {

			const i = this._bodyIndex( r.name );
			const b = i >= 0 ? this.world.bodies[ i ] : null;
			return { name: r.name, fork: !! r.fork, language: r.language || '', description: r.description || '', pushed: r.pushed || r.pushed_at || null, orbitM: b ? b.params.orbitRadius : 0, url: r.url || r.html_url || '' };

		} );

	}

	// E on foot ( or a tap on the prompt ): use the nearest thing in reach
	_interact() {

		const c = this.cockpit;
		if ( this.mode !== 'cockpit' || ! c || ! c.walking ) return;
		const r = c.interact();
		if ( r && r.action ) this._cockpitAction( r.action );

	}

	// what a screen's {action} asks for
	_cockpitAction( a ) {

		if ( ! a ) return;
		switch ( a.type ) {

			case 'select': this.selectByName( a.name ); if ( this.tarsVoice ) this.tarsVoice.sayRepo( a.name, ( this._repoList().find( ( r ) => r.name === a.name ) || {} ).description ); break;
			case 'fly': this.setCourse( a.name ); break;
			case 'open': if ( /^https?:\/\//i.test( a.url || '' ) ) window.open( a.url, '_blank', 'noopener' ); break;
			case 'chart': this.ui.openChart(); break;

		}

	}

	// lay in a course: the nav screen's course line, the HUD's heading cue, and Tars says so ( silent: no message )
	setCourse( name, silent ) {

		const i = name ? this._bodyIndex( name ) : - 1;
		this.course = i >= 0 ? name : null;
		this._courseIdx = i;
		if ( ! this.cockpit ) return;
		this.cockpit.screens.nav.setCourse( this.course );
		if ( this.course && ! silent ) {

			// the call is assembled from clips with the live distance; the feed shows the plain line
			const tars = this.cockpit.screens.tars, cb = this.world.bodies[ i ];
			tars.push( `Course laid in for ${ name }.` );
			if ( this.mode === 'cockpit' && this.tarsVoice ) this.tarsVoice.sayCourse( name, cb && this.camera ? cb.position.distanceTo( this.camera.position ) : NaN );

		}

	}

	// the screens' data, cheap: nothing here allocates per frame, and a setter that would repaint is only called when the
	// displayed value changed ( flight and clocks at 8 Hz, the plot only when something moved 0.5 canvas px )
	_cockpitFeed( dt ) {

		const sc = this.cockpit.screens, f = this.flight;

		// the craft on the nav plot ( the disk plane: x, z )
		const p = this.ship.position;
		const ns = this._navShip;
		ns.angle = Math.atan2( p.z, p.x );
		ns.r = Math.hypot( p.x, p.z );
		const rho = plotRadius( ns.r ) * NAV_S;
		const sx = NAV_CX * NAV_S + rho * Math.cos( ns.angle ), sy = 42 * NAV_S + rho * NAV_SQ * Math.sin( ns.angle );
		if ( ! ( Math.hypot( sx - this._navShipPx[ 0 ], sy - this._navShipPx[ 1 ] ) <= NAV_PX ) ) { // NaN on the first call counts as moved

			this._navShipPx[ 0 ] = sx; this._navShipPx[ 1 ] = sy;
			sc.nav.setShip( ns );

		}

		this._navT += dt;
		if ( this._navT >= NAV_EVERY ) {

			this._navT = 0;
			this._navBodies( sc.nav );

		}

		this._flightT += dt;
		if ( this._flightT >= 1 / FLIGHT_HZ ) {

			this._flightT = 0;
			const rH = f.rHorizon, r = f.radiusM;
			const warn = f.warn !== 'none' && f.warn !== undefined;
			const hull = f.state === 'lost' ? 'LOST' : f.state === 'stretching' ? 'FAILING' : warn ? 'STRAIN' : 'OK';
			const proximity = r <= rH ? 1 : Math.max( 0, Math.min( 1, 1 - Math.log( r / rH ) / Math.log( 40 / rH ) ) );
			// rounded to what the screen prints ( and to the bar's pixels ), so a value that changes below the display does not repaint
			const q = this._flightQ;
			q.speedC = Number( f.speedC.toFixed( f.speedC >= 0.995 ? 3 : 2 ) );
			q.radiusM = Number( r.toFixed( r < 100 ? 1 : 0 ) );
			q.tideGPerM = f.tide ? ( Number( formatTide( f.tide.tideGPerM ) ) || 0 ) : 0;
			q.hull = hull;
			q.spin = Number( kerrParams.get( 'spin' ).toFixed( 2 ) );
			q.proximity = Math.round( proximity * 138 ) / 138;
			q.warn = warn;
			sc.flight.setFlight( q );
			sc.flight.setAttitude( this.nav.attitude() ); // orbital navigation: the ball on the dash
			{ const now = new Date(); sc.clocks.setClocks( this.clocks.ship( now ), this.clocks.earth( now ), this.clocks.ratio ); }

		}

	}

	// the planets and forks on the plot, mutated in place; setBodies only when one moved
	_navBodies( nav ) {

		const list = this._navList, pos = this._navPos, bodies = this.world.bodies;
		let n = 0, moved = false;
		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			if ( b.kind !== 'planet' && b.kind !== 'fork' ) continue;
			const e = list[ n ] || ( list[ n ] = { name: '', angle: 0, r: 0 } );
			const name = this._bodyName( b );
			if ( e.name !== name ) { e.name = name; moved = true; }
			e.angle = Math.atan2( b.position.z, b.position.x );
			e.r = Math.hypot( b.position.x, b.position.z );
			const rho = plotRadius( e.r ) * NAV_S;
			const x = NAV_CX * NAV_S + rho * Math.cos( e.angle ), y = 42 * NAV_S + rho * NAV_SQ * Math.sin( e.angle );
			if ( ! ( Math.hypot( x - ( pos[ n * 2 ] ?? NaN ), y - ( pos[ n * 2 + 1 ] ?? NaN ) ) <= NAV_PX ) ) { pos[ n * 2 ] = x; pos[ n * 2 + 1 ] = y; moved = true; }
			n ++;

		}

		if ( list.length !== n ) { list.length = n; pos.length = n * 2; moved = true; }
		if ( moved ) nav.setBodies( list );

	}

	_buildUi( home, galaxy ) {

		let root = document.getElementById( 'ui-root' );
		if ( ! root ) {

			root = document.createElement( 'div' );
			root.id = 'ui-root';
			root.style.cssText = 'position:fixed;inset:0;z-index:10;pointer-events:none';
			document.body.appendChild( root );

		}

		this.ui = new UI( { root, home, galaxy, input: this.input, callbacks: {
			onSelect: ( name ) => this.selectByName( name ),
			onFly: ( name ) => this.flyTo( name ),
			onSpin: ( a ) => this.setSpin( a ),
			onHiddenChange: ( h ) => { this.hud.hidden = h; },
			onGalaxyOpen: ( open ) => { this.clockPaused = open; },
			onTravel: ( login ) => this.travel( login ),
			onView: ( mode ) => this.setMode( mode ),
			onHome: () => this.goHome(),
			onReturn: () => this.onReturn(),
			onReset: () => this.onReturn(), // R, confirmed: the same way back as from the lost screen, in the current view
			onSound: ( on ) => this._onSound( on ),
			onMusic: ( on ) => this._onMusic( on ),
			onTrack: ( key ) => this._onTrack( key ),
			onInteract: () => this._interact(),
			onFreeLook: ( on ) => this.setFreeLook( on ),
			onVolume: ( v ) => this._onVolume( v ),
			onThemeChange: () => {}, // the scene does not change with the theme
		} } );

	}

	// the HUD is drawn at output resolution and composited into the resolved HDR image, after TAA and its upscale
	// ( so it is not jittered or blurred by either ) and before bloom, grade and grain ( so it blooms and takes grain ).
	// SpacePost reads TemporalUpscale's `texture` / `output` for bloom and the final pass: while the HUD is on, those
	// two answer with the composited image.
	_installHud() {

		const engine = this.engine;
		this.hud = new HudLayer( { width: window.innerWidth, height: window.innerHeight, dpr: engine.renderScale, exposure: this.post.exposure } );
		engine.onResize.push( ( w, h ) => this.hud.resize( w, h, engine.renderScale ) );
		for ( const f of [ "400 13px 'Barlow'", "600 13px 'Barlow'", "400 11px 'Michroma'", "300 15px 'Martian Mono'" ] ) document.fonts?.load( f ).catch( () => {} );
		document.fonts?.ready.then( () => { this.hud._sig = null; } );

		const taau = this.post.taau;
		// SpacePost's own getters: the resolved image, or scene + craft while the craft layer is drawn
		const resolved = Object.getOwnPropertyDescriptor( taau, 'texture' ).get;
		const output = Object.getOwnPropertyDescriptor( taau, 'output' ).get;
		let comp = null;
		const render = taau.render.bind( taau );
		taau.render = () => {

			render();
			comp = null;
			const src = resolved.call( taau );
			const view = src.view();
			if ( this.hud.composite( GPU.getEncoder(), view ) !== view ) comp = this.hud.target.texture;

		};

		Object.defineProperty( taau, 'texture', { get: () => comp || resolved.call( taau ), configurable: true } );
		Object.defineProperty( taau, 'output', { get: () => ( taau.debugView > 0 ? output.call( taau ) : comp || resolved.call( taau ) ), configurable: true } );

	}

	// rects ( CSS px ) of the visible interface panels, refreshed when the layout changes ( resize, a panel shown or
	// hidden or resized, a mode change ), not every frame: tags keep clear of them
	_watchPanels() {

		this._rects = [];
		this._rectsDirty = true;
		const dirty = () => { this._rectsDirty = true; };
		const ro = new ResizeObserver( dirty );
		for ( const el of this.ui.el.querySelectorAll( '.panel, .spin, .topright, .mark, .hotkeys, .sheet, .views' ) ) ro.observe( el );
		new MutationObserver( dirty ).observe( this.ui.el, { attributes: true, subtree: true, attributeFilter: [ 'hidden', 'data-mode', 'class' ] } );
		window.addEventListener( 'resize', dirty );
		document.fonts?.ready.then( dirty );

	}

	_panelRects() {

		if ( this.ui.hidden ) return [];
		if ( this._rectsDirty ) {

			this._rectsDirty = false;
			this._rects = [];
			const W = window.innerWidth, H = window.innerHeight, phone = W < 640;
			let gl = 0, gr = W, sheetTop = H;
			for ( const el of this.ui.el.querySelectorAll( '.panel, .spin, .topright, .mark, .hotkeys, .sheet, .views' ) ) {

				const r = el.getBoundingClientRect();
				if ( r.width <= 0 || r.height <= 0 ) continue;
				this._rects.push( [ r.left - 4, r.top - 4, r.right + 4, r.bottom + 4 ] );
				// the side panels and the phone's sheet bound the free gap the optical centre moves to
				if ( phone ) { if ( el.matches( '.sheet' ) ) sheetTop = Math.min( sheetTop, r.top ); }
				else if ( el.matches( '.panel' ) && r.height > 0.25 * H ) { if ( r.left + r.width / 2 < W / 2 ) gl = Math.max( gl, r.right ); else gr = Math.min( gr, r.left ); }

			}

			const edge = phone ? 14 : 32;
			this._free = phone ? { l: edge, t: 56, r: W - edge, b: Math.max( 120, sheetTop - edge ) } : { l: gl + edge, t: 72, r: gr - edge, b: H - 72 };
			if ( this._free.r - this._free.l < 80 ) { this._free.l = edge; this._free.r = W - edge; }
			const fx = ( this._free.l + this._free.r ) / 2, fy = phone ? ( 0 + this._free.b ) / 2 : H / 2;
			this._lensTarget = [ 2 * ( phone ? W / 2 : fx ) / W - 1, 1 - 2 * fy / H ];

		}

		return this._rects;

	}

	_bodyIndex( name ) {

		return this.world.bodies.findIndex( ( b ) => ( b.kind === 'planet' || b.kind === 'fork' ) && b.repo.name === name );

	}

	_bodyName( b ) {

		return b.kind === 'moon' ? b.branch : b.kind === 'wormhole' ? b.login : b.repo.name;

	}

	_bodySub( b ) {

		const r = b.params.orbitRadius;
		if ( b.kind === 'moon' ) return 'branch';
		if ( b.kind === 'wormhole' ) return 'wormhole';
		if ( b.repo.special ) return 'r ' + r.toFixed( 1 ) + ' M, clock ' + ( 1 / circularClockRate( r, kerrParams.get( 'spin' ) ) ).toFixed( 1 ) + 'x slow';
		return ( b.kind === 'fork' ? 'fork, ' : '' ) + 'r ' + r.toFixed( 1 ) + ' M';

	}

	selectByName( name ) {

		const i = name ? this._bodyIndex( name ) : - 1;
		this.selected = i;
		this.world.focus( i );
		if ( i < 0 ) {

			this.ui.select( null );
			return;

		}

		const r = this.world.bodies[ i ].params.orbitRadius, a = kerrParams.get( 'spin' );
		this.ui.select( name, { orbitRadius: r, clockRate: circularClockRate( r, a ), dilation: 1 / circularClockRate( r, a ), orbitalSpeed: zamoOrbitalSpeed( r, a ) } );

	}

	// glide the explore camera to about 6 body radii from the body, on the side facing the hole, looking at it
	flyTo( name ) {

		const index = this._bodyIndex( name );
		if ( index < 0 ) return;
		if ( this.mode !== 'explore' ) this.setMode( 'explore' );
		const e = new Euler().setFromQuaternion( this.camera.quaternion, 'YXZ' );
		this._fly = { index, t: 0, t0: performance.now(), from: { pos: this.camera.position.clone(), yaw: this.fly.yaw, pitch: e.x } };
		this.fly.velocity.set( 0, 0, 0 );

	}

	_flyStep() {

		const f = this._fly;
		const b = this.world.bodies[ f.index ];
		if ( ! b ) { this._fly = null; return; }
		f.t = ( performance.now() - f.t0 ) / 1000; // wall clock: a slow frame must not stretch the glide
		const s = easeInOut( Math.min( 1, f.t / FLY_SECONDS ) );
		const sun = _tmp.copy( b.position ).negate().normalize();
		const target = _tmp2.copy( b.position ).addScaledVector( sun, FLY_BODY_RADII * b.radius );
		const pos = this.camera.position.copy( f.from.pos ).lerp( target, s );
		const d = _tmp3.copy( b.position ).sub( pos );
		const len = d.length() || 1;
		const yaw = Math.atan2( - d.x, - d.z ), pitch = Math.asin( MathUtils.clamp( d.y / len, - 1, 1 ) );
		this.fly.velocity.set( 0, 0, 0 );
		this.fly.setPose( pos, lerpAngle( f.from.yaw, yaw, s ), f.from.pitch + ( pitch - f.from.pitch ) * s );

	}

	setSpin( a ) {

		setSpin( a );
		this.world._rebuildLights(); // the disk's light follows the new ISCO
		this.ui.setSpinValue( a );

	}

	goHome() {

		return this.travel( HOME );

	}

	// The wormhole jump ( about 3.5 s, driven by the frame's dt ): the camera dives at the throat, fov narrowing and the throat
	// growing; at the midpoint the throat fills the screen, the system is swapped ( bodies, spin, sky ) and the camera pulls
	// back out at the new system's start pose, in the same view mode. travelPhases records dive, throat, emerge, done.
	travel( login ) {

		if ( this._travel || ! login || login === this.world.login ) return false;
		const T = this._travel = { login, phase: 'dive', t: 0, s: 0, mul: 1, dim: 1, ready: false, failed: null, body: null, from: null, q0: null, look: null, loading: false };
		this.travelPhases = [ 'dive' ];
		this.ui.setTravelError( null );
		this._fly = null;
		this._lostShown = false;
		// the throat: the wormhole to that account, else the nearest one, else a point ahead
		const eye = this.mode === 'explore' ? this.camera.position : this.ship.position;
		let best = Infinity;
		for ( const b of this.world.bodies ) {

			if ( b.kind !== 'wormhole' ) continue;
			const d = b.login === login ? - 1 : b.position.distanceTo( eye );
			if ( d < best ) { best = d; T.body = b; }

		}

		if ( this.mode === 'explore' ) {

			const e = new Euler().setFromQuaternion( this.camera.quaternion, 'YXZ' );
			T.from = { pos: this.camera.position.clone(), yaw: this.fly.yaw, pitch: e.x };

		} else {

			T.from = { pos: this.ship.position.clone() };
			T.q0 = this.ship.quaternion.clone();
			T.look = this.ship.quaternion.clone();

		}

		if ( ! T.body ) T.ahead = new Vector3( 0, 0, - 1 ).applyQuaternion( this.mode === 'explore' ? this.camera.quaternion : this.ship.quaternion ).multiplyScalar( 40 ).add( T.from.pos );
		if ( this.world.hasSystem( login ) ) T.ready = true;
		else {

			T.loading = true;
			// a system outside the home slice: the full galaxy first, then the account itself if it is still unknown
			const full = this.galaxy.full ? Promise.resolve() : this.galaxy.ensureFull().catch( () => {} );
			full.then( () => {

				if ( this.world.hasSystem( login ) ) { T.ready = true; return null; }
				return loadUncharted( login ).then( ( sys ) => { registerSystem( this.world.galaxy, sys ); T.ready = true; } );

			} ).catch( ( e ) => { T.failed = e; } );

		}

		return true;

	}

	// where the dive has the camera at progress s ( 0 .. 1 ): the start pose lerped to just outside the throat, looking into it
	_travelPose( s ) {

		const T = this._travel;
		const b = T.body;
		const target = _tmp2;
		if ( b ) target.copy( b.position ).sub( T.from.pos ).normalize().multiplyScalar( - 1.1 * b.radius ).add( b.position );
		else target.copy( T.ahead );
		const look = b ? b.position : T.ahead;
		if ( this.mode === 'explore' ) {

			const pos = this.camera.position.copy( T.from.pos ).lerp( target, s );
			const d = _tmp3.copy( look ).sub( pos );
			const len = d.length() || 1;
			const yaw = Math.atan2( - d.x, - d.z ), pitch = Math.asin( MathUtils.clamp( d.y / len, - 1, 1 ) );
			this.fly.velocity.set( 0, 0, 0 );
			this.fly.setPose( pos, lerpAngle( T.from.yaw, yaw, s ), T.from.pitch + ( pitch - T.from.pitch ) * s );

		} else {

			const ship = this.ship;
			ship.position.copy( T.from.pos ).lerp( target, s );
			ship.lookAt( look );
			T.look.copy( ship.quaternion );
			ship.quaternion.copy( T.q0 ).slerp( T.look, s );
			this.flight.positionOut[ 0 ] = ship.position.x; this.flight.positionOut[ 1 ] = ship.position.y; this.flight.positionOut[ 2 ] = ship.position.z;

		}

	}

	// the new system's start pose: the booted one
	_startPose( scale ) {

		if ( this.mode === 'explore' ) {

			this.fly.velocity.set( 0, 0, 0 );
			this.fly.setPose( _tmp.set( 0, 6, 38 ).multiplyScalar( scale ), 0, Math.atan2( - 6, 38 ) );

		} else {

			this.ship.velocity.set( 0, 0, 0 );
			this.ship.position.set( 0, 4, 40 ).multiplyScalar( scale );
			this.ship.lookAt( _tmp.set( 0, 0, 0 ) );

		}

	}

	// midpoint: swap bodies, spin, sky and the interface that lists them
	_swapSystem( login ) {

		this.world.setSystem( login );
		this.selected = - 1;
		this.hoverId = - 1;
		this.tags = [];
		this._fly = null;
		this.ui.setSystem( login, this._repoList() );
		this.ui.setSpinValue( kerrParams.get( 'spin' ) );
		this.ui.setHomeVisible( login !== HOME );
		this.setCourse( null, true );
		this._navList.length = 0;
		this._navPos.length = 0;
		this.flight.respawn();
		this._hasPrevShip = false;
		this._tideLive = false;
		setTideUniforms();
		this.fly.setPose( new Vector3( 0, 6, 38 ), 0, Math.atan2( - 6, 38 ) );
		this._startPose( 0.5 );
		const jump = `jumped to ${ login }`;
		this._jumps.push( jump );
		if ( this._jumps.length > 20 ) this._jumps.shift();
		if ( this.cockpit ) {

			const sc = this.cockpit.screens;
			sc.worlds.setWorlds( this._cockpitWorlds(), this.world.login );
			this._galaxyScreen();
			sc.tars.say( TARS_CALLS.arrived );
			sc.tars.push( jump );

		}

	}

	_travelFailed( T ) {

		const e = T.failed;
		const msg = e && e.code === 'rate_limited' ? rateLimitMessage( e ) : e && e.code === 'not_found' ? `${ T.login } is not on GitHub.` : `Could not reach ${ T.login }. Try again in a moment.`;
		this.ui.setTravelError( msg );
		if ( this.cockpit ) { this.cockpit.screens.tars.push( msg, 'warn' ); if ( this.mode === 'cockpit' && this.tarsVoice ) this.tarsVoice.say( TARS_CALLS.noRoute ); }
		this._wormBlock = T.login;
		T.phase = 'abort';
		T.t = 0;
		T.s0 = T.s;
		T.d0 = T.dim;
		this.travelError = msg;

	}

	// advances the jump by dt and poses the camera; the fov scale and exposure dip it asks for are applied in _cameraFrame
	_travelStep( dt ) {

		const T = this._travel;
		if ( ! T ) return;
		const log = ( p ) => { T.phase = p; T.t = 0; this.travelPhases.push( p ); };
		if ( T.failed && T.phase !== 'abort' && T.phase !== 'emerge' ) this._travelFailed( T );
		T.t += dt;

		if ( T.phase === 'dive' ) {

			T.s = easeInOut( Math.min( 1, T.t / TRAVEL_DIVE ) );
			T.mul = 1 - ( 1 - TRAVEL_FOV ) * T.s;
			const k = Math.max( 0, ( T.t / TRAVEL_DIVE - 0.65 ) / 0.35 );
			T.dim = 1 - ( 1 - TRAVEL_DIM ) * Math.min( 1, k );
			this._travelPose( T.s );
			if ( T.t >= TRAVEL_DIVE && T.ready ) {

				log( 'throat' );
				T.mul = TRAVEL_FOV;
				T.dim = TRAVEL_DIM;
				this._swapSystem( T.login );

			}

		} else if ( T.phase === 'throat' ) {

			this._startPose( 0.5 );
			if ( T.t >= TRAVEL_THROAT ) log( 'emerge' );

		} else if ( T.phase === 'emerge' ) {

			const u = Math.min( 1, T.t / TRAVEL_EMERGE ), e = easeInOut( u );
			T.mul = TRAVEL_FOV + ( 1 - TRAVEL_FOV ) * e;
			T.dim = TRAVEL_DIM + ( 1 - TRAVEL_DIM ) * Math.min( 1, u / 0.4 );
			this._startPose( 0.5 + 0.5 * e );
			if ( u >= 1 ) {

				T.mul = 1; T.dim = 1;
				this.travelPhases.push( 'done' );
				this._travel = null;
				this._startPose( 1 );

			}

		} else if ( T.phase === 'abort' ) {

			const u = Math.min( 1, T.t / TRAVEL_ABORT );
			T.s = T.s0 * ( 1 - easeInOut( u ) );
			T.mul = 1 - ( 1 - TRAVEL_FOV ) * T.s;
			T.dim = 1 - ( 1 - T.d0 ) * ( 1 - u );
			this._travelPose( T.s );
			if ( u >= 1 ) {

				this.travelPhases.push( 'aborted' );
				this._travel = null;

			}

		}

	}

	// ship modes: flying within WORMHOLE_TRIGGER body radii of a wormhole takes it ( a refused jump blocks that wormhole until the craft backs away )
	_wormholeCheck() {

		if ( this._travel || this.flight.state === 'lost' ) return;
		const p = this.ship.position;
		for ( const b of this.world.bodies ) {

			if ( b.kind !== 'wormhole' ) continue;
			const d = b.position.distanceTo( p );
			if ( b.login === this._wormBlock ) { if ( d > 2.5 * b.radius ) this._wormBlock = ''; continue; }
			if ( d < WORMHOLE_TRIGGER * b.radius ) { this.travel( b.login ); return; }

		}

	}

	onReturn() {

		this.flight.respawn();
		this.ship.velocity.set( 0, 0, 0 );
		this.ship.position.set( 0, 4, 40 );
		this.ship.lookAt( _tmp.set( 0, 4, 40 ).add( _tmp2.fromArray( this.flight.spawnForward ) ) ); // the nose along the orbit
		const sc = this.shipControl; // nothing carries over from before the reset: no spin, stick, engine or hold
		sc.omega.set( 0, 0, 0 ); sc.stick.set( 0, 0, 0 ); sc.rcs.set( 0, 0, 0 ); sc.accel.set( 0, 0, 0 ); sc.engine = 0;
		this.nav.hold.mode = 'off';
		this._lostShown = false;
		this._hasPrevShip = false;
		const back = this._modeBeforeStretch || this._plungeFrom || this.mode;
		this._modeBeforeStretch = null;
		this._plungeFrom = null;
		this._stretchSeen = false;
		this._tideLive = false;
		setTideUniforms();
		this.setMode( back );
		if ( back === 'explore' ) {

			// the camera is still wherever the ship's view left it: the free camera starts again from its opening pose
			this.fly.velocity.set( 0, 0, 0 );
			this.fly.setPose( new Vector3( 0, 6, 38 ), 0, Math.atan2( - 6, 38 ) );
			this._havePrevCam = false;
			this._resetPose = true; // the next ship view keeps the reset heading instead of taking the free camera's

		}

		this.ui.setMode( back === 'explore' ? 'explore' : 'ship' );

	}

	// ------------------------------------------------------------------ picking

	// body index under a CSS pixel ( -1: none ): the tracer writes the id of that internal pixel
	async pickAt( x, y ) {

		const s = this.post.internalSize( new Vector2() );
		this.trace.setCursor( x * s.x / window.innerWidth, y * s.y / window.innerHeight );
		const id = await this.trace.pick();
		return id === null || id === undefined ? - 1 : id;

	}

	// where a cockpit pointer event points: the centre dot while walking under pointer lock, else the cursor
	_pointerAt( c, e ) {

		return c.walking && this.input.locked ? [ window.innerWidth / 2, window.innerHeight / 2 ] : [ e.clientX, e.clientY ];

	}

	_bindPointer( canvas ) {

		canvas.addEventListener( 'click', () => { if ( this.mode === 'chase' && ! this.nav.map.active ) this.input.requestLock(); } );
		// the cockpit owns the pointer in cockpit mode: drag looks around the cabin, a click works the screen under it, the wheel scrolls it
		const ck = () => this.mode === 'cockpit' && ! this.nav.map.active && this.cockpit; // the map owns the pointer while it is open
		canvas.addEventListener( 'pointerdown', ( e ) => {

			const c = ck();
			if ( ! c || ( e.pointerType === 'touch' && ! e.isPrimary ) ) return;
			if ( c.walking && ! this.input.locked && e.pointerType === 'mouse' ) { this.input.requestLock(); return; } // on foot a click first takes the mouse back
			try { canvas.setPointerCapture( e.pointerId ); } catch { /* a synthesized event has no active pointer */ }
			const [ x, y ] = this._pointerAt( c, e );
			c.pointerDown( x, y, window.innerWidth, window.innerHeight, e.button );

		} );
		canvas.addEventListener( 'pointermove', ( e ) => {

			const c = ck();
			if ( c && ! ( e.pointerType === 'touch' && ! e.isPrimary ) ) { const [ x, y ] = this._pointerAt( c, e ); canvas.style.cursor = c.pointerMove( x, y, window.innerWidth, window.innerHeight ).cursor || ''; }

		} );
		canvas.addEventListener( 'pointerup', ( e ) => {

			const c = ck();
			if ( ! c || ( e.pointerType === 'touch' && ! e.isPrimary ) ) return;
			const [ x, y ] = this._pointerAt( c, e );
			const r = c.pointerUp( x, y, window.innerWidth, window.innerHeight, e.button );
			if ( r.action ) this._cockpitAction( r.action );

		} );
		canvas.addEventListener( 'wheel', ( e ) => {

			const c = ck();
			if ( c && c.wheel( e.clientX, e.clientY, e.deltaY, window.innerWidth, window.innerHeight ) ) e.preventDefault();

		}, { passive: false } );
		window.addEventListener( 'keydown', ( e ) => { if ( e.code === 'Escape' && ck() ) ck().escape(); } );
		canvas.addEventListener( 'pointerdown', ( e ) => { if ( e.button === 0 ) this._down = { x: e.clientX, y: e.clientY }; } );
		canvas.addEventListener( 'pointerup', ( e ) => {

			const d = this._down;
			this._down = null;
			if ( e.button !== 0 || ! d || this.mode !== 'explore' || this.ui.mode !== 'explore' ) return;
			if ( Math.hypot( e.clientX - d.x, e.clientY - d.y ) >= CLICK_SLOP ) return;
			this._click( e.clientX, e.clientY );

		} );
		canvas.addEventListener( 'pointermove', ( e ) => { this._hoverXY = e.buttons ? null : [ e.clientX, e.clientY ]; } );
		canvas.addEventListener( 'pointerleave', () => { this._hoverXY = null; this.hoverId = - 1; canvas.style.cursor = ''; } );

	}

	async _click( x, y ) {

		this._clickBusy = true;
		try {

			const id = await this.pickAt( x, y );
			const b = this.world.bodies[ id ];
			if ( id < 0 || ! b ) this.selectByName( null );
			else if ( b.kind === 'moon' ) this.selectByName( this._bodyName( this.world.bodies[ b.parent ] ) );
			else if ( b.kind !== 'wormhole' ) { this.selectByName( this._bodyName( b ) ); this.ui.revealForSelection(); }

		} finally {

			this._clickBusy = false;

		}

	}

	_hoverStep() {

		if ( ! this._hoverXY || this._hoverBusy || this._clickBusy || this.mode !== 'explore' || this.ui.mode !== 'explore' ) return;
		if ( this.engine.frame % HOVER_EVERY ) return;
		this._hoverBusy = true;
		this.pickAt( this._hoverXY[ 0 ], this._hoverXY[ 1 ] ).then( ( id ) => {

			this._hoverBusy = false;
			this.hoverId = this._hoverXY ? id : - 1;
			this.engine.canvas.style.cursor = this.hoverId >= 0 && this.world.bodies[ this.hoverId ]?.kind !== 'wormhole' ? 'pointer' : '';

		} );

	}

	// ------------------------------------------------------------------ modes

	// Internal render resolution relative to the output (0.5 .. 1), stepped by 0.05: changing it
	// re-creates the internal targets and restarts the temporal history.
	setRenderScale( v ) {

		this.renderScale = MathUtils.clamp( Math.round( v * 20 ) / 20, SCALE_MIN, SCALE_MAX );
		this.post.setScale( this.renderScale );

	}

	get quality() {

		return { rung: this._rung, dpr: this.engine.renderScale, scale: this.renderScale, steps: this.trace.maxStepsRest };

	}

	_initQuality( qs ) {

		const pinned = qs.has( 'dpr' );
		const D = pinned ? Number( qs.get( 'dpr' ) ) || 1 : Math.min( window.devicePixelRatio || 1, 2 );
		this._ladders = { base: buildLadder( D, pinned ), cockpit: buildLadder( D, pinned, true ) };
		this._ladder = this.mode === 'cockpit' ? this._ladders.cockpit : this._ladders.base;
		let rung = 0;
		// a touch device starts where output dpr x scale is about 1.0: it will not sit at a few fps while the controller finds that out
		if ( ! qs.has( 'scale' ) && window.matchMedia && window.matchMedia( '(pointer: coarse)' ).matches ) {

			let best = Infinity;
			this._ladder.forEach( ( r, i ) => { const d = Math.abs( r.dpr * r.scale - 1 ); if ( d < best - 1e-9 ) { best = d; rung = i; } } );

		}

		this._applyRung( rung );

	}

	// the ladder of a view: the cockpit's drops trace steps before scale. The rung with the same internal pixel count carries over.
	_selectLadder( mode ) {

		if ( ! this._ladders ) return;
		const next = mode === 'cockpit' ? this._ladders.cockpit : this._ladders.base;
		if ( next === this._ladder ) return;
		const px = rungPixels( this._ladder[ this._rung ] );
		this._ladder = next;
		let i = next.findIndex( ( r ) => rungPixels( r ) <= px + 1e-9 );
		if ( i < 0 ) i = next.length - 1;
		this._applyRung( i );
		this._lastScaleChange = performance.now();
		this._overRun = 0; this._underSince = 0; this._winMeds.length = 0; this._winStart = 0;

	}

	// the output pixel ratio the dash screens match ( the pinned ?dpr, else the display's, at most 2 )
	_displayDpr() {

		const qs = new URLSearchParams( location.search );
		return qs.has( 'dpr' ) ? Number( qs.get( 'dpr' ) ) || 1 : Math.min( window.devicePixelRatio || 1, 2 );

	}

	_applyRung( i ) {

		const r = this._ladder[ i ];
		this._rung = i;
		if ( r.dpr !== this.engine.renderScale ) this.engine.setRenderScale( r.dpr );
		if ( r.scale !== this.renderScale ) this.setRenderScale( r.scale );
		this.trace.maxStepsRest = r.cut ? STEPS_CUT_REST : STEPS_REST;
		this.trace.maxStepsMoving = r.cut ? STEPS_CUT_MOVING : STEPS_MOVING;

	}

	// camera mode: 'explore' (free fly camera), 'chase', 'cockpit'
	setMode( mode ) {

		const prev = this.mode;
		this.nav.closeMap(); // a view change ends the map
		this.mode = mode;
		this._fly = null;
		const cam = this.camera;
		if ( mode === 'explore' ) {

			cam.fov = 60;
			cam.near = 0.01;
			cam.far = 5000;
			cam.updateProjectionMatrix();
			this.ship.setView( 'external' );
			if ( prev !== 'explore' ) {

				const e = new Euler().setFromQuaternion( cam.quaternion, 'YXZ' );
				this.fly.velocity.set( 0, 0, 0 );
				this.fly.setPose( cam.position, e.y, e.x, e.z ); // the roll too: an upside-down ship view stays upside down

			}

		} else {

			// from the free camera into a ship view: the craft takes the free camera's heading and roll ( less the view's own
			// pitch offset ), so what was ahead stays ahead; the rates of an earlier flight do not carry on turning it
			if ( prev === 'explore' && this._booted && ! this._resetPose ) {

				this.ship.quaternion.copy( cam.quaternion ).multiply( this.shipCamera.viewOffset( mode, _offQ ).invert() ).normalize();
				this.shipControl.omega.set( 0, 0, 0 );

			}

			// chase <-> cockpit: the two views sit at different pitches off the craft's nose, so the craft turns by the difference and the
			// view itself ( what is ahead, what is up ) stays where it was
			if ( ( prev === 'chase' || prev === 'cockpit' ) && prev !== mode && this._booted ) {

				this.shipCamera.viewOffset( prev, _offA );
				this.shipCamera.viewOffset( mode, _offQ );
				this.ship.quaternion.multiply( _offA ).multiply( _offQ.invert() ).normalize();
				this.shipControl.omega.set( 0, 0, 0 );

			}

			this.shipCamera.setMode( mode );
			this._resetPose = false; // a reset made in explore is spent by the first ship view: it shows the craft as the reset left it, nose along its orbit

		}
		this.fly.enabled = mode === 'explore';
		this._selectLadder( mode );
		this.shipRenderer.enabled = mode !== 'explore'; // the free camera has no ship: the craft is only drawn in chase and cockpit
		if ( mode === 'explore' ) this._plungeFrom = null; // leaving a ship view by hand cancels the way back
		this._havePrevCam = false;
		this.shipControl.mouseSteer = mode !== 'cockpit'; // the cockpit moves the pilot's head with the mouse
		if ( mode !== 'chase' && document.pointerLockElement ) document.exitPointerLock(); // only the chase view steers by a locked mouse: the cockpit drags to look
		if ( mode === 'cockpit' ) { this._ensureCockpit(); this._startFeed(); this.tarsVoice.enter(); }
		if ( this.cockpit ) this.cockpit.setActive( mode === 'cockpit' );
		this.input.consumeLook();
		if ( this.ui ) this.ui.setView( mode );
		if ( this.ui ) { this.ui.setWalking( !! this.cockpit && this.cockpit.walking ); this.ui.setInteract( null ); }
		if ( this.ui && ( this.ui.mode === 'explore' || this.ui.mode === 'ship' ) ) this.ui.setMode( mode === 'explore' ? 'explore' : 'ship' );

	}

	// F in the chase view: free look. The camera orbits the hull, the craft takes no steering or thrust; F or Esc ease it back to the chase seat
	setFreeLook( on ) {

		const sc = this.shipCamera;
		sc.setFreeLook( !! on && this.mode === 'chase' );
		if ( sc.free.on ) this.shipControl.engine = 0; // the craft takes no thrust in free look: the spool is cut at once, not coasted down over a second
		this.input.consumeLook();
		this.input.consumeWheel();
		this.input.consumeDolly();
		if ( this.ui ) this.ui.setFreeLook( sc.free.on );

	}

	// F in the cockpit: stand up and walk the cabin ( mouse look under pointer lock, E uses what is in reach ), or sit back down
	setWalking( on ) {

		const c = this.cockpit;
		if ( ! c || this.mode !== 'cockpit' ) return;
		c.setWalking( on );
		if ( c.walking ) this.input.requestLock(); else if ( document.pointerLockElement ) document.exitPointerLock();
		this.input.consumeLook();
		if ( this.ui ) { this.ui.setWalking( c.walking ); this.ui.setInteract( null ); }

	}

	// the planet labels ( the ring and name tags ) on or off in every view
	setLabels( on ) {

		this.labels = !! on;
		try { localStorage.setItem( LABELS_KEY, this.labels ? '1' : '0' ); } catch { /* private mode: the switch still works for the session */ }
		if ( this.ui ) this.ui.setLabels( this.labels );
		if ( ! this.labels ) this.tags = [];

	}

	cycleMode() {

		this.setMode( { explore: 'chase', chase: 'cockpit', cockpit: 'explore' }[ this.mode ] );

	}

	_frame( rawDt ) {

		// the simulation runs on a smoothed dt: rAF jitter would otherwise make every motion uneven
		this._sdt = this._sdt ? this._sdt + ( rawDt - this._sdt ) * DT_EMA : rawDt;
		this._sdt = MathUtils.clamp( this._sdt, DT_MIN, DT_MAX );
		const dt = this._sdt;
		if ( this._fovBase !== null ) { this.camera.fov = this._fovBase; this._fovBase = null; } // the jump's narrowed field of view lasts one frame
		// engine.frame only advances in the engine's own loop: a call without it is driven by hand ( tests, captures ) and wants exact frames
		this._manual = this.engine.frame === this._seenFrame;
		this._seenFrame = this.engine.frame;
		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt;
		G.time.value += dt;
		// keys: the UI owns H G F Esc Enter arrows ( and Space on the lost screen ); the App owns WASD QE Shift C.
		// None of them move the craft while the chart or the lost screen is up or a text field has focus.
		const ae = document.activeElement;
		const typing = !! ae && ( ae.tagName === 'INPUT' && ae.type !== 'range' || ae.tagName === 'TEXTAREA' || ae.isContentEditable );
		const uiMode = this.ui.mode;
		this.input.enabled = ! typing && uiMode !== 'galaxy' && uiMode !== 'lost' && ! this._travel && ! this.ui.resetOpen;
		if ( this.input.hit( 'KeyC' ) ) this.cycleMode();
		if ( this.input.hit( 'KeyL' ) ) this.setLabels( ! this.labels );
		for ( const [ key, mode ] of VIEW_KEYS ) if ( this.input.hit( key ) && this.mode !== mode ) this.setMode( mode );
		this.nav.keys();
		if ( ( this.input.hit( 'Digit0' ) || this.input.hit( 'Numpad0' ) ) && this.world.login !== HOME ) this.goHome();
		let keyHeld = false;
		const onFoot = this.mode === 'cockpit' && !! this.cockpit && this.cockpit.walking; // on foot E interacts: it is not the free camera's Up
		for ( let i = 0; i < MOVE_KEYS.length; i ++ ) if ( ! ( onFoot && MOVE_KEYS[ i ] === 'KeyE' ) && this.input.down( MOVE_KEYS[ i ] ) ) { keyHeld = true; break; }
		if ( this._fly && ( keyHeld || Math.abs( this.input.look.x ) + Math.abs( this.input.look.y ) > 0 ) ) this._fly = null;
		// moving: a movement key, a glide, the explore camera still coasting, or the ship's speed changing ( the scale never steps up then )
		const spd = this.flight.speedC;
		this._moving = keyHeld || !! this._fly || this.fly.velocity.lengthSq() > 0.01 || Math.abs( spd - this._prevSpeedC ) > 1e-5;
		this._prevSpeedC = spd;
		if ( this._moving ) this._lastMoveT = performance.now();
		this.fly.update( dt );
		if ( this._fly ) this._flyStep();
		this._plungeCheck();
		// free look: F ( only the chase view, the chart and the map closed ) toggles it, Esc leaves it; the drag, wheel and pinch orbit the camera
		const fl = this.shipCamera.free;
		const canLook = this.mode === 'chase' && uiMode === 'ship' && ! this.nav.map.active && ! this._travel;
		if ( fl.on && ! canLook ) this.setFreeLook( false );
		else if ( canLook && ( this.input.hit( 'KeyF' ) || ( fl.on && this.input.hit( 'Escape' ) ) ) ) this.setFreeLook( ! fl.on );
		if ( fl.on ) {

			const l = this.input.consumeLook();
			this.shipCamera.orbit( l.x, l.y, this.input.consumeWheel(), this.input.consumeDolly() );
			this.input.consumePan();

		}

		if ( this.mode !== 'explore' && ! this.nav.map.active ) { this.input.consumeDolly(); this.input.consumePan(); } // touch gestures steer only the free camera
		const shipMode = this.mode !== 'explore';
		if ( shipMode ) this.ship.velocity.set( 0, 0, 0 ); // the placeholder Newtonian motion is replaced by the flight model
		const walking = this.mode === 'cockpit' && !! this.cockpit && this.cockpit.walking; // on foot: the keys walk, the craft coasts
		this.nav.beforeFlight( shipMode );
		this.shipControl.update( dt, shipMode && ! walking && ! fl.on && ! this.nav.map.active ); // free look: no steering or thrust reaches the craft, physics runs on
		if ( shipMode && ! this._travel ) this._flightStep( dt );
		this._travelStep( dt );
		if ( shipMode ) this._wormholeCheck();
		this._tideFrame();
		this._audioFrame( dt, shipMode );
		if ( shipMode ) {

			if ( this.mode === 'cockpit' ) {

				if ( this.input.hit( 'KeyF' ) ) this.setWalking( ! this.cockpit.walking );
				if ( this.cockpit.walking ) {

					const inp = this.input, l = inp.consumeLook();
					this.cockpit.walkStep( dt, ( inp.down( 'KeyW' ) ? 1 : 0 ) - ( inp.down( 'KeyS' ) ? 1 : 0 ), ( inp.down( 'KeyD' ) ? 1 : 0 ) - ( inp.down( 'KeyA' ) ? 1 : 0 ),
						inp.down( 'ShiftLeft' ) || inp.down( 'ShiftRight' ), inp.locked ? l.x : 0, inp.locked ? l.y : 0 );
					if ( ! this.nav.map.active && inp.hit( 'KeyE' ) ) this._interact(); // the map owns the screen while open

				}

				this._cockpitFeed( dt );
				this.cockpit.update( dt ); // before the camera: it reads the head pose
				this.ui.setInteract( this.cockpit.walking && ! this.nav.map.active ? this.cockpit.interactTarget() : null );

			}
			this.shipCamera.update( dt );

		}

		this.nav.cameraFrame( dt );
		this._cameraFrame( shipMode, dt );
		applyDiskLight( this.ship.position );

		this.post.beginFrame();
		const s = this.post.internalSize( this._v );
		// in ship modes the outside universe runs at the distant observer's clock: it speeds up as the ship sinks
		this.clocks.advance( dt, shipMode ? this.flight.dtdtau : 1 );
		if ( ! this.clockPaused ) this.timeM += dt * ( shipMode ? TIME_RATE * this.flight.dtdtau : FREE_TIME_RATE );
		this.world.update( dt, this.timeM );
		this.nav.afterWorld( dt, shipMode );
		this.trace.render( s.x, s.y );
		this.shipRenderer.render( this.camera );
		// after the craft is drawn: hit pixels under it ( nearer scene depth than the tracer's ) do not count for a body
		this.tagPass.setSource( this.trace.hitTexture || null );
		this.tagPass.setDepth( this.trace.depthStore, this.shipRenderer.tagSceneDepth() );
		this.tagPass.record( s.x, s.y, this.world.bodies.length );
		this._hoverStep();
		this._hudFrame( dt, shipMode, s );
		this.post.render();
		this.post.endFrame();
		GPU.submit();
		this.input.endFrame();
		this._trackGpu( rawDt );

	}

	// readouts, tags, the ship HUD state, the lost screen
	_hudFrame( dt, shipMode, internal ) {

		const ui = this.ui, cam = this.camera, f = this.flight;
		const uiMode = ui.mode;
		let state = { mode: 'none', hidden: ui.hidden };

		if ( this.nav.map.active && ( uiMode === 'ship' || uiMode === 'explore' ) ) {

			// the map: the planets' labels over the far view, no ship tapes
			this.tags = this.labels ? this._tagFrame( dt, internal ) : [];
			state = { mode: 'explore', hidden: ui.hidden, tags: this.tags, chevron: null };

		} else if ( shipMode ) {

			if ( f.state === 'lost' && uiMode !== 'lost' && ! this._lostShown ) {

				this._lostShown = true;
				ui.showLost( { shipClock: f.shipClock, reason: f.lostReason } );

			}

			if ( uiMode === 'ship' ) {

				this.tags = this.labels ? this._tagFrame( dt, internal ) : [];
				state = { mode: 'ship', hidden: ui.hidden, ship: this._shipState( dt ), tags: this.tags };

			} else this.tags = [];

		} else {

			const p = cam.position;
			const P = K.toKS( [ p.x, p.y, p.z ] );
			const fk = K.metricF( P );
			// a static observer where one exists, the ZAMO inside the ergosphere
			const rate = fk < 1 ? Math.sqrt( 1 - fk ) : 1 / Math.sqrt( 1 + fk );
			// the panel shows 1 and 3 decimals: touch the DOM only when a displayed value changes
			const dist = p.length(), rd = Math.round( dist * 10 ), rc = Math.round( rate * 1000 );
			if ( rd !== this._readD || rc !== this._readC ) {

				this._readD = rd; this._readC = rc;
				this.readouts = { distance: dist, clockRate: rate };
				ui.setReadouts( this.readouts );

			}

			if ( uiMode === 'explore' ) {

				this.tags = this.labels ? this._tagFrame( dt, internal ) : [];
				state = { mode: 'explore', hidden: ui.hidden, tags: this.tags, chevron: this.labels ? this._chevron() : null };

			} else this.tags = [];

		}

		if ( ! shipMode ) this._lostShown = false;
		state.exact = this._manual;
		this.hud.draw( state );

	}

	// the tags of this frame ( TagPass ), kept clear of the DOM panels and, in the cockpit, of the dashboard screens
	_tagFrame( dt, internal ) {

		const cam = this.camera;
		const a = this._tagArgs || ( this._tagArgs = { internal: [ 0, 0 ], lens: [ 0, 0 ], name: ( b ) => this._bodyName( b ), sub: ( b ) => this._bodySub( b ) } );
		a.dt = dt; a.bodies = this.world.bodies; a.camera = cam; a.selected = this.selected; a.hover = this.hoverId;
		a.width = window.innerWidth; a.height = window.innerHeight; a.internal[ 0 ] = internal.x; a.internal[ 1 ] = internal.y;
		a.lens = this.lens || a.lens;
		const panels = this._panelRects();
		const map = this.nav.map.active;
		a.avoid = this.mode === 'cockpit' && ! map ? panels.concat( this._cockpitRects() ) : this.mode === 'chase' && ! map ? panels.concat( HudLayer.shipAvoid( a.width, a.height ) ) : panels;
		return this.tagPass.update( a );

	}

	// screen rects ( CSS px ) of the cockpit's dashboard screens, so no tag draws over them: the tags keep to the windshield
	_cockpitRects() {

		const ck = this.cockpit, cam = this.camera;
		const out = this._ckRects || ( this._ckRects = [] );
		out.length = 0;
		if ( ! ck || ! ck.quads ) return out;
		cam.updateMatrixWorld();
		if ( cam.matrixWorldInverse ) cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		const W = window.innerWidth, H = window.innerHeight;
		for ( const k of Object.keys( ck.quads ) ) {

			const q = ck.quads[ k ], mesh = ck.meshes[ k ];
			if ( ! q || ! mesh ) continue;
			mesh.updateWorldMatrix( true, false );
			let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity, behind = false;
			for ( const [ su, sv ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) {

				_tmp.copy( q.center ).addScaledVector( q.right, su * q.w / 2 ).addScaledVector( q.up, sv * q.h / 2 );
				mesh.localToWorld( _tmp );
				const v = _tmp2.copy( _tmp ).applyMatrix4( cam.matrixWorldInverse );
				if ( v.z >= - 1e-3 ) { behind = true; break; }
				_tmp.project( cam );
				x0 = Math.min( x0, ( _tmp.x * 0.5 + 0.5 ) * W ); x1 = Math.max( x1, ( _tmp.x * 0.5 + 0.5 ) * W );
				y0 = Math.min( y0, ( 0.5 - _tmp.y * 0.5 ) * H ); y1 = Math.max( y1, ( 0.5 - _tmp.y * 0.5 ) * H );

			}

			if ( ! behind && x1 > 0 && x0 < W && y1 > 0 && y0 < H ) out.push( [ x0 - 6, y0 - 6, x1 + 6, y1 + 6 ] );

		}

		return out;

	}

	// the selected body has no tag ( off screen, or under a panel ): an edge chevron on the free gap points to it
	_chevron() {

		const sel = this.selected;
		const b = this.world.bodies[ sel ];
		if ( sel < 0 || ! b || this.ui.hidden || this.tags.some( ( t ) => t.index === sel ) || ! this._free ) return null;
		const W = window.innerWidth, H = window.innerHeight, f = this._free;
		const cam = this.camera;
		const v = _tmp.copy( b.position ).applyMatrix4( cam.matrixWorldInverse );
		const front = v.z < 0;
		const e = cam.projectionMatrix.elements;
		let nx = ( e[ 0 ] * v.x + e[ 8 ] * v.z ) / - v.z, ny = ( e[ 5 ] * v.y + e[ 9 ] * v.z ) / - v.z; // ndc
		if ( ! front ) { nx = - nx; ny = - ny; }
		const bx = ( nx * 0.5 + 0.5 ) * W, by = ( 0.5 - ny * 0.5 ) * H;
		const cx = ( f.l + f.r ) / 2, cy = ( f.t + f.b ) / 2;
		let dx = bx - cx, dy = by - cy;
		if ( Math.hypot( dx, dy ) < 1e-3 ) { dx = 1; dy = 0; }
		const hw = ( f.r - f.l ) / 2, hh = ( f.b - f.t ) / 2;
		const k = Math.min( hw / Math.max( Math.abs( dx ), 1e-6 ), hh / Math.max( Math.abs( dy ), 1e-6 ) );
		const m = Math.hypot( dx, dy );
		const side = Math.abs( dx ) * hh >= Math.abs( dy ) * hw ? ( dx < 0 ? 'left' : 'right' ) : ( dy < 0 ? 'top' : 'bottom' );
		return { x: cx + dx * k, y: cy + dy * k, ax: dx / m, ay: dy / m, side, name: this._bodyName( b ) };

	}

	_shipState( dt ) {

		const f = this.flight, ship = this.ship, cam = this.camera;
		const pos = ship.position;
		if ( this._hasPrevShip && dt > 0 ) this._shipVel.copy( pos ).sub( this._prevShipPos ).multiplyScalar( 1 / dt );
		this._prevShipPos.copy( pos );
		this._hasPrevShip = true;

		const target = this.shipControl.forced ? Math.max( 0, this.shipControl.forced.throttle ) : Math.abs( this.shipControl.engine );
		this._thrust += ( target - this._thrust ) * ( 1 - Math.exp( - dt * 5 ) );

		// bearing of the hole relative to the nose, in the craft's horizontal plane ( degrees, right positive )
		const fwd = _tmp.set( 0, 0, - 1 ).applyQuaternion( ship.quaternion );
		const right = _tmp2.set( 1, 0, 0 ).applyQuaternion( ship.quaternion );
		const to = _tmp3.copy( pos ).negate().normalize();
		const bearingDeg = Math.atan2( to.dot( right ), to.dot( fwd ) ) * 180 / Math.PI;

		// the laid-in course: the same bearing, toward that body
		let course = null;
		const cb = this._courseIdx >= 0 ? this.world.bodies[ this._courseIdx ] : null;
		if ( cb ) {

			to.copy( cb.position ).sub( pos ).normalize();
			course = this._courseS;
			course.name = this.course;
			course.bearingDeg = Math.atan2( to.dot( right ), to.dot( fwd ) ) * 180 / Math.PI;

		}

		let nearest = null, best = Infinity, near = null;
		for ( const b of this.world.bodies ) {

			const d = Math.max( 0, b.position.distanceTo( pos ) - b.radius );
			if ( d < best ) { best = d; near = b; }

		}

		if ( near ) { nearest = this._nearest; nearest.name = this._bodyName( near ); nearest.dist = best; }

		// flight path marker: where the velocity points on the screen
		let fpm = null;
		if ( this._shipVel.length() > 1e-4 ) {

			const q = _tmp.copy( this._shipVel ).normalize().multiplyScalar( 100 ).add( cam.position );
			const view = _tmp2.copy( q ).applyMatrix4( cam.matrixWorldInverse );
			if ( view.z < 0 ) {

				const n = q.project( cam );
				fpm = this._fpm;
				fpm.x = ( n.x * 0.5 + 0.5 ) * window.innerWidth;
				fpm.y = ( 0.5 - n.y * 0.5 ) * window.innerHeight;

			}

		}

		const o = this._shipS;
		o.speedC = f.speedC; o.radiusM = f.radiusM; o.rHorizon = f.rHorizon; o.rPhoton = f.rPhoton; o.rIsco = f.rIsco; o.thrust = this._thrust;
		{ const now = new Date(); o.shipClock = this.clocks.ship( now ); o.outsideClock = this.clocks.earth( now ); } o.earthRatio = this.clocks.ratio; o.warn = f.warn; o.nearest = nearest; o.bearingDeg = bearingDeg; o.course = course; o.tide = f.state === 'stretching' ? f.tide : null; o.fpm = fpm; o.cockpit = this.mode === 'cockpit';
		o.forecast = f.radiusM < 15 && f.state === 'flying' ? f.escapeForecast( FORECAST_BUDGET_MS ) : null;
		return o;

	}

	// ship modes: throttle and afterburner from the keys ( W / S / Shift, or the forced test command ), flight step,
	// the craft is drawn where the flight model puts it ( outgoing chart, world axes )
	_flightStep( dt ) {

		const f = this.flight, ship = this.ship, inp = this.input;
		_tmp.set( 0, 0, - 1 ).applyQuaternion( ship.quaternion ).toArray( this._fwdA );
		_tmp.set( 0, 1, 0 ).applyQuaternion( ship.quaternion ).toArray( this._upA );
		const forced = this.shipControl.forced;
		const ctl = this._flightCtl;
		const onFoot = this.mode === 'cockpit' && this.cockpit && this.cockpit.walking; // walking keys never fire the engines
		ctl.throttle = forced ? forced.throttle : onFoot ? 0 : this.shipControl.engine; // W / S through the engine spool ( 2 s up, 1 s down ); S is reverse thrust
		ctl.afterburner = ! onFoot && ! this.shipCamera.free.on && ( inp.down( 'ShiftLeft' ) || inp.down( 'ShiftRight' ) ); // free look: no afterburner either
		const burn = ! forced && ! onFoot && ! ctl.throttle && ! ctl.afterburner ? this.nav.throttle( dt ) : null; // a maneuver burn: throttled and cut at zero; the pilot's keys rule otherwise
		if ( burn !== null ) ctl.throttle = burn;
		f.update( dt, ctl );
		ship.position.set( f.positionOut[ 0 ], f.positionOut[ 1 ], f.positionOut[ 2 ] );

	}

	// the tracer's camera: the ship's tetrad ( at the camera position, which the chase view offsets from the
	// craft ) in ship modes, the static / ZAMO explore tetrad otherwise; fade only during the final crossing
	// off-axis projection: while the side panels are open the optical centre moves to the middle of the free gap
	// ( a shift of the projection's principal point, so the trace and the scene see the same lens ); 300 ms ease
	_lensShift( shipMode, dt ) {

		const cam = this.camera;
		const open = ! shipMode && this.ui.mode === 'explore' && ! this.ui.hidden;
		if ( open ) this._panelRects();
		const t = open && this._lensTarget ? this._lensTarget : [ 0, 0 ];
		const L = this.lens || ( this.lens = [ 0, 0 ] );
		const k = 1 - Math.exp( - Math.min( 0.1, dt ) * 11.5 ); // about 300 ms to settle
		L[ 0 ] += ( t[ 0 ] - L[ 0 ] ) * k;
		L[ 1 ] += ( t[ 1 ] - L[ 1 ] ) * k;
		if ( Math.abs( t[ 0 ] - L[ 0 ] ) < 1e-4 ) L[ 0 ] = t[ 0 ];
		if ( Math.abs( t[ 1 ] - L[ 1 ] ) < 1e-4 ) L[ 1 ] = t[ 1 ];
		cam.updateProjectionMatrix();
		const e = cam.projectionMatrix.elements;
		e[ 8 ] = - L[ 0 ]; e[ 9 ] = - L[ 1 ]; // ndc = tan * scale - e, so the axis lands at ( L0, L1 )
		cam.projectionMatrixInverse.copy( cam.projectionMatrix ).invert();

	}

	_cameraFrame( shipMode, dt ) {

		const p = this.camera.position;
		this.trace.setCameraTetrad( shipMode && ! this.nav.map.active ? this.flight.tetradAt( [ p.x, p.y, p.z ] ) : null );
		// the crossing fade goes through the post's manual exposure: the auto exposure meters before it, so it cannot
		// brighten the dimmed frame back, and the hull fades with the sky ( Trace's `fade` uniform stays 1 )
		this.post.params.exposure.value = ( shipMode ? this.flight.fade ** 4 : 1 ) * ( this._travel ? this._travel.dim : 1 );
		// a lit cabin is an interior, not space: meter it to a mid-grey with room to open up, the disk's peak cap still holds
		const inside = this.mode === 'cockpit';
		this.post.autoExposure.ref.value = inside ? ( this.cockpit?.walking ? CABIN_REF_LUM : COCKPIT_REF_LUM ) : SPACE_REF_LUM;
		this.post.autoExposure.max.value = inside ? COCKPIT_MAX_EXPOSURE : SPACE_MAX_EXPOSURE;
		if ( this._travel ) { this._fovBase = this.camera.fov; this.camera.fov = this._fovBase * this._travel.mul; }
		this._lensShift( shipMode, dt );

	}

	// GPU time. performance.now around onSubmittedWorkDone includes vsync and idle time and the engine does not wrap the whole
	// frame in timestamp queries, so: sample one frame in GPU_SAMPLE_EVERY ( one promise at a time ), take the median of
	// GPU_WINDOW samples, and let _onGpuTime judge the medians over seconds.
	_trackGpu( dt ) {

		if ( ! this._gpuPending && this.engine.frame % GPU_SAMPLE_EVERY === 0 ) {

			this._gpuPending = true;
			this._gpuStart = performance.now();
			GPU.queue.onSubmittedWorkDone().then( this._onGpuDone );

		}

		this.ui.frameMeter.push( dt );
		if ( this.fpsEl && this.engine.frame % 15 === 0 ) {

			this.fpsEl.textContent = `${ this.ui.frameMeter.fps.toFixed( 0 ) } fps  gpu ${ ( this.gpuMs ?? 0 ).toFixed( 1 ) } ms  rung ${ this._rung }/${ this._ladder.length - 1 }  dpr ${ this.engine.renderScale.toFixed( 2 ) }  scale ${ this.renderScale.toFixed( 2 ) }  steps ${ this.trace.maxStepsRest }/${ this.trace.maxStepsMoving }`;

		}

	}

	_onGpuSample( ms ) {

		this._gpuWin[ this._gpuN ++ ] = ms;
		if ( this._gpuN < GPU_WINDOW ) return;
		this._gpuN = 0;
		this._sorted.set( this._gpuWin );
		this._sorted.sort();
		this._onGpuTime( ( this._sorted[ GPU_WINDOW / 2 - 1 ] + this._sorted[ GPU_WINDOW / 2 ] ) / 2 );

	}

	// ms: the median GPU time of the last window. Calm on purpose ( see TARGET_MS ).
	_onGpuTime( ms ) {

		this.gpuMs = ms;
		const now = performance.now();
		if ( ! this.adaptive || ! ( now >= this._judgeAt ) ) return;
		if ( ! this._winStart ) this._winStart = now;
		this._winMeds.push( ms );
		// comfortably under target, and not moving: the only way back up
		if ( ms < TARGET_MS * SCALE_UP_FRAC && ! this._moving && now - this._lastMoveT > 1000 ) { if ( ! this._underSince ) this._underSince = now; }
		else this._underSince = 0;

		let med = 0;
		if ( now - this._winStart >= SCALE_WINDOW_MS ) {

			const m = this._winMeds.slice().sort( ( a, b ) => a - b );
			med = m[ m.length >> 1 ];
			this._winMeds.length = 0;
			this._winStart = now;
			this._overRun = med > TARGET_MS ? this._overRun + 1 : 0;

		}

		const L = this._ladder, cur = this._rung, last = L.length - 1;
		let next = cur;
		if ( med > TARGET_MS * JUMP_OVER ) {

			// far over: the first rung whose internal pixels fit the time budget, at once ( 2 s apart at most )
			if ( now - this._lastScaleChange < JUMP_GAP_MS ) { this._overRun = Math.max( this._overRun, SCALE_DOWN_WINDOWS ); return; }
			const want = rungPixels( L[ cur ] ) * JUMP_AIM * TARGET_MS / med;
			next = L.findIndex( ( r, i ) => i > cur && rungPixels( r ) <= want );
			if ( next < 0 ) next = last;

		} else {

			if ( now - this._lastScaleChange < SCALE_GAP_MS ) return;
			if ( this._overRun >= SCALE_DOWN_WINDOWS ) next = Math.min( last, cur + 1 );
			else if ( this._underSince && now - this._underSince >= SCALE_UP_MS ) next = Math.max( 0, cur - 1 );

		}

		if ( next === cur ) return;
		this._applyRung( next );
		this._lastScaleChange = now;
		this._overRun = 0;
		this._underSince = 0;
		this._winMeds.length = 0;
		this._winStart = now;

	}

}
