// Relativistic flight model of the ship. G = c = M = 1, f64.
//
// The ship is a timelike body in Kerr: position P and covariant momentum ( p, pt ) in the INGOING
// Kerr-Schild chart (regular across the future horizon, the one a falling ship crosses), integrated by RK4
// on the geodesic Hamiltonian H = -1/2 with an engine 4-force on top. Everything the renderer needs is
// converted to the OUTGOING chart ( charts.js ): the chart the photons are traced in.
//
//   proper time  tau   advances dtWall * TIME_RATE per wall second
//   coordinate   t     the outgoing-chart time, the distant observer's clock; world time advances by dtdtau per tau
//
// Engine: each substep u += A dtau e with e the unit spacelike vector orthogonal to u along the commanded
// nose direction ( built in the outgoing chart, where the app's directions live, and pulled back ), then u is
// renormalised so g( u, u ) = -1.

import * as K from '../physics/kerrCPU.js';
import { pointToOut, pointToIn, jacobianToOut, invert4, mulMV, dot4, uFromState, stateFromU, zamoU, zamoGamma } from './charts.js';
import { buildTetrad, boostTetrad, viewTetrad } from './tetrad.js';
import { tideReadouts, tideFade, TAU_LOST } from './tide.js';
import { zamoOrbitalSpeed } from '../physics/orbits.js';

const sp = K.shipParams, op = K.cpuParams;

export const TIME_RATE = 10; // M per wall second, the same constant as App.js
export const THRUST = 0.05; // c per M at full throttle
export const AFTERBURNER = 15; // multiplier: 0.75 c/M, above the hover threshold at 1.1 r_photon ( ZAMO rest, a = 0.9 ), about 0.65 c/M
export const START_WORLD = [ 0, 4, 40 ];
const CROSS_R = 1.02; // x r+: crossing starts, the outgoing chart is singular below
const WARN_HORIZON = 1.15;
const CROSS_SECONDS = 1.2;
const DTDTAU_MAX = 50;
const R_STOP = 0.3; // below this the integration freezes ( ring singularity )
const MAX_SUBSTEPS = 4000;
export const GAMMA_MAX = 20; // a thrust kick that would take the ZAMO Lorentz factor past this is not applied
// the main engine ( W, S ) holds a cruise speed of 0.2 c relative to the local ZAMO: above it, a kick that would speed the craft up is
// skipped. Faster, the aberration squeezes the view ahead into a shrinking cone and flying forward reads as backing away. The
// afterburner ( Shift ) holds 0.5 c: it climbs out of a deep well by pushing against gravity, not by racing to a huge Lorentz factor
// ( past about 0.5 c the aberrated, Doppler-shifted view swings too fast to read ). Gravity is not capped: a fall still gathers speed.
export const BETA_CRUISE = 0.2;
const GAMMA_CRUISE = 1 / Math.sqrt( 1 - BETA_CRUISE * BETA_CRUISE );
export const BETA_AFTERBURNER = 0.5;
const GAMMA_AFTERBURNER = 1 / Math.sqrt( 1 - BETA_AFTERBURNER * BETA_AFTERBURNER );
// the warp drive: level k of WARPS multiplies the main engine's proper acceleration by WARPS[ k ] and raises its ZAMO speed cap from
// BETA_CRUISE ( level 1 ) to GAMMA_MAX ( the top level ), evenly in log Lorentz factor. Only while W fires forward ( never the afterburner,
// never a maneuver burn ). Time is not touched: tau runs at 1x.
export const WARPS = [ 1, 5, 10, 50, 100, 1000 ];
export function warpGamma( level ) {

	const i = Math.max( 0, WARPS.indexOf( level ) );
	return GAMMA_CRUISE * ( GAMMA_MAX / GAMMA_CRUISE ) ** ( i / ( WARPS.length - 1 ) );

}
const FORECAST_NEAR = 15; // M: the escape forecast exists only this close to the hole
const FORECAST_EVERY = 250; // ms between forecast recomputes
const FORECAST_TAU = 300; // M of proper time before a burn that has not failed counts as escaped
const RAILS_STEP = 0.5, RAILS_MAX = 4; // on rails ( the trajectory prediction ): the substep is this fraction of K.stepSize, at most RAILS_MAX M

const norm3 = ( v ) => {

	const x = v.x ?? v[ 0 ], y = v.y ?? v[ 1 ], z = v.z ?? v[ 2 ];
	const l = Math.hypot( x, y, z ) || 1;
	return [ x / l, y / l, z / l ];

};

const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];

// ship axes in world space: right, up, back (a right-handed triad: right x up = back)
export function shipBasis( forward, up = [ 0, 1, 0 ] ) {

	const back = norm3( forward ).map( ( x ) => - x );
	let right = cross( norm3( up ), back );
	if ( Math.hypot( ...right ) < 1e-6 ) right = cross( [ 0, 0, 1 ], back );
	right = norm3( right );
	return [ right, norm3( cross( back, right ) ), back ];

}

// the substep of the integrator: at most 0.1 M and a tenth of the local step scale; on rails ( the prediction ) larger, the same stepper
export function substepSize( P, left, rails = false ) {

	const k = K.stepSize( P, 1, sp );
	if ( rails ) return Math.min( left, RAILS_MAX, Math.max( 0.004, RAILS_STEP * k ) );
	return Math.min( left, Math.min( 0.1, Math.max( 0.004, 0.1 * k ) ) );

}

const finiteState = ( s ) => Number.isFinite( s.pt ) && Number.isFinite( s.t ) && s.P.every( Number.isFinite ) && s.p.every( Number.isFinite );
const save = ( to, from ) => {

	for ( let i = 0; i < 3; i ++ ) { to.P[ i ] = from.P[ i ]; to.p[ i ] = from.p[ i ]; }
	to.pt = from.pt; to.t = from.t; to.tau = from.tau;

};

export class ShipFlight {

	constructor( { startWorld = START_WORLD, timeRate = TIME_RATE } = {} ) {

		this.timeRate = timeRate;
		this.thrust = THRUST;
		this.afterburner = AFTERBURNER;
		this.field = null; // orbital navigation: the planets' pull ( nav/field.js ), applied after every substep; null: none
		this.timeOffset = 0; // world time minus the outgoing-chart time of the state, so the field finds the planets where they are
		this.warpLevel = 1; // warp drive level ( WARPS ): multiplies the main engine and lifts its speed cap, only while the main engine fires forward; time itself always runs at 1x
		this.maneuver = false; // set by orbital navigation before a frame's update: that frame's thrust is a maneuver burn, held to GAMMA_MAX instead of the cruise cap ( the prediction applies the burn the same way ); one frame only
		this.startWorld = startWorld;
		this.reset();

	}

	// the start: a prograde orbit at the start radius, so a ship left alone circles the hole instead of falling in. The ZAMO there is
	// boosted to the circular orbital speed along the azimuthal direction ( world +x at the default start ); the nose points along it.
	reset( startWorld = this.startWorld ) {

		const P = K.toKS( startWorld );
		const rho = Math.hypot( P[ 0 ], P[ 1 ] );
		const r = K.radius( P, op );
		const dir = K.fromKS( [ - P[ 1 ] / rho, P[ 0 ] / rho, 0 ] );
		this.setPose( { world: startWorld, beta: zamoOrbitalSpeed( r, op.spin ), dir, observer: 'zamo' } );
		this.forward = norm3( dir ); // the nose along the motion: the start reads as forward travel, not as sliding sideways past the hole
		this.spawnForward = this.forward.slice();
		this._outputs();

	}

	// finish setting a new state: clocks, outputs
	_begin() {

		const o = pointToOut( this.s.t, this.s.P, sp );
		this.t0 = o.t;
		this.s.tau = 0;
		this.state = 'flying';
		this.crossT = 0; // seconds into the crossing
		this.lostT = 0; // seconds since lost
		this.crash = - 1; // index of the body the ship hit, or -1
		this.lostReason = null; // 'Crashed into <name>' when the flight ended on a surface
		this.stretchT = 0; // ship proper seconds since the horizon crossing ( the 'stretching' phase clock )
		this.fade = 1;
		this.dtdtau = 1;
		this._basis = shipBasis( [ 0, 0, - 1 ] );
		this._frozen = null; // { Pout, uout } at 1.02 r+
		this._fc = null; // escape forecast: the last finished answer
		this._fcJob = null; // the forecast being integrated, a slice per frame
		this.forward = [ 0, 0, - 1 ];
		this.up = [ 0, 1, 0 ];
		this._outputs();

	}

	respawn() {

		this.reset();

	}

	// place the ship ( tests, screenshots ): world position of the OUTGOING chart, a ZAMO observer
	// boosted to speed beta ( fraction of c, measured by the ZAMO ) along the world direction dir
	setPose( { world, beta = 0, dir = [ 0, 0, - 1 ], observer = 'zamo' } ) {

		const Pout = K.toKS( world );
		const u0 = observer === 'static' ? [ 1, 0, 0, 0 ] : zamoU( Pout, op );
		const t = buildTetrad( Pout, u0, [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ], op );
		const d = norm3( dir );
		const gam = 1 / Math.sqrt( 1 - beta * beta );
		const leg = [ t.e1, t.e2, t.e3 ];
		const uOut = [ 0, 1, 2, 3 ].map( ( i ) => gam * ( t.e0[ i ] + beta * ( d[ 0 ] * leg[ 0 ][ i ] + d[ 1 ] * leg[ 1 ][ i ] + d[ 2 ] * leg[ 2 ][ i ] ) ) );
		const Pin = pointToIn( 0, Pout, sp );
		const uIn = mulMV( invert4( jacobianToOut( Pin.P, sp ) ), uOut );
		this.s = stateFromU( Pin.P, uIn, sp );
		this.s.t = Pin.t;
		this._begin();
		this.forward = d;
		this._outputs();

	}

	// advance by proper time dtau ( M ). controls: { forward, throttle -1..1, afterburner }, world axes. A negative throttle
	// pushes along -forward ( reverse thrust ). Thrust is applied only when the state is 'flying' unless opts.force.
	// A step that leaves a non-finite state is undone: the last finite state stays. Returns this.
	advanceProper( dtau, controls = null, { force = false, rails = false } = {} ) {

		const s = this.s;
		let A = 0, fwd = null, cap = GAMMA_MAX, fit = false;
		if ( controls && ( this.state === 'flying' || force ) && controls.throttle ) {

			const th = Math.max( - 1, Math.min( 1, controls.throttle ) );
			const wl = th > 0 && ! controls.afterburner && ! this.maneuver ? controls.warp || 1 : 1; // the warp drive: forward main engine only
			A = this.thrust * Math.abs( th ) * ( controls.afterburner ? this.afterburner : wl );
			fwd = norm3( controls.forward ).map( ( x ) => x * Math.sign( th ) );
			cap = controls.afterburner ? GAMMA_AFTERBURNER : this.maneuver ? GAMMA_MAX : wl > 1 ? warpGamma( wl ) : GAMMA_CRUISE;
			fit = wl > 1;

		}

		this.maneuver = false;

		const good = this._good || ( this._good = { P: [ 0, 0, 0 ], p: [ 0, 0, 0 ], pt: 0, t: 0, tau: 0 } );
		save( good, s );
		let left = dtau, n = 0;
		while ( left > 1e-12 && n ++ < MAX_SUBSTEPS ) {

			const r = K.radius( s.P, sp );
			if ( r < R_STOP || ! Number.isFinite( r ) ) break;
			const h = this.field ? Math.min( substepSize( s.P, left, rails ), this.field.cap ) : substepSize( s.P, left, rails );
			this.substep( s, h, A, fwd, cap, fit );
			if ( ! finiteState( s ) ) { save( s, good ); break; }
			save( good, s );
			left -= h;
			if ( this.crash >= 0 ) break;

		}

		return this;

	}

	// one RK4 step of the geodesic, then the engine kick, then the planets' pull ( the same place the engine force enters )
	substep( s, h, A, fwd, cap = GAMMA_MAX, fit = false ) {

		K.shipStep( s, null, h, sp );
		if ( A > 0 ) this._kick( s, A * h, fwd, cap, fit );
		if ( this.field ) this._pull( s, h );

	}

	// Newtonian pull of the bodies as a 4-force in the ship's local frame: magnitude m / d^2 toward each body ( summed ), the bodies where
	// they are at the world time of the state. Touching a body's surface is a crash ( field.hit ).
	_pull( s, h ) {

		const o = pointToOut( s.t, s.P, sp );
		const a = this.field.pull( o.t + this.timeOffset, K.fromKS( o.P ) );
		if ( this.field.hit >= 0 && this.crash < 0 && s === this.s ) this.crash = this.field.hit; // not the escape forecast's clone
		if ( a > 0 ) this._kick( s, a * h, this.field.acc, GAMMA_MAX );

	}

	// tell the flight what world time it is now ( the clock the planets run on ); call before the frame's update
	syncWorldTime( timeM ) {

		this.timeOffset = timeM - pointToOut( this.s.t, this.s.P, sp ).t;

	}

	// u += dv e, e the unit spacelike vector orthogonal to u along the commanded direction. Skipped when it would
	// raise the ZAMO Lorentz factor past cap ( GAMMA_MAX, or GAMMA_CRUISE for the main engine; a kick that lowers it always applies ).
	// fit ( the warp drive, whose kicks can be large ): a kick past the cap is cut back to the one that lands on it instead of skipped.
	_kick( s, dv, fwd, cap = GAMMA_MAX, fit = false ) {

		const Jf = jacobianToOut( s.P, sp );
		const o = pointToOut( 0, s.P, sp );
		const uIn = uFromState( s.P, s.p, s.pt, sp );
		const uOut = mulMV( Jf, uIn );
		const g = K.metric( o.P, op );
		const k = K.toKS( fwd );
		const n = [ 0, k[ 0 ], k[ 1 ], k[ 2 ] ];
		const c = dot4( g, uOut, n );
		const v = n.map( ( x, i ) => x + c * uOut[ i ] );
		const vn = Math.sqrt( dot4( g, v, v ) );
		if ( ! ( vn > 1e-9 ) ) return;
		const eIn = mulMV( invert4( Jf ), v.map( ( x ) => x / vn ) );
		// a plain kick, or ( fit ) the exact boost by the rapidity dv: a kick of 1 or more would leave the timelike cone
		const kicked = ( d ) => stateFromU( s.P, uIn.map( ( x, i ) => fit ? Math.cosh( d ) * x + Math.sinh( d ) * eIn[ i ] : x + d * eIn[ i ] ), sp );
		let st = kicked( dv );
		let gNew = zamoGamma( s.P, st.p, st.pt, sp );
		if ( ! Number.isFinite( gNew ) ) return;
		const g0 = zamoGamma( s.P, s.p, s.pt, sp );
		if ( gNew > cap && gNew > g0 ) {

			if ( ! fit || g0 >= cap ) return;
			let lo = 0, hi = dv; // the largest kick that stays under the cap
			for ( let i = 0; i < 14; i ++ ) {

				const mid = 0.5 * ( lo + hi );
				const t = kicked( mid );
				const gm = zamoGamma( s.P, t.p, t.pt, sp );
				if ( Number.isFinite( gm ) && gm <= cap ) { lo = mid; st = t; gNew = gm; } else hi = mid;

			}

			if ( lo === 0 ) return;

		}

		s.p = st.p;
		s.pt = st.pt;

	}

	// Can a full burn straight away from the hole get out? 'free': the main engine alone; 'afterburner': only with it;
	// 'none': no return. A clone of the state is integrated with full thrust along the world direction from the hole to
	// the ship ( main engine first, then the afterburner from the same start ) until r passes max( 1.5 r, r + 10 ) while
	// moving out ( escaped ), falls below 1.02 r+ ( failed ) or FORECAST_TAU of proper time pass ( escaped if r grew ).
	// Beyond FORECAST_NEAR M it is 'free'. A fresh forecast starts at most every FORECAST_EVERY ms; the integration runs
	// in slices of budgetMs per call ( the frame loop passes about 1 ms: a full forecast can cost 10 ms ), and the last
	// finished answer is returned meanwhile ( null before the first one ). No budget: it finishes in this call.
	escapeForecast( budgetMs = Infinity ) {

		const r0 = K.radius( this.s.P, sp );
		if ( this.state !== 'flying' ) return 'none';
		if ( r0 >= FORECAST_NEAR ) { this._fcJob = null; return 'free'; }
		const clock = () => ( typeof performance !== 'undefined' ? performance.now() : Date.now() );
		const t0 = clock();
		if ( ! this._fcJob && ( ! this._fc || t0 - this._fcAt >= FORECAST_EVERY ) ) {

			const start = { P: [ ...this.s.P ], p: [ ...this.s.p ], pt: this.s.pt, t: this.s.t, tau: 0 };
			this._fcJob = { start, c: null, ab: false, tau: 0, r: r0, r0, rGoal: Math.max( 1.5 * r0, r0 + 10 ), rFail: CROSS_R * this.rHorizon,
				out: this.positionOut ? norm3( this.positionOut ) : [ 0, 0, 1 ] };

		}

		const j = this._fcJob;
		if ( ! j ) return this._fc;
		let n = 0;
		for ( ;; ) {

			if ( ! j.c ) { j.c = { ...j.start, P: [ ...j.start.P ], p: [ ...j.start.p ] }; j.tau = 0; j.r = j.r0; }
			// one burn step; verdict: true escaped, false failed, null still going
			let verdict = null;
			if ( j.tau >= FORECAST_TAU ) verdict = j.r > j.r0;
			else {

				const h = Math.min( 0.25, Math.max( 0.01, 0.12 * K.stepSize( j.c.P, 1, sp ) ) );
				this.substep( j.c, h, this.thrust * ( j.ab ? this.afterburner : 1 ), j.out, j.ab ? GAMMA_AFTERBURNER : GAMMA_CRUISE );
				j.tau += h;
				const rn = finiteState( j.c ) ? K.radius( j.c.P, sp ) : NaN;
				if ( ! ( rn >= j.rFail ) ) verdict = false;
				else if ( rn > j.rGoal && rn > j.r ) verdict = true;
				j.r = rn;

			}

			if ( verdict !== null ) {

				if ( verdict || j.ab ) {

					this._fc = verdict ? ( j.ab ? 'afterburner' : 'free' ) : 'none';
					this._fcAt = clock();
					this._fcJob = null;
					return this._fc;

				}

				j.ab = true; // the main engine fails: try the afterburner from the same start
				j.c = null;

			}

			if ( ( ++ n & 31 ) === 0 && clock() - t0 >= budgetMs ) return this._fc;

		}

	}

	// per frame. ctl: { forward, up, throttle -1..1 ( negative: reverse ), afterburner }
	update( dtWall, ctl = {} ) {

		dtWall = Math.min( Math.max( dtWall, 0 ), 0.1 );
		if ( ctl.forward ) {

			this.forward = norm3( ctl.forward );
			if ( ctl.up ) this.up = norm3( ctl.up );

		}

		// proper time always runs at 1x; the warp level matters only to a forward main-engine burn
		this.advanceProper( dtWall * this.timeRate, ctl.forward ? { forward: this.forward, throttle: ctl.throttle || 0, afterburner: !! ctl.afterburner, warp: this.warpLevel } : null );
		const r = K.radius( this.s.P, sp );
		if ( this.crash >= 0 && this.state === 'flying' ) {

			this.state = 'lost';
			this.lostReason = this.field.reason( this.crash );
			this.lostT = 0;

		} else if ( this.state === 'flying' && r <= CROSS_R * this.rHorizon ) {

			this.state = 'crossing';
			this.crossT = 0;

		} else if ( this.state === 'crossing' ) {

			// nothing stretches outside the horizon: the stretch starts the frame the ship is inside r+
			this.crossT += dtWall;
			if ( r < this.rHorizon ) {

				this.state = 'stretching';
				this.stretchT = 0;

			} else if ( this.crossT >= CROSS_SECONDS ) this.state = 'lost';

		} else if ( this.state === 'stretching' ) {

			// proper time: tau advances dtWall * timeRate in M, which is dtWall in ship seconds
			this.crossT += dtWall;
			this.stretchT += dtWall;
			if ( this.stretchT >= TAU_LOST ) this.state = 'lost';

		} else if ( this.state === 'lost' ) this.lostT += dtWall;

		this._outputs();
		return this;

	}

	get rHorizon() {

		return op.rHorizon;

	}

	// tetrad of the ship at an arbitrary world point near it ( the chase camera ), same 4-velocity, legs
	// re-orthonormalised there. During the crossing it carries the visual collapse ( see _outputs ).
	tetradAt( world ) {

		const fz = this._frozen;
		if ( ! fz ) return this.cameraTetrad;
		const P = world ? K.toKS( world ) : fz.Pout;
		if ( this.state === 'flying' ) return viewTetrad( P, fz.uout, this._basis, op ); // see viewTetrad: no backwards look on a burn
		const t = this._collapse( buildTetrad( P, fz.uout, this._basis, op ) );
		return t;

	}

	// VISUAL APPROXIMATION, not physics: while the ship is crossing, the camera is held at its last converted pose
	// ( the outgoing chart is singular at the horizon ) and boosted toward the ship's back with a growing speed, so
	// the aberration crowds the outside sky into a shrinking ring before the fade reaches black.
	_collapse( t ) {

		const x = Math.min( 1, this.crossT / CROSS_SECONDS );
		const b = 0.995 * x * x;
		const back = this._basis[ 2 ];
		return boostTetrad( t, back.map( ( c ) => c * b ) );

	}

	_outputs() {

		const s = this.s, a = sp.spin;
		const r = K.radius( s.P, sp );
		const rH = op.rHorizon;
		this.radiusM = r;
		this.rPhoton = 2 * ( 1 + Math.cos( 2 / 3 * Math.acos( - a ) ) );
		this.rIsco = op.rIsco;
		this.tau = s.tau;
		this.shipClock = s.tau / this.timeRate;
		this.warn = r < WARN_HORIZON * rH ? 'horizon' : r < this.rPhoton ? 'photon' : 'none';
		const gam = zamoGamma( s.P, s.p, s.pt, sp );
		this.speedC = Number.isFinite( gam ) && gam > 1 ? Math.sqrt( 1 - 1 / ( gam * gam ) ) : 0;
		const rate = K.shipTimeRate( s.P, s.p, s.pt, sp );

		if ( r > CROSS_R * rH && this.state === 'flying' ) {

			const o = pointToOut( s.t, s.P, sp );
			const u = uFromState( s.P, s.p, s.pt, sp );
			const uOut = mulMV( jacobianToOut( s.P, sp ), u );
			this._basis = shipBasis( this.forward, this.up );
			this._frozen = { Pout: o.P, uout: uOut };
			this.tOut = o.t - this.t0;
			this.positionOut = K.fromKS( o.P );
			this.cameraTetrad = buildTetrad( o.P, uOut, this._basis, op );
			// dt_out / dtau = dt_in / dtau - ( 4 r / Delta ) dr / dtau
			const e = 1e-5, uu = u;
			const rp = K.radius( [ s.P[ 0 ] + e * uu[ 1 ], s.P[ 1 ] + e * uu[ 2 ], s.P[ 2 ] + e * uu[ 3 ] ], sp );
			const rm = K.radius( [ s.P[ 0 ] - e * uu[ 1 ], s.P[ 1 ] - e * uu[ 2 ], s.P[ 2 ] - e * uu[ 3 ] ], sp );
			const drdtau = ( rp - rm ) / ( 2 * e );
			const Delta = r * r - 2 * r + a * a;
			const v = rate - 4 * r / Delta * drdtau;
			this.dtdtau = Number.isFinite( v ) ? Math.min( DTDTAU_MAX, Math.max( 0, v ) ) : DTDTAU_MAX;
			this.fade = 1;

		} else {

			// crossing / lost: pose and tetrad stay at the last converted state; the outside clock races
			this.dtdtau = DTDTAU_MAX;
			if ( this.state === 'flying' ) this.dtdtau = Math.min( DTDTAU_MAX, Math.max( 0, rate ) );
			this.fade = this.state === 'lost' ? 0 : this.state === 'stretching' ? tideFade( this.stretchT ) : 1; // stays 1 through the crossing
			if ( this._frozen ) this.cameraTetrad = this.state === 'flying' ? this.cameraTetrad : this._collapse( buildTetrad( this._frozen.Pout, this._frozen.uout, this._basis, op ) );

		}

		this.outsideClock = ( this.tOut ?? 0 ) / this.timeRate;
		// tidal readouts and the vertex-shader uniforms ( see tide.js ): zero stretch until the horizon is behind the ship
		const phase = this.state === 'stretching' ? 'stretching' : this.state === 'lost' ? 'gone' : 'outside';
		this.tide = tideReadouts( phase, phase === 'gone' ? TAU_LOST : this.stretchT, r, rH );

	}

}
