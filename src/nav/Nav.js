// Orbital navigation: the controller App talks to. One instance; with the switch off ( localStorage ru.orbitnav = 0 ) it touches nothing:
// no planet gravity ( flight.field null ), no warp, no overlay, M and the nav keys do nothing, the legend is the old one.
//
//   nav.keys()                       once a frame, after the input is enabled
//   nav.beforeFlight( dt, shipMode ) before the ship steers and flies: world time, warp, the hold's target
//   nav.cameraFrame( dt )            map view poses the camera
//   nav.afterWorld( dt, shipMode )   after the world moved: prediction, drawing, the panel
import { Hold, HOLDS, toShipAxes } from './hold.js';
import { MapView } from './MapView.js';
import { Predictor } from './Predictor.js';
import { NavOverlay, AMBER } from './NavOverlay.js';
import { NavPanel } from './NavPanel.js';
import { PlanetField } from './field.js';
import { buildNavModel } from './bodies.js';
import { shipMotion, makeMotion, orbitBasis, unit3 } from './frame.js';
import { stepWarp, warpAllowed } from './warp.js';
import { newNode, dragHandle, describe, dvMagnitude, nodeTotal, burnWindow, formatSpeed } from './maneuver.js';
import { THRUST } from '../flight/ShipFlight.js';
import { hullRect, legendRect } from './layout.js';
import { STRIDE } from './predict.js';
import { BODY_SLOTS } from './LinePass.js';
import { Vector3 } from '../engine/math/index.js';
import * as K from '../physics/kerrCPU.js';

export const NAV_KEY = 'ru.orbitnav';
const DV_PER_PX = 0.0001; // c of delta-v per px of handle drag
const PICK_PX = 16;
const BURN_ALIGN = 0.2; // rad: the engine fires only with the nose this close to the burn direction
const GREEN = [ 0.5, 0.9, 0.6 ], VIOLET = [ 0.72, 0.6, 0.95 ], CYAN = [ 0.43, 0.78, 0.9 ];
const MARKS = [ [ 'prograde', GREEN, 'pro', 1 ], [ 'retrograde', GREEN, 'pro', - 1 ], [ 'normal', VIOLET, 'nrm', 1 ], [ 'antinormal', VIOLET, 'nrm', - 1 ], [ 'radialout', CYAN, 'rad', 1 ], [ 'radialin', CYAN, 'rad', - 1 ] ];
const _s = new Vector3();

const readEnabled = () => { try { return localStorage.getItem( NAV_KEY ) !== '0'; } catch { return true; } };

export class Nav {

	constructor( app ) {

		this.app = app;
		this.hud = app.hud;
		this.flight = app.flight;
		this.enabled = readEnabled();
		this.model = { spin: 0, bodies: [] };
		this.field = new PlanetField( this.model );
		this.hold = new Hold();
		this.map = new MapView( app );
		this.predictor = new Predictor();
		this.overlay = new NavOverlay( this );
		this.panel = new NavPanel( this );
		this.node = null;
		this.warpReq = 1;
		this.motion = makeMotion();
		this.basis = { pro: [ 0, 0, 1 ], nrm: [ 0, 1, 0 ], rad: [ 1, 0, 0 ] };
		this._key = '';
		this._idle = false;
		this._lastTau = 0;
		this._drag = null;
		this._ballData = { radS: [ 0, 1, 0 ], northS: [ 0, 0, - 1 ], eastS: [ 1, 0, 0 ], marks: [] };
		this._panel = { ball: false, compact: false, speedText: '', frameText: '', warp: 1, hold: 'off', node: null, nodeVisible: false, labels: this.overlay.labels, map: false };
		this._bindMapPointer( app.engine.canvas );
		this.apply();

	}

	get result() {

		return this.predictor.result;

	}

	setEnabled( on ) {

		this.enabled = !! on;
		try { localStorage.setItem( NAV_KEY, on ? '1' : '0' ); } catch { /* private mode: the switch still works for the session */ }
		this.apply();

	}

	// bring the rest of the app in line with the switch
	apply() {

		const on = this.enabled, app = this.app;
		this.panel.setEnabled( on );
		if ( ! on ) {

			this.closeMap();
			this.flight.field = null;
			this.flight.warp = 1;
			this.warpReq = 1;
			this.hold.mode = 'off';
			this.node = null;
			app.shipControl.assist = null;
			this.predictor.clear();
			this.overlay.clear();
			this.hud.hull = this.hud.keepOut = null;

		} else {

			this._key = '';
			app.shipControl.assist = ( _dt, steering, tgt ) => this.hold.assist( steering, tgt, app.ship.quaternion );

		}

		if ( app.ui && app.ui.setNav ) app.ui.setNav( on );

	}

	setHold( id ) {

		if ( this.enabled && this.app.mode !== 'explore' ) this.hold.set( id );

	}

	deleteNode() {

		if ( ! this.node ) return;
		this.node = null;
		this.predictor.refresh();

	}

	closeMap() {

		if ( ! this.map.active ) return;
		this.map.close();
		this._mapChanged( false );

	}

	_mapChanged( on ) {

		const app = this.app;
		app.shipRenderer.enabled = on ? false : app.mode !== 'explore';
		app.fly.enabled = on ? false : app.mode === 'explore';
		if ( app.ui && app.ui.setMapView ) app.ui.setMapView( on );

	}

	toggleMap() {

		if ( this.map.active ) this.closeMap();
		else { this.map.open(); this._mapChanged( true ); }

	}

	// a model of the world's bodies, rebuilt when the system or the spin changed
	_syncModel() {

		const w = this.app.world, spin = K.cpuParams.spin;
		const key = `${ w.login }|${ w._moonStart }|${ spin.toFixed( 4 ) }`;
		if ( key === this._key ) return;
		this._key = key;
		const m = buildNavModel( w, spin );
		m.bodies = m.bodies.slice( 0, BODY_SLOTS );
		this.model = m;
		this.field = new PlanetField( m );
		this.flight.field = this.enabled ? this.field : null;
		this.node = null;
		this.predictor.clear();
		if ( this.map.active && this.map.focus >= 2 ) this.map.focus = 0;

	}

	// ---------------------------------------------------------------- per frame

	keys() {

		if ( ! this.enabled ) return;
		const inp = this.app.input, app = this.app;
		if ( app.ui.mode === 'galaxy' || app.ui.mode === 'lost' || app._travel ) return;
		if ( inp.hit( 'KeyM' ) ) this.toggleMap();
		if ( this.map.active && inp.hit( 'Tab' ) ) this.map.cycle( inp.down( 'ShiftLeft' ) || inp.down( 'ShiftRight' ) ? - 1 : 1 );
		if ( app.mode === 'explore' ) return;
		for ( const h of HOLDS ) if ( inp.hit( h.key ) ) this.hold.set( h.id );
		if ( inp.hit( 'Comma' ) ) this.warpReq = stepWarp( this.warpReq, - 1 );
		if ( inp.hit( 'Period' ) ) this.warpReq = stepWarp( this.warpReq, 1 );
		if ( inp.hit( 'Delete' ) || inp.hit( 'Backspace' ) ) this.deleteNode();

	}

	// the engine command during a maneuver burn ( the maneuver hold, the node's window, the nose on the burn ): throttled so the burn lasts
	// MIN_BURN_S, the node's delta-v shrinking as it is delivered and cut at exactly zero. null: not burning, the pilot's keys rule.
	throttle( dt ) {

		const node = this.node, f = this.flight;
		if ( ! this.enabled || ! node || this.hold.mode !== 'maneuver' || f.state !== 'flying' || f.warp > 1 ) return null;
		const { bm, start, end } = burnWindow( node, f.timeRate );
		if ( node.total0 && f.s.tau > end ) { this.deleteNode(); return null; } // the burn is over
		if ( f.s.tau < start || f.s.tau > end ) return null;
		if ( this.hold.error > BURN_ALIGN ) return 0; // the nose is not on the burn yet
		f.maneuver = true; // the burn is held to the same Lorentz cap the prediction applies, not the cruise cap
		return this._burnTick( node, bm, dt );

	}

	// one frame of the burn: the throttle that spreads the whole delta-v over the window, and the node's delta-v reduced by what it delivers
	_burnTick( node, bm, dt ) {

		const total = nodeTotal( node );
		node.total0 = total;
		const left = dvMagnitude( node.dv ), step = THRUST * dt * this.flight.timeRate; // c a full throttle delivers this frame
		const th = Math.min( total / bm / THRUST, left / step );
		const k = Math.max( 0, left - th * step ) / left;
		for ( let i = 0; i < 3; i ++ ) node.dv[ i ] *= k;
		if ( k < 1e-6 ) this.deleteNode();
		return th;

	}

	beforeFlight( shipMode ) {

		if ( ! this.enabled ) return;
		this._syncModel();
		const f = this.flight;
		if ( f.s.tau < this._lastTau - 1e-9 ) { this.node = null; this.warpReq = 1; this.predictor.clear(); } // a respawn or reset
		this._lastTau = f.s.tau;
		if ( ! shipMode ) { f.warp = 1; return; }
		f.syncWorldTime( this.app.timeM );
		let w = f.state === 'flying' ? this.warpReq : 1;
		const info = this.result && this.result.node, node = this.node;
		const burnStart = node ? burnWindow( node, f.timeRate ).start : Infinity;
		const ok = warpAllowed( { warp: w, r: f.radiusM, rHorizon: f.rHorizon, events: this.result ? this.result.events : null, tau: f.s.tau, burnStart, timeRate: f.timeRate } );
		if ( ok < w ) { w = ok; this.warpReq = ok; }
		f.warp = w;
		// the motion and the hold's target
		shipMotion( f.s, this.field, f.timeOffset, this.motion );
		orbitBasis( this.motion.dir, this.motion.rel, this.basis );
		const nodeDir = info && info.dv > 0 ? unit3( info.dvVec ) : null;
		this.hold.setWant( this.hold.desired( this.basis, nodeDir ) );

	}

	cameraFrame( dt ) {

		if ( this.map.active ) this.map.update( dt );

	}

	afterWorld( dt, shipMode ) {

		if ( ! this.enabled ) return;
		const app = this.app, f = this.flight, ui = app.ui;
		const hidden = ui.hidden || ui.mode === 'galaxy' || ui.mode === 'lost';
		const map = this.map.active;
		const flying = shipMode && f.state === 'flying';
		if ( flying ) this.predictor.tick( performance.now(), () => this._request() );
		else if ( this.result ) this.predictor.clear();
		const res = flying ? this.result : null;
		const inShip = shipMode && ! map && ui.mode === 'ship';
		const showBall = inShip && app.mode === 'chase', compact = inShip && app.mode === 'cockpit' && ! ( app.cockpit && app.cockpit.walking );
		if ( ( hidden && ! map ) || ( ! map && ! res && ! showBall && ! compact ) ) { this._rest(); return; } // nothing to draw: clear once, then no per-frame work
		this._idle = false;
		this.overlay.update( { camera: app.camera, map, res, tau: f.s.tau, timeRate: f.timeRate, ship: map && shipMode ? app.ship.position : null, ball: showBall ? this._ball() : null } );
		// the chase HUD lays its tapes and clocks out around the hull and the key list
		this.hud.hull = showBall ? hullRect( ( x, y, z, q ) => this.overlay.project( x, y, z, q ), app.ship ) : null;
		this.hud.keepOut = showBall ? legendRect( ui ) : null;
		this._updatePanel( map, showBall, compact, res );

	}

	// nothing is drawn: the overlay and panel are cleared on the first such frame only
	_rest() {

		this.hud.hull = this.hud.keepOut = null;
		if ( this._idle ) return;
		this._idle = true;
		this.overlay.clear();
		this.panel.hide();

	}

	_request() {

		const f = this.flight, s = f.s, node = this.node;
		// a burn under way keeps its remaining delta-v in the prediction, applied as an impulse now, once its node time has passed
		const live = node && ( node.total0 || s.tau <= burnWindow( node, f.timeRate ).end ) && node.tau <= s.tau;
		return { state: { P: s.P.slice(), p: s.p.slice(), pt: s.pt, t: s.t, tau: s.tau }, timeOffset: f.timeOffset, model: this.model, spin: K.cpuParams.spin, node: live ? { ...node, tau: s.tau + 1e-6 } : node };

	}

	// sphere orientation and the markers, in ship axes
	_ball() {

		const q = this.app.ship.quaternion, d = this._ballData;
		const toShip = ( v ) => toShipAxes( q, v[ 0 ], v[ 1 ], v[ 2 ], _s ).toArray();
		const rad = unit3( this.motion.rel, [ 0, 1, 0 ] );
		let north = [ - rad[ 0 ] * rad[ 1 ], 1 - rad[ 1 ] * rad[ 1 ], - rad[ 2 ] * rad[ 1 ] ];
		if ( Math.hypot( ...north ) < 1e-3 ) north = [ 1 - rad[ 0 ] * rad[ 0 ], - rad[ 1 ] * rad[ 0 ], - rad[ 2 ] * rad[ 0 ] ];
		north = unit3( north );
		d.radS = toShip( rad );
		d.northS = toShip( north );
		const e = d.radS, n = d.northS;
		d.eastS = [ e[ 1 ] * n[ 2 ] - e[ 2 ] * n[ 1 ], e[ 2 ] * n[ 0 ] - e[ 0 ] * n[ 2 ], e[ 0 ] * n[ 1 ] - e[ 1 ] * n[ 0 ] ];
		d.marks.length = 0;
		if ( this.motion.speed > 1e-5 ) {

			for ( const [ id, col, axis, sg ] of MARKS ) d.marks.push( { id, col, s: toShip( this.basis[ axis ].map( ( c ) => c * sg ) ) } );

		}

		const info = this.result && this.result.node;
		if ( info && info.dv > 0 ) d.marks.push( { id: 'maneuver', col: AMBER, s: toShip( unit3( info.dvVec ) ) } );
		return d;

	}

	// what the dash's Flight screen shows ( cockpit ): the ball's data and its readout, or null when nav is off or the ship is not flying
	attitude() {

		if ( ! this.enabled || this.flight.state !== 'flying' ) return null;
		const d = this._ball(), p = this._panel;
		this._texts( p );
		return { rad: d.radS, north: d.northS, marks: d.marks, text: `${ this.motion.frame >= 0 ? p.speedText + '  ' : '' }${ p.frameText }  x${ this.flight.warp }` }; // the dash prints the ZAMO speed itself

	}

	// the speed and the frame it is measured against: the ZAMO, or the planet inside its sphere
	_texts( p ) {

		const m = this.motion, body = m.frame >= 0 ? this.model.bodies[ m.frame ] : null;
		p.speedText = formatSpeed( m.speed, !! body );
		p.frameText = body ? `vs ${ body.name }` : 'vs ZAMO';

	}

	_updatePanel( map, showBall, compact, res ) {

		const f = this.flight, p = this._panel, hud = this.hud;
		p.ball = showBall;
		p.compact = compact;
		p.map = map;
		p.warp = f.warp;
		p.hold = this.hold.mode;
		if ( showBall || compact ) this._texts( p );

		const info = res && res.node;
		p.node = this.node && info ? describe( this.node, f.s.tau, f.timeRate ) : null;
		p.nodeVisible = !! p.node && ( map || showBall || compact );
		this.panel.update( p, hud.width, hud.height );

	}

	// ---------------------------------------------------------------- map pointer: click the path to place a node, drag a handle

	_bindMapPointer( canvas ) {

		let down = null;
		canvas.addEventListener( 'pointerdown', ( e ) => {

			if ( ! this.map.active || e.button !== 0 ) return;
			down = { x: e.clientX, y: e.clientY, moved: false };
			const h = this._handleAt( e.clientX, e.clientY );
			if ( h && this.node ) {

				this._drag = { h, x: e.clientX, y: e.clientY };
				this.map.dragging = true;
				try { canvas.setPointerCapture( e.pointerId ); } catch { /* synthesized */ }

			}

		} );
		canvas.addEventListener( 'pointermove', ( e ) => {

			if ( down && Math.hypot( e.clientX - down.x, e.clientY - down.y ) > 5 ) down.moved = true;
			const d = this._drag;
			if ( ! d || ! this.node ) return;
			const amount = ( ( e.clientX - d.x ) * d.h.dx + ( e.clientY - d.y ) * d.h.dy ) * DV_PER_PX;
			d.x = e.clientX; d.y = e.clientY;
			dragHandle( this.node, d.h.k, amount );
			this.predictor.refresh();

		} );
		canvas.addEventListener( 'pointerup', ( e ) => {

			const d = down;
			down = null;
			if ( this._drag ) { this._drag = null; this.map.dragging = false; return; }
			if ( ! this.map.active || ! d || d.moved || e.button !== 0 ) return;
			this._placeNode( e.clientX, e.clientY );

		} );

	}

	_handleAt( x, y ) {

		let best = null, bd = 14;
		for ( const h of this.overlay.handles ) { const d = Math.hypot( h.x - x, h.y - y ); if ( d < bd ) { bd = d; best = h; } }
		return best;

	}

	// the pre-burn path point nearest the click, within PICK_PX: a node at its proper time
	_placeNode( x, y ) {

		const res = this.result;
		if ( ! res || ! this.flight || this.flight.state !== 'flying' ) return;
		const pts = res.points, tau = this.flight.s.tau, ov = this.overlay, q = [ 0, 0, 0 ], w = [ 0, 0, 0 ];
		const end = this.node && res.nodeAt >= 0 ? res.nodeAt : res.count;
		let best = - 1, bd = PICK_PX;
		for ( let i = 0; i < end; i ++ ) {

			const o = i * STRIDE;
			if ( pts[ o + 5 ] <= tau + 0.5 ) continue;
			ov._world( pts[ o + 3 ], [ pts[ o ], pts[ o + 1 ], pts[ o + 2 ] ], w );
			if ( ! ov.project( w[ 0 ], w[ 1 ], w[ 2 ], q ) ) continue;
			const d = Math.hypot( q[ 0 ] - x, q[ 1 ] - y );
			if ( d < bd ) { bd = d; best = i; }

		}

		if ( best < 0 ) return;
		this.node = newNode( pts[ best * STRIDE + 5 ] );
		this.predictor.refresh();

	}

}
