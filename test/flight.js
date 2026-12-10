// Flight model tests, run in headless Chrome by test/run.mjs (node test/run.mjs flight).
// CPU: chart conversion, orbits, falls, thrust, escape. GPU: the tetrad photon init and a ship-mode trace in the ergosphere.
import { GPU } from '../src/engine/gpu/GPU.js';
import { ComputeKernel } from '../src/engine/gpu/Compute.js';
import { StorageBuffer, Texture } from '../src/engine/gpu/Texture.js';
import { UniformBlock } from '../src/engine/gpu/Uniforms.js';
import { readBuffer, readTexture } from '../src/engine/gpu/Readback.js';
import { ShaderModule } from '../src/engine/gpu/Shader.js';
import { setFrameCamera } from '../src/engine/render/Frame.js';
import { PerspectiveCamera } from '../src/engine/scene/Camera.js';
import { fromHalfFloat } from '../src/engine/math/DataUtils.js';
import { kerrModule, setSpin } from '../src/physics/kerr.js';
import { Blackbody } from '../src/render/Blackbody.js';
import { Trace } from '../src/render/Trace.js';
import * as K from '../src/physics/kerrCPU.js';
import { pointToOut, jacobianToOut, mulMV, dot4, uFromState, stateFromU, zamoGamma } from '../src/flight/charts.js';
import { exploreTetrad, viewTetrad, buildTetrad } from '../src/flight/tetrad.js';
import { zamoU } from '../src/flight/charts.js';
import { ShipFlight, BETA_CRUISE, BETA_AFTERBURNER, GAMMA_MAX, THRUST, AFTERBURNER } from '../src/flight/ShipFlight.js';
import { zamoOrbitalSpeed } from '../src/physics/orbits.js';
import { ShipControl, ALPHA, INERTIA } from '../src/ship/ShipControl.js';
import { Hold } from '../src/nav/hold.js';
import { Quaternion, Vector3 } from '../src/engine/math/index.js';
import { EarthClock, formatTod, formatRatio } from '../src/flight/earthClock.js';
import { stretchS, tidalGPerM, tideReadouts, TAIL_Z, NOSE_Z, HULL_LEN, TAU_LOST } from '../src/flight/tide.js';
import { EXIT_Z, HULL } from '../src/ship/ShipGeometry.js';

const checks = []; window.__checks = checks; // partial progress for a runner that times out
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const fmt = ( v, d = 5 ) => Number( v ).toPrecision( d );

function mulberry32( seed ) {

	return () => {

		seed = ( seed + 0x6D2B79F5 ) | 0;
		let t = Math.imul( seed ^ ( seed >>> 15 ), 1 | seed );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

const A_SPIN = 0.9;
setSpin( A_SPIN );
const sp = K.shipParams, op = K.cpuParams;

// ---------------------------------------------------------------------------------- 1. chart agreement

// a bound, mildly eccentric geodesic outside the horizon: integrate it in the ingoing chart and, from the converted
// initial state, in the outgoing chart; convert the ingoing track and compare
function checkCharts() {

	const parts = [];
	let worstAll = 0, worstJ = 0;
	for ( const [ r0, dv ] of [ [ 9, [ 0.03, - 0.02, 0.025 ] ], [ 6.5, [ 0.0, 0.05, - 0.04 ] ] ] ) {

		const orb = K.circularOrbitState( r0, A_SPIN, 0.7, 'in' );
		const u = uFromState( orb.P, orb.p, orb.pt, sp );
		const u0 = [ u[ 0 ], u[ 1 ] + dv[ 0 ], u[ 2 ] + dv[ 1 ], u[ 3 ] + dv[ 2 ] ];
		const sIn = stateFromU( orb.P, u0, sp );
		const o = pointToOut( 0, sIn.P, sp );
		const uo = mulMV( jacobianToOut( sIn.P, sp ), u0 );
		const sOut = stateFromU( o.P, uo, op );
		let worst = 0, rmin = 1e9;
		const h = 0.01, N = 5000; // 50 M of proper time
		for ( let i = 0; i < N; i ++ ) {

			K.shipStep( sIn, null, h, sp );
			K.shipStep( sOut, null, h, op );
			const c = pointToOut( sIn.t, sIn.P, sp );
			const d = Math.hypot( c.P[ 0 ] - sOut.P[ 0 ], c.P[ 1 ] - sOut.P[ 1 ], c.P[ 2 ] - sOut.P[ 2 ] ) / Math.hypot( ...sOut.P );
			// position only: the two charts' coordinate times differ by a function of r, so t is not compared
			worst = Math.max( worst, d );
			rmin = Math.min( rmin, K.radius( sIn.P, sp ) );
			if ( i % 500 === 0 ) {

				// Jacobian: the pushed ingoing 4-velocity is the outgoing integrator's
				const ui = uFromState( sIn.P, sIn.p, sIn.pt, sp );
				const uJ = mulMV( jacobianToOut( sIn.P, sp ), ui );
				const uO = uFromState( sOut.P, sOut.p, sOut.pt, op );
				worstJ = Math.max( worstJ, ...uJ.map( ( x, k ) => Math.abs( x - uO[ k ] ) / ( 1 + Math.abs( uO[ k ] ) ) ) );

			}

		}

		// t: the converted ingoing time differs from the outgoing integrator's t by a constant
		const c = pointToOut( sIn.t, sIn.P, sp );
		const dtOff = ( c.t - sOut.t ) - ( o.t - 0 );
		worstAll = Math.max( worstAll, worst );
		parts.push( `r0 ${ r0 }: max relative position error ${ worst.toExponential( 2 ) } over ${ fmt( N * h, 3 ) } M (rmin ${ fmt( rmin, 4 ) }), t drift ${ dtOff.toExponential( 1 ) }` );

	}

	check( 'chart conversion agrees', worstAll < 1e-6, parts.join( '; ' ) );
	check( 'chart Jacobian pushes the 4-velocity', worstJ < 1e-6, `max component error ${ worstJ.toExponential( 2 ) }` );

}

// ---------------------------------------------------------------------------------- 2. circular orbit

function checkOrbit() {

	const f = new ShipFlight();
	const r0 = 10;
	f.s = K.circularOrbitState( r0, A_SPIN, 0, 'in' );
	f._begin();
	let rmin = 1e9, rmax = 0, worstU = 0;
	const T = 2 * Math.PI / ( 1 / ( r0 ** 1.5 + A_SPIN ) ) / ( ( r0 ** 1.5 + A_SPIN ) / ( r0 ** 0.75 * Math.sqrt( r0 ** 1.5 - 3 * Math.sqrt( r0 ) + 2 * A_SPIN ) ) ); // proper-time period
	const total = 10 * T;
	for ( let t = 0; t < total; t += 2 ) {

		f.advanceProper( 2 );
		const r = K.radius( f.s.P, sp );
		rmin = Math.min( rmin, r );
		rmax = Math.max( rmax, r );
		const u = uFromState( f.s.P, f.s.p, f.s.pt, sp );
		worstU = Math.max( worstU, Math.abs( dot4( K.metric( f.s.P, sp ), u, u ) + 1 ) );

	}

	const dev = Math.max( Math.abs( rmin - r0 ), Math.abs( rmax - r0 ) ) / r0;
	check( 'coasting circular orbit r = 10', dev < 0.01 && worstU < 1e-9, `10 orbits (${ fmt( total, 5 ) } M proper): r in [${ fmt( rmin, 6 ) }, ${ fmt( rmax, 6 ) }] (${ ( 100 * dev ).toExponential( 1 ) } %), max |g(u,u) + 1| ${ worstU.toExponential( 1 ) }` );

	// the default start is a real orbit: a ship left alone there keeps its radius ( it used to start at rest and fall in )
	const g = new ShipFlight();
	const gr0 = g.radiusM;
	let gmin = 1e9, gmax = 0;
	for ( let t = 0; t < 4000; t += 2 ) { g.advanceProper( 2 ); const r = K.radius( g.s.P, sp ); gmin = Math.min( gmin, r ); gmax = Math.max( gmax, r ); }
	check( 'start: a ship left alone at the start pose stays in orbit', g.state === 'flying' && gmin > 0.98 * gr0 && gmax < 1.02 * gr0, `start r ${ fmt( gr0, 5 ) }, 4000 M proper: r in [${ fmt( gmin, 5 ) }, ${ fmt( gmax, 5 ) }], ${ g.state }` );

}

// ---------------------------------------------------------------------------------- 3. radial drop

function checkDrop() {

	const f = new ShipFlight();
	f.setPose( { world: [ 0, 0, 20 ], observer: 'static' } ); // dropped from rest ( the default start is an orbit )
	const seen = [ f.state ];
	const times = {};
	let frames = 0, rOk = true;
	while ( f.state !== 'lost' && frames < 20000 ) {

		f.update( 1 / 60, { forward: [ 0, 0, - 1 ], throttle: 0 } );
		frames ++;
		if ( f.state !== seen[ seen.length - 1 ] ) {

			seen.push( f.state );
			times[ f.state ] = { r: f.radiusM, ship: f.shipClock, out: f.outsideClock };

		}

		if ( ! Number.isFinite( f.radiusM ) ) rOk = false;

	}

	const order = seen.join( ' > ' ) === 'flying > crossing > stretching > lost';
	const rc = times.crossing ? times.crossing.r : NaN;
	const crossOk = rc > 1.0 && rc <= 1.02 * f.rHorizon;
	const speedUp = times.crossing && times.crossing.out > 1.2 * times.crossing.ship;
	f.respawn();
	const back = Math.hypot( f.positionOut[ 0 ] - 0, f.positionOut[ 1 ] - 4, f.positionOut[ 2 ] - 40 );
	check( 'radial drop from r = 20: flying, crossing, stretching, lost', order && crossOk && rOk && speedUp, `${ seen.join( ' > ' ) } after ${ frames } frames; crossing at r ${ fmt( rc, 5 ) } (r+ ${ fmt( f.rHorizon, 5 ) }), ship clock ${ fmt( times.crossing && times.crossing.ship, 4 ) } s vs outside clock ${ fmt( times.crossing && times.crossing.out, 4 ) } s` );
	check( 'respawn returns to the start pose', f.state === 'flying' && back < 1e-9 && Math.abs( f.radiusM - 40.19 ) < 0.01 && f.shipClock === 0, `state ${ f.state }, position off the start pose by ${ back.toExponential( 1 ) }, r ${ fmt( f.radiusM, 6 ) }` );

}

// ---------------------------------------------------------------------------------- 3b. spaghettification

function checkTide() {

	const f = new ShipFlight();
	f.setPose( { world: [ 0, 0, 20 ], observer: 'static' } ); // dropped from rest ( the default start is an orbit )
	const rH = f.rHorizon;
	let outside = 0, outsideBad = 0;
	let frames = 0, firstStretch = null, prevState = f.state, prevNose = 0, noseMono = true, fadeOk = true, lostAt = NaN, startedFrom = '';
	let stretchFrames = 0, lastNose = 0, firstNose = 0;
	while ( f.state !== 'lost' && frames < 40000 ) {

		f.update( 1 / 60, { forward: [ 0, 0, - 1 ], throttle: 0 } );
		frames ++;
		const t = f.tide;
		if ( f.state === 'flying' || f.state === 'crossing' ) {

			outside ++;
			if ( ! ( t.k === 0 && t.l0 === 1 && t.slide === 0 && t.phase === 'outside' && f.fade === 1 ) ) outsideBad ++;

		}

		if ( f.state === 'stretching' ) {

			if ( ! firstStretch ) {

				firstStretch = { r: f.radiusM, tau: t.tau, was: prevState };
				startedFrom = prevState;
				firstNose = t.noseAheadM;

			}

			stretchFrames ++;
			if ( t.noseAheadM < prevNose - 1e-9 ) noseMono = false;
			prevNose = lastNose = t.noseAheadM;
			if ( f.stretchT < 7.2 && f.fade !== 1 ) fadeOk = false;
			if ( f.fade > 1 || f.fade < 0 ) fadeOk = false;

		}

		prevState = f.state;

	}

	lostAt = f.stretchT;
	const lastFade = f.fade;

	// 1000 sampled static/boosted states outside the horizon at random radii: the uniforms stay exactly the intact ship
	const rnd = mulberry32( 11 );
	let poseBad = 0;
	for ( let i = 0; i < 1000; i ++ ) {

		const r = 1.6 + rnd() * 60;
		const ang = rnd() * 2 * Math.PI;
		const rho = Math.sqrt( r * r + A_SPIN * A_SPIN );
		f.setPose( { world: [ rho * Math.cos( ang ), ( rnd() - 0.5 ) * r, rho * Math.sin( ang ) ], beta: rnd() * 0.8, dir: [ rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 ] } );
		const t = f.tide;
		if ( ! ( t.k === 0 && t.l0 === 1 && t.slide === 0 && t.phase === 'outside' && t.stretchNose === 1 ) ) poseBad ++;

	}

	check( 'tide: outside the horizon the uniforms are exactly k = 0, l0 = 1, slide = 0 ( 1000 sampled poses + the whole fall )', outsideBad === 0 && poseBad === 0 && outside > 100, `${ outside } fall frames and 1000 poses, ${ outsideBad + poseBad } off`, );
	check( 'tide: stretching starts only after the crossing, and inside the horizon', startedFrom === 'crossing' && firstStretch && firstStretch.r < rH && firstStretch.tau < 0.1, firstStretch ? `entered from ${ startedFrom } at r ${ fmt( firstStretch.r, 5 ) } ( r+ ${ fmt( rH, 5 ) } ), tau ${ fmt( firstStretch.tau, 3 ) }` : 'never entered' );

	// s( u ) monotonic in u for a sweep of tau, and in tau for the nose
	let mono = true, taus = 0;
	for ( let tau = 0; tau <= 8; tau += 0.05 ) {

		const r = tideReadouts( 'stretching', tau, 1, rH );
		let prev = - 1;
		for ( let i = 0; i <= 200; i ++ ) {

			const sv = stretchS( i / 200, r.k, r.l0 );
			if ( ! ( sv > prev ) ) mono = false;
			prev = sv;

		}

		taus ++;

	}

	check( 'tide: s( u ) is monotonic in u at every tau, and k = 0, l0 = 1 is the intact hull', mono && stretchS( 0.3, 0, 1 ) === HULL_LEN * 0.3 && Math.abs( stretchS( 1, 0, 1 ) - ( TAIL_Z - NOSE_Z ) ) < 1e-12, `${ taus } tau samples x 201 u samples; hull length ${ HULL_LEN } = ${ TAIL_Z - NOSE_Z }` );
	check( 'tide: tail and nose constants match the hull geometry', TAIL_Z === EXIT_Z && NOSE_Z === HULL[ 0 ].z, `tailZ ${ TAIL_Z } = EXIT_Z ${ EXIT_Z }, noseZ ${ NOSE_Z } = first station ${ HULL[ 0 ].z }` );
	check( 'tide: the nose is pulled further ahead every frame', noseMono && lastNose > 100 * firstNose, `${ stretchFrames } stretching frames, nose ahead ${ fmt( firstNose, 4 ) } m to ${ fmt( lastNose, 5 ) } m` );
	check( 'tide: tidal acceleration per metre at r = 2.5, 1e8 Msun, is below 1e-3 g/m', tidalGPerM( 2.5 ) < 1e-3, `${ tidalGPerM( 2.5 ).toExponential( 3 ) } g/m ( horizon r+ ${ fmt( rH, 4 ) }: ${ tidalGPerM( rH ).toExponential( 3 ) } g/m, tau 7.5: ${ tideReadouts( 'stretching', 7.5, 0.5, rH ).tideGPerM.toExponential( 2 ) } g/m )` );
	check( "tide: 'lost' arrives at tau 7.5 .. 8.5, the frame stays at full exposure until the last 0.8 s", lostAt >= 7.5 && lostAt <= 8.5 && fadeOk && lastFade === 0 && TAU_LOST === 8, `lost at tau ${ fmt( lostAt, 4 ) } after ${ frames } frames, fade 1 until tau 7.2: ${ fadeOk }, fade at lost ${ lastFade }` );

}

// ---------------------------------------------------------------------------------- 4. thrust below the horizon

function checkBelowHorizon() {

	const f = new ShipFlight();
	f.setPose( { world: [ 0, 0, 20 ], observer: 'static' } ); // dropped from rest ( the default start is an orbit )
	// fall to just inside the horizon in small steps ( the pilot controls are off from here on )
	while ( K.radius( f.s.P, sp ) > 1.3 ) f.advanceProper( 0.02 );
	const rs = K.radius( f.s.P, sp );
	const saved = JSON.parse( JSON.stringify( f.s ) );
	f.advanceProper( 0.1 );
	const rCoast = K.radius( f.s.P, sp );
	// full afterburner along the outward radial direction, the pilot re-aiming each step
	f.s = JSON.parse( JSON.stringify( saved ) );
	let prev = rs, mono = true;
	for ( let i = 0; i < 10; i ++ ) {

		const w = K.fromKS( f.s.P );
		const l = Math.hypot( ...w );
		f.advanceProper( 0.01, { forward: w.map( ( x ) => x / l ), throttle: 1, afterburner: true }, { force: true } );
		const r = K.radius( f.s.P, sp );
		if ( ! ( r < prev ) ) mono = false;
		prev = r;

	}

	check( 'below the horizon, full afterburner outward: r still decreases', mono && prev < rs && rs < f.rHorizon, `r ${ fmt( rs, 5 ) } (r+ ${ fmt( f.rHorizon, 5 ) }) -> ${ fmt( prev, 5 ) } after 0.1 M with thrust (${ fmt( rCoast, 5 ) } coasting), monotone ${ mono }` );

}

// ---------------------------------------------------------------------------------- 5. escape

function flyOut( f, { throttle, afterburner, maxFrames = 6000 } ) {

	let frames = 0, rmin = f.radiusM;
	while ( frames < maxFrames && f.radiusM < 30 && f.state === 'flying' ) {

		const w = f.positionOut, l = Math.hypot( ...w );
		f.update( 1 / 60, { forward: w.map( ( x ) => x / l ), throttle, afterburner } );
		rmin = Math.min( rmin, f.radiusM );
		frames ++;

	}

	return { frames, rmin, r: f.radiusM, state: f.state };

}

function checkEscape() {

	const f = new ShipFlight();
	const rPh = f.rPhoton;
	const r1 = 1.1 * rPh;
	// equatorial: X^2 + Y^2 = r^2 + a^2
	const rho = Math.sqrt( r1 * r1 + A_SPIN * A_SPIN );
	f.setPose( { world: [ rho, 0, 0 ], beta: 0, observer: 'zamo' } );
	const start1 = f.radiusM;
	const a1 = flyOut( f, { throttle: 1, afterburner: true } );
	check( 'full afterburner from 1.1 r_photon escapes past r = 30', a1.r >= 30 && a1.state === 'flying', `r_photon ${ fmt( rPh, 5 ) }, start r ${ fmt( start1, 5 ) } (ZAMO rest), min r ${ fmt( a1.rmin, 5 ) }, reached r ${ fmt( a1.r, 5 ) } in ${ a1.frames } frames, state ${ a1.state }; thrust ${ f.thrust } c/M, afterburner x${ f.afterburner }` );

	const g = new ShipFlight();
	g.setPose( { world: [ Math.sqrt( 36 + A_SPIN * A_SPIN ), 0, 0 ], beta: 0, observer: 'static' } );
	const a2 = flyOut( g, { throttle: 1, afterburner: false } );
	check( 'normal throttle from r = 6 at rest escapes past r = 30', a2.r >= 30 && a2.state === 'flying', `min r ${ fmt( a2.rmin, 5 ) }, reached r ${ fmt( a2.r, 5 ) } in ${ a2.frames } frames, state ${ a2.state }` );

}

// ---------------------------------------------------------------------------------- 5b. thrust escapes, reverse thrust, forecast, speed cap

const rhoOf = ( r ) => Math.sqrt( r * r + A_SPIN * A_SPIN ); // equatorial: X^2 + Y^2 = r^2 + a^2

// fly with the nose along `dirSign` x ( the outward radial ) and the throttle `th`, until r >= 30, the state leaves 'flying' or maxFrames
function burn( f, { th, ab = false, nose = 1, maxFrames = 6000 } ) {

	let frames = 0, rmin = f.radiusM;
	while ( frames < maxFrames && f.radiusM < 30 && f.state === 'flying' ) {

		const w = f.positionOut, l = Math.hypot( ...w );
		f.update( 1 / 60, { forward: w.map( ( x ) => nose * x / l ), throttle: th, afterburner: ab } );
		rmin = Math.min( rmin, f.radiusM );
		frames ++;

	}

	return { frames, rmin, r: f.radiusM, state: f.state };

}

function checkThrustEscape() {

	const f = new ShipFlight();
	f.setPose( { world: [ rhoOf( 6 ), 0, 0 ], observer: 'static' } );
	const a = burn( f, { th: 1 } );
	check( 'thrust: from rest at r = 6 M the main engine burning outward escapes', a.r >= 30 && a.state === 'flying', `min r ${ fmt( a.rmin, 4 ) }, reached ${ fmt( a.r, 4 ) } in ${ a.frames } frames, ${ a.state }` );

	const g = new ShipFlight();
	g.setPose( { world: [ rhoOf( 3 ), 0, 0 ], observer: 'static' } );
	const fc = g.escapeForecast();
	const gm = new ShipFlight();
	gm.setPose( { world: [ rhoOf( 3 ), 0, 0 ], observer: 'static' } );
	const main = burn( gm, { th: 1 } );
	const ab = burn( g, { th: 1, ab: true } );
	check( "thrust: at r = 3 M the forecast is 'afterburner' and the afterburner burn escapes while the main engine does not", fc === 'afterburner' && ab.r >= 30 && main.r < 30, `forecast ${ fc }, afterburner reached ${ fmt( ab.r, 4 ) } ( ${ ab.state } ), main engine ${ main.state } at r ${ fmt( main.r, 4 ) } after ${ main.frames } frames` );

	const h = new ShipFlight();
	h.setPose( { world: [ rhoOf( 1.1 * h.rHorizon ), 0, 0 ], observer: 'static' } );
	const fn = h.escapeForecast();
	const h6 = new ShipFlight();
	h6.setPose( { world: [ rhoOf( 6 ), 0, 0 ], observer: 'static' } );
	const h20 = new ShipFlight();
	h20.setPose( { world: [ rhoOf( 20 ), 0, 0 ], observer: 'static' } );
	check( "forecast: 'none' at 1.1 r+, 'free' at r = 6 M and beyond 15 M", fn === 'none' && h6.escapeForecast() === 'free' && h20.escapeForecast() === 'free', `r = ${ fmt( h.radiusM, 4 ) } ( r+ ${ fmt( h.rHorizon, 4 ) } ): ${ fn }; r = 6: ${ h6.escapeForecast() }; r = 20: ${ h20.escapeForecast() }` );

	// the nose points at the hole from rest at r = 8 M: S ( reverse thrust, throttle -1 ) pushes away from it
	const r = new ShipFlight();
	r.setPose( { world: [ rhoOf( 8 ), 0, 0 ], observer: 'static' } );
	const rs = burn( r, { th: - 1, nose: - 1 } );
	check( 'reverse thrust: nose at the hole, from rest at r = 8 M, holding S escapes', rs.r >= 30 && rs.state === 'flying', `min r ${ fmt( rs.rmin, 4 ) }, reached ${ fmt( rs.r, 4 ) } in ${ rs.frames } frames, ${ rs.state }` );

	// a long afterburner burn: no overflow, the ZAMO factor stays under the cap
	const l = new ShipFlight();
	l.setPose( { world: [ 0, 0, 4 ], observer: 'static' } );
	let gmax = 0, finite = true;
	for ( let i = 0; i < 3600; i ++ ) {

		const w = l.positionOut, len = Math.hypot( ...w );
		l.update( 1 / 60, { forward: w.map( ( x ) => x / len ), up: [ 0, 1, 0 ], throttle: 1, afterburner: true } );
		const gam = zamoGamma( l.s.P, l.s.p, l.s.pt, K.shipParams );
		if ( ! Number.isFinite( gam ) || ! l.s.P.every( Number.isFinite ) || ! l.positionOut.every( Number.isFinite ) ) { finite = false; break; }
		gmax = Math.max( gmax, gam );

	}

	check( 'speed cap: a 60 s afterburner burn stays finite and holds 0.5 c', finite && gmax <= 1 / Math.sqrt( 1 - BETA_AFTERBURNER ** 2 ) + 1e-3 && gmax > 1.1, `finite ${ finite }, max gamma ${ fmt( gmax, 6 ) }, final r ${ fmt( l.radiusM, 5 ) }, speed ${ fmt( l.speedC, 6 ) } c` );

}

// ---------------------------------------------------------------------------------- 6. tetrad photon vs the static init (GPU)

const tp = new UniformBlock( 'FlightTestParams', { count: [ 'u32', 0 ], pad0: [ 'u32', 0 ], pad1: [ 'u32', 0 ], pad2: [ 'u32', 0 ] } );
const CAP = 1024;
const tin = new StorageBuffer( { label: 'tetrad in', count: CAP * 24, type: 'f32' } );
const tout = new StorageBuffer( { label: 'tetrad out', count: CAP * 8, type: 'f32' } );

function makeTetradKernel() {

	return new ComputeKernel( {
		label: 'test tetrad',
		modules: [ kerrModule ],
		bindings: {
			testParams: { uniform: tp },
			tin: { storage: tin, access: 'read' },
			tout: { storage: tout, access: 'read_write' },
		},
		code: /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let i = gid.x;
	if ( i >= testParams.count ) { return; }
	let o = i * 24u;
	let P = vec3f( tin[ o ], tin[ o + 1u ], tin[ o + 2u ] );
	let e0 = vec4f( tin[ o + 4u ], tin[ o + 5u ], tin[ o + 6u ], tin[ o + 7u ] );
	let e1 = vec4f( tin[ o + 8u ], tin[ o + 9u ], tin[ o + 10u ], tin[ o + 11u ] );
	let e2 = vec4f( tin[ o + 12u ], tin[ o + 13u ], tin[ o + 14u ], tin[ o + 15u ] );
	let e3 = vec4f( tin[ o + 16u ], tin[ o + 17u ], tin[ o + 18u ], tin[ o + 19u ] );
	let n = vec3f( tin[ o + 20u ], tin[ o + 21u ], tin[ o + 22u ] );
	let st = kerrInitPhotonTetrad( P, e0, e1, e2, e3, n );
	let q = i * 8u;
	tout[ q ] = st.p.x; tout[ q + 1u ] = st.p.y; tout[ q + 2u ] = st.p.z;
	tout[ q + 3u ] = kerrTetradEnergy( P, e0, e1, e2, e3, n );
}`,
	} );

}

async function checkTetradRoundTrip() {

	const kernel = makeTetradKernel();
	const rnd = mulberry32( 7 );
	const P = [ 30 * Math.sin( 1.05 ) * Math.cos( 0.4 ), 30 * Math.sin( 1.05 ) * Math.sin( 0.4 ), 30 * Math.cos( 1.05 ) ];
	const tet = exploreTetrad( P, op );
	const N = 1000;
	const data = new Float32Array( CAP * 24 );
	const ref = [];
	let worstOffset = 0;
	for ( let i = 0; i < N; i ++ ) {

		let n;
		do { n = [ rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1 ]; } while ( Math.hypot( ...n ) > 1 || Math.hypot( ...n ) < 0.1 );
		const l = Math.hypot( ...n );
		n = n.map( ( x ) => x / l );
		const s = K.initPhoton( P, n, op ); // the static-observer init: covariant p = s n, pt = +1
		const p4 = [ 1, ...s.p ];
		const E = p4[ 0 ] * tet.e0[ 0 ] + p4[ 1 ] * tet.e0[ 1 ] + p4[ 2 ] * tet.e0[ 2 ] + p4[ 3 ] * tet.e0[ 3 ];
		const nl = [ tet.e1, tet.e2, tet.e3 ].map( ( e ) => ( p4[ 0 ] * e[ 0 ] + p4[ 1 ] * e[ 1 ] + p4[ 2 ] * e[ 2 ] + p4[ 3 ] * e[ 3 ] ) / E );
		const nn = Math.hypot( ...nl );
		const nloc = nl.map( ( x ) => x / nn );
		worstOffset = Math.max( worstOffset, Math.acos( Math.min( 1, nloc[ 0 ] * n[ 0 ] + nloc[ 1 ] * n[ 1 ] + nloc[ 2 ] * n[ 2 ] ) ) );
		data.set( [ ...P, 0, ...tet.e0, ...tet.e1, ...tet.e2, ...tet.e3, ...nloc, 0 ], i * 24 );
		ref.push( { p: s.p, E } );

	}

	tin.write( data );
	tp.set( 'count', N );
	kernel.dispatch( kernel.groups( N ) );
	const out = new Float32Array( await readBuffer( tout, N * 32 ) );
	let worstAng = 0, worstE = 0;
	for ( let i = 0; i < N; i ++ ) {

		const g = [ out[ i * 8 ], out[ i * 8 + 1 ], out[ i * 8 + 2 ] ], c = ref[ i ].p;
		const cs = ( g[ 0 ] * c[ 0 ] + g[ 1 ] * c[ 1 ] + g[ 2 ] * c[ 2 ] ) / ( Math.hypot( ...g ) * Math.hypot( ...c ) );
		worstAng = Math.max( worstAng, Math.acos( Math.min( 1, cs ) ) );
		worstE = Math.max( worstE, Math.abs( out[ i * 8 + 3 ] - ref[ i ].E ) / ref[ i ].E );

	}

	check( 'tetrad photon round trip equals the static init at r = 30', worstAng < 1e-5 && worstE < 1e-5, `1000 rays: max angular difference ${ worstAng.toExponential( 2 ) } rad, max energy factor error ${ worstE.toExponential( 2 ) }; the local direction differs from the covariant direction by up to ${ fmt( worstOffset, 3 ) } rad at this r (the old init ignored it)` );

}

// ---------------------------------------------------------------------------------- 7. GPU: ship mode inside the ergosphere

const WHITE_FRONT = { module: new ShaderModule( { name: 'sky front', code: 'fn starsSample( dir: vec3f, lod: f32 ) -> vec3f { return vec3f( select( 0.2, 1.0, dir.x > 0.0 ) ); }' } ) };

async function checkErgosphereTrace() {

	const W = 640, H = 360;
	const color = new Texture( { label: 'ft color', width: W, height: H, format: 'rgba16float', usage: [ 'sample', 'storage', 'copySrc' ] } );
	const velocity = new Texture( { label: 'ft velocity', width: W, height: H, format: 'rgba16float', usage: [ 'sample', 'storage' ] } );
	const depth = new Texture( { label: 'ft depth', width: W, height: H, format: 'depth32float', usage: [ 'sample', 'render', 'copySrc' ] } );
	const trace = new Trace( { starfield: WHITE_FRONT, blackbody: new Blackbody(), color, velocity, depth } );
	const f = new ShipFlight();
	const rho = Math.sqrt( 1.8 * 1.8 + A_SPIN * A_SPIN );
	f.setPose( { world: [ rho, 0, 0 ], beta: 0.3, dir: [ 0, 0, - 1 ], observer: 'zamo' } );
	f.update( 0, { forward: [ - 1, 0, 0 ], up: [ 0, 1, 0 ], throttle: 0 } ); // nose toward the hole
	const cam = new PerspectiveCamera( 70, W / H, 0.0003, 5000 );
	cam.position.set( ...f.positionOut );
	cam.lookAt( 0, 0, 0 );
	cam.updateProjectionMatrix();
	cam.updateMatrixWorld();
	setFrameCamera( cam, W, H );
	trace.setCameraTetrad( f.tetradAt( f.positionOut ) );
	GPU.device.pushErrorScope( 'validation' );
	GPU.beginFrame();
	trace.render( W, H );
	GPU.submit();
	const { data } = await readTexture( color );
	const err = await GPU.device.popErrorScope();
	const u = new Uint16Array( data );
	let bad = 0, dark = 0, lit = 0;
	for ( let i = 0; i < u.length; i += 4 ) {

		const v = [ fromHalfFloat( u[ i ] ), fromHalfFloat( u[ i + 1 ] ), fromHalfFloat( u[ i + 2 ] ) ];
		if ( v.some( ( x ) => ! Number.isFinite( x ) ) ) bad ++;
		else if ( v[ 0 ] + v[ 1 ] + v[ 2 ] < 1e-6 ) dark ++;
		else lit ++;

	}

	check( 'GPU: ship-mode trace at r = 1.8 (ergosphere) has no NaN and no validation errors', bad === 0 && ! err && lit > 0, `r ${ fmt( f.radiusM, 4 ) }, speed ${ fmt( f.speedC, 3 ) } c (ZAMO), ${ bad } non-finite pixels, ${ dark } dark, ${ lit } lit of ${ W * H }, validation error: ${ err ? err.message : 'none' }` );

}

// ---------------------------------------------------------------------------------- main

// W must read as forward: the main engine holds BETA_CRUISE ( a long W burn from rest never passes it ), and below 0.3 c the view is the
// ZAMO's, so the scene ahead grows on approach instead of shrinking into an aberration cone; at 0.9 c the full boost is back
function checkForwardView() {

	const f = new ShipFlight( {} );
	let gMax = 0;
	for ( let i = 0; i < 240; i ++ ) {

		f.update( 1 / 60, { forward: [ 1, 0, 0 ], up: [ 0, 1, 0 ], throttle: 1, afterburner: false } );
		gMax = Math.max( gMax, zamoGamma( f.s.P, f.s.p, f.s.pt, K.shipParams ) );

	}
	const bMax = Math.sqrt( 1 - 1 / ( gMax * gMax ) );
	check( 'cruise: a 4 s main engine burn sideways at r = 40 holds the cruise speed', bMax <= BETA_CRUISE + 0.01 && bMax > BETA_CRUISE - 0.05, `max speed ${ bMax.toFixed( 3 ) } c ( cruise ${ BETA_CRUISE } )` );
	const P = K.toKS( [ 0, 0, 30 ] ), seeds = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
	const z = buildTetrad( P, zamoU( P, K.cpuParams ), seeds, K.cpuParams );
	const boosted = ( b ) => { const g = 1 / Math.sqrt( 1 - b * b ); return z.e0.map( ( x, i ) => g * ( x - b * z.e3[ i ] ) ); }; // moving along - e3 ( forward )
	const d = ( a, c ) => Math.max( ...a.e0.map( ( x, i ) => Math.abs( x - c.e0[ i ] ) ) );
	const slow = viewTetrad( P, boosted( 0.2 ), seeds, K.cpuParams ), fast = viewTetrad( P, boosted( 0.9 ), seeds, K.cpuParams );
	check( 'view: at 0.2 c and at 0.9 c the picture is the local ZAMO\'s ( a burn never reads as backing away )', d( slow, z ) < 1e-9 && d( fast, z ) < 1e-9, `0.2 c: ${ d( slow, z ).toExponential( 1 ) }; 0.9 c: ${ d( fast, z ).toExponential( 1 ) }` );

}


// ---------------------------------------------------------------------------------- gravity: the geodesic keeps pulling the ship in

// proper acceleration a ZAMO-rest ship needs to hold its radius ( equatorial ): |grad ln alpha| = sqrt( Delta ) / r d( ln alpha ) / dr, alpha^2 = Delta r^2 / A
const hoverAccel = ( r, a = A_SPIN ) => {

	const lna = ( x ) => { const D = x * x - 2 * x + a * a; return 0.5 * Math.log( D * x * x / ( ( x * x + a * a ) ** 2 - a * a * D ) ); };
	const e = 1e-6, D = r * r - 2 * r + a * a;
	return Math.sqrt( D ) / r * ( lna( r + e ) - lna( r - e ) ) / ( 2 * e );

};

// the radius where the afterburner's thrust ( THRUST x AFTERBURNER, c per M ) equals the hover acceleration: bisection from the horizon out
function hoverRadius( a = A_SPIN ) {

	const need = THRUST * AFTERBURNER, rH = K.horizon( a );
	let lo = rH + 1e-6, hi = 3;
	for ( let i = 0; i < 80; i ++ ) { const m = ( lo + hi ) / 2; if ( hoverAccel( m, a ) > need ) lo = m; else hi = m; }
	return lo;

}

// full outward burn ( the pilot re-aims along the outward radial each frame ) from a ZAMO at rest at radius r; ends at r = 30, a crossing, or 60 s
function climb( r, { ab = true, tilt = 0 } = {} ) {

	const f = new ShipFlight();
	f.setPose( { world: [ rhoOf( r ), 0, 0 ], observer: 'zamo' } );
	let rmin = f.radiusM, n = 0;
	while ( n ++ < 3600 && f.state === 'flying' && f.radiusM < 30 ) {

		const w = f.positionOut, l = Math.hypot( ...w );
		const out = w.map( ( x ) => x / l );
		const fwd = tilt ? [ out[ 0 ] * Math.cos( tilt ) + Math.sin( tilt ) * out[ 2 ], out[ 1 ], out[ 2 ] * Math.cos( tilt ) - Math.sin( tilt ) * out[ 0 ] ] : out;
		f.update( 1 / 60, { forward: fwd, up: [ 0, 1, 0 ], throttle: 1, afterburner: ab } );
		rmin = Math.min( rmin, f.radiusM );

	}

	return { r: f.radiusM, rmin, state: f.state };

}

function checkGravity() {

	// 1. released at rest at r = 20 M the ship falls in
	{

		const f = new ShipFlight();
		f.setPose( { world: [ 0, 0, 20 ], observer: 'static' } );
		let n = 0, mono = true, prev = f.radiusM;
		while ( f.state === 'flying' && n ++ < 60 * 600 ) { f.update( 1 / 60, { forward: [ 0, 0, - 1 ], throttle: 0 } ); if ( f.radiusM > prev + 1e-9 ) mono = false; prev = f.radiusM; }
		check( 'gravity 1: released at rest at r = 20 M the ship falls in', f.state !== 'flying' && mono && f.radiusM < 1.1 * f.rHorizon, `${ f.state } after ${ ( n / 60 ).toFixed( 1 ) } s wall, r ${ fmt( f.radiusM, 4 ) }, r never rose: ${ mono }` );

	}

	// 2. a tangential burn to the circular speed outside the ISCO gives an orbit that holds for several revolutions
	for ( const r0 of [ 8, 6 ] ) {

		const f = new ShipFlight();
		f.setPose( { world: [ 0, 0, rhoOf( r0 ) ], observer: 'static' } );
		const vc = zamoOrbitalSpeed( r0, A_SPIN );
		let n = 0;
		f._outputs();
		while ( f.speedC < vc && n ++ < 20000 ) { f.advanceProper( 0.001, { forward: [ 1, 0, 0 ], throttle: 1, afterburner: true } ); f._outputs(); }
		const T = 2 * Math.PI * ( r0 ** 1.5 + A_SPIN ), tau0 = f.s.tau;
		let rmin = 1e9, rmax = 0;
		while ( f.s.tau - tau0 < 6 * T && f.state === 'flying' ) { f.advanceProper( 0.5 ); const r = K.radius( f.s.P, sp ); rmin = Math.min( rmin, r ); rmax = Math.max( rmax, r ); }
		const revs = ( f.s.tau - tau0 ) / T;
		check( `gravity 2: a tangential burn to circular speed at r = ${ r0 } M ( ISCO ${ fmt( f.rIsco, 4 ) } ) holds an orbit for 6 revolutions`, f.state === 'flying' && revs >= 5.99 && rmin > 0.95 * r0 && rmax < 1.05 * r0, `burn to ${ fmt( f.speedC, 4 ) } c ( circular ${ fmt( vc, 4 ) } ), ${ fmt( revs, 4 ) } revolutions, r in [${ fmt( rmin, 4 ) }, ${ fmt( rmax, 4 ) }]` );

	}

	// 3. inside the ISCO a coasting ship plunges, whatever the aim of the nose
	{

		const parts = [];
		let all = true;
		for ( const r0 of [ 2.2, 2.0, 1.8 ] ) {

			const f = new ShipFlight();
			f.setPose( { world: [ 0, 0, rhoOf( r0 ) ], beta: zamoOrbitalSpeed( r0, A_SPIN ), dir: [ 1, 0, 0 ], observer: 'zamo' } );
			let n = 0;
			while ( f.state === 'flying' && n ++ < 60 * 300 ) f.update( 1 / 60, { forward: [ 0, 0, - 1 ], throttle: 0 } );
			parts.push( `r ${ r0 }: ${ f.state } after ${ ( n / 60 ).toFixed( 1 ) } s` );
			if ( f.state === 'flying' ) all = false;

		}

		check( 'gravity 3: inside the ISCO ( 2.32 M ) a coasting ship on the circular-speed track plunges', all, parts.join( ', ' ) );

	}

	// 4. from inside the horizon no thrust, afterburner included, increases r
	{

		let worst = - Infinity, cases = 0, rmax = 0;
		const fall = new ShipFlight();
		fall.setPose( { world: [ 0, 0, 20 ], observer: 'static' } ); // a ship that really fell in: no static observer exists below the ergosphere
		const snaps = [];
		for ( const r0 of [ 1.40, 1.30, 1.15 ] ) {

			while ( K.radius( fall.s.P, sp ) > r0 ) fall.advanceProper( 0.005, null, { force: true } );
			snaps.push( JSON.parse( JSON.stringify( fall.s ) ) );

		}

		for ( const snap of snaps ) {

			for ( const [ dx, dy, dz ] of [ [ 1, 0, 0 ], [ - 1, 0, 0 ], [ 0, 0, 1 ], [ 0, 1, 0 ], [ 1, 1, 1 ] ] ) {

				for ( const th of [ 1, - 1 ] ) {

					const f = new ShipFlight();
					f.s = JSON.parse( JSON.stringify( snap ) );
					const l = Math.hypot( dx, dy, dz );
					let prev = K.radius( f.s.P, sp );
					rmax = Math.max( rmax, prev );
					for ( let i = 0; i < 20; i ++ ) {

						f.advanceProper( 0.01, { forward: [ dx / l, dy / l, dz / l ], throttle: th, afterburner: true }, { force: true } );
						const r = K.radius( f.s.P, sp );
						worst = Math.max( worst, r - prev );
						prev = r;

					}

					cases ++;

				}

			}

		}

		check( 'gravity 4: from inside the horizon no thrust, afterburner included, in any of 30 aims ever increases r', worst < 0 && rmax < K.horizon( A_SPIN ), `${ cases } burns from r <= ${ fmt( rmax, 4 ) } ( r+ ${ fmt( K.horizon( A_SPIN ), 4 ) } ), largest single-step change in r ${ worst.toExponential( 2 ) }` );

	}

	// 5. the hover radius: where the afterburner can no longer hold position
	{

		const rc = hoverRadius(), need = THRUST * AFTERBURNER;
		const bracket = hoverAccel( rc * 1.001 ) < need && hoverAccel( rc * 0.999 ) > need;
		const inside = [ 0.95, 0.9 ].map( ( k ) => climb( rc * k ) ), outside = [ 1.05, 1.3 ].map( ( k ) => climb( rc * k ) );
		const trapped = inside.every( ( c ) => c.state !== 'flying' || c.r < rc * 1.0 ), freed = outside.every( ( c ) => c.state === 'flying' && c.r >= 30 );
		const tilted = climb( rc * 0.95, { tilt: 0.7 } ), tiltOut = climb( rc * 1.3, { tilt: 0.7 } );
		const main = climb( rc * 1.3, { ab: false } );
		check( `gravity 5: the afterburner holds position only outside r = ${ fmt( rc, 5 ) } M ( a = ${ A_SPIN }, horizon ${ fmt( K.horizon( A_SPIN ), 5 ) } M, hover acceleration ${ fmt( need, 3 ) } c per M )`, bracket && trapped && freed, `inside: ${ inside.map( ( c ) => `${ c.state } r ${ fmt( c.r, 4 ) }` ).join( ', ' ) }; outside: ${ outside.map( ( c ) => `${ c.state } r ${ fmt( c.r, 4 ) }` ).join( ', ' ) }` );
		check( 'gravity 5b: angled 40 degrees off the radial the ship still falls in inside that radius; outside it the afterburner swings out, the main engine alone cannot', tilted.state !== 'flying' && tiltOut.state === 'flying' && tiltOut.r >= 30 && main.state !== 'flying', `inside, tilted: ${ tilted.state } r ${ fmt( tilted.r, 4 ) }; at 1.3 x, tilted afterburner: ${ tiltOut.state } r ${ fmt( tiltOut.r, 4 ) }; at 1.3 x, main engine only: ${ main.state } r ${ fmt( main.r, 4 ) }` );
		window.__hoverRadius = rc;

	}

}

// ---------------------------------------------------------------------------------- attitude: a rigid craft on RCS jets

const D2R = Math.PI / 180;

// a craft and a keyboard / mouse to drive ShipControl without the app
function rig() {

	const keys = new Set(), look = { x: 0, y: 0 };
	const input = { down: ( c ) => keys.has( c ), consumeLook: () => { const o = { x: look.x, y: look.y }; look.x = look.y = 0; return o; } };
	const ship = { quaternion: new Quaternion(), position: new Vector3(), velocity: new Vector3(), throttle: 0, update() {} };
	return { keys, look, ship, ctl: new ShipControl( ship, input ) };

}

function flightOf( ctl, dt, secs, each ) {

	for ( let i = 0, n = Math.round( secs / dt ); i < n; i ++ ) { ctl.update( dt, true ); if ( each ) each( i * dt + dt ); }

}

function checkAttitude() {

	const dt = 1 / 60;
	const deg = ( v ) => v / D2R;
	// inertia, torque, acceleration from the box: about 4 deg/s^2 in pitch and yaw, 6 in roll
	check( 'attitude: the 10 t, 14 x 6 x 2.5 m box on 850 N jets turns at about 4 deg/s^2 pitch and yaw, 6 deg/s^2 roll', Math.abs( deg( ALPHA.x ) - 4 ) < 0.5 && Math.abs( deg( ALPHA.y ) - 4 ) < 0.6 && Math.abs( deg( ALPHA.z ) - 6 ) < 0.6 && Math.abs( INERTIA.y - 10000 * ( 14 ** 2 + 6 ** 2 ) / 12 ) < 1, `pitch ${ deg( ALPHA.x ).toFixed( 2 ) }, yaw ${ deg( ALPHA.y ).toFixed( 2 ) }, roll ${ deg( ALPHA.z ).toFixed( 2 ) } deg/s^2; I = ${ Math.round( INERTIA.x ) }, ${ Math.round( INERTIA.y ) }, ${ Math.round( INERTIA.z ) } kg m^2` );

	// step input per axis: acceleration never above the jets', rate never above the limit, full rate only after the ramp
	for ( const [ ax, key, name, lim, minT ] of [ [ 'x', 'ArrowDown', 'pitch', 15, 3.5 ], [ 'y', 'ArrowLeft', 'yaw', 15, 3.5 ], [ 'z', 'KeyA', 'roll', 20, 3.3 ] ] ) {

		const { keys, ctl } = rig();
		keys.add( key );
		let aMax = 0, wMax = 0, tFull = NaN, prev = 0;
		flightOf( ctl, dt, 12, ( t ) => {

			const w = Math.abs( ctl.omega[ ax ] );
			aMax = Math.max( aMax, Math.abs( ( w - prev ) / dt ) );
			wMax = Math.max( wMax, w );
			prev = w;
			if ( Number.isNaN( tFull ) && w >= lim * D2R - 1e-9 ) tFull = t;

		} );
		check( `attitude: ${ name } step input: acceleration <= ${ deg( ALPHA[ ax ] ).toFixed( 2 ) } deg/s^2, rate <= ${ lim } deg/s, full rate after >= ${ minT } s`, aMax <= ALPHA[ ax ] * 1.0001 && wMax <= lim * D2R + 1e-9 && tFull >= minT, `peak accel ${ deg( aMax ).toFixed( 3 ) } deg/s^2, peak rate ${ deg( wMax ).toFixed( 3 ) } deg/s, full rate at ${ tFull.toFixed( 2 ) } s` );

	}

	// Shift changes nothing in attitude; release: the damper counter-fires at the same acceleration, the rate decays to zero, no instant stop
	{

		const { keys, ctl } = rig();
		keys.add( 'ArrowRight' ); keys.add( 'ShiftLeft' );
		flightOf( ctl, dt, 10, null );
		const wFull = Math.abs( ctl.omega.y );
		keys.delete( 'ArrowRight' );
		let aMax = 0, prev = wFull, tZero = NaN, early = 0, mono = true;
		flightOf( ctl, dt, 8, ( t ) => {

			const w = Math.abs( ctl.omega.y );
			aMax = Math.max( aMax, Math.abs( ( w - prev ) / dt ) );
			if ( w > prev + 1e-12 ) mono = false;
			prev = w;
			if ( Math.abs( t - 0.5 ) < dt / 2 ) early = w;
			if ( Number.isNaN( tZero ) && w < 1e-9 ) tZero = t;

		} );
		check( 'attitude: Shift does not raise the rate; on release the rate damper counter-fires at the same acceleration and the rate decays to zero ( no instant stop )', Math.abs( deg( wFull ) - 15 ) < 1e-6 && aMax <= ALPHA.y * 1.0001 && mono && early > 0.5 * wFull && tZero > 3 && tZero < 5, `held ${ deg( wFull ).toFixed( 3 ) } deg/s with Shift, 0.5 s after release ${ deg( early ).toFixed( 2 ) } deg/s, zero after ${ tZero.toFixed( 2 ) } s, peak decel ${ deg( aMax ).toFixed( 3 ) } deg/s^2` );

	}

	// the mouse moves a virtual stick that springs back with a 0.35 s time constant; deflection x limit is the commanded rate
	{

		const { look, ctl } = rig();
		look.x = 5000; // a huge flick: the stick clamps at full deflection
		ctl.update( dt, true );
		const s0 = Math.abs( ctl.stick.y );
		let s1 = 0, wMax = Math.abs( ctl.omega.y );
		flightOf( ctl, dt, 0.35, ( ) => { wMax = Math.max( wMax, Math.abs( ctl.omega.y ) ); } );
		s1 = Math.abs( ctl.stick.y );
		const tau = - 0.35 / Math.log( s1 / s0 );
		flightOf( ctl, dt, 8, ( ) => { wMax = Math.max( wMax, Math.abs( ctl.omega.y ) ); } );
		check( 'attitude: a mouse flick clamps the stick at 1, it springs back with about a 0.35 s time constant, the rate stays under 15 deg/s and returns to zero', s0 > 0.95 && s0 <= 1 && Math.abs( tau - 0.35 ) < 0.02 && wMax <= 15 * D2R + 1e-9 && Math.abs( ctl.omega.y ) < 1e-9, `stick ${ s0.toFixed( 3 ) } -> ${ s1.toFixed( 3 ) } in 0.35 s ( tau ${ tau.toFixed( 3 ) } s ), peak rate ${ deg( wMax ).toFixed( 3 ) } deg/s, final ${ ctl.omega.y.toExponential( 1 ) }` );

	}

	// the jets follow the real firing: full while the rate changes, zero while it coasts
	{

		const { keys, ctl } = rig();
		keys.add( 'ArrowDown' );
		let first = 0, cruise = 0, brake = 0;
		flightOf( ctl, dt, 1, ( ) => { first = ctl.rcs.x; } );
		flightOf( ctl, dt, 6, ( ) => { cruise = ctl.rcs.x; } );
		keys.delete( 'ArrowDown' );
		flightOf( ctl, dt, 1, ( ) => { brake = ctl.rcs.x; } );
		check( 'attitude: the RCS signal is the actual jet firing: +1 while accelerating, 0 at the limit rate, -1 while the damper brakes', first > 0.99 && Math.abs( cruise ) < 1e-9 && brake < - 0.99, `accelerating ${ first.toFixed( 3 ) }, at limit ${ cruise.toFixed( 3 ) }, braking ${ brake.toFixed( 3 ) }` );

	}

	// the main engine spools: 2 s up, 1 s down
	{

		const { keys, ctl } = rig();
		keys.add( 'KeyW' );
		let half = 0;
		flightOf( ctl, dt, 1, ( ) => { half = ctl.engine; } );
		flightOf( ctl, dt, 1.02, null );
		const full = ctl.engine;
		keys.delete( 'KeyW' );
		let mid = 0;
		flightOf( ctl, dt, 0.5, ( ) => { mid = ctl.engine; } );
		flightOf( ctl, dt, 0.52, null );
		check( 'engine: thrust spools up in about 2 s and down in about 1 s ( no step )', Math.abs( half - 0.5 ) < 0.02 && full === 1 && Math.abs( mid - 0.5 ) < 0.02 && ctl.engine === 0, `1 s up ${ half.toFixed( 3 ) }, 2 s up ${ full }, 0.5 s down ${ mid.toFixed( 3 ) }, 1 s down ${ ctl.engine }` );

	}

	// an attitude hold still converges under the new limits: a 90 degree turn, no overshoot past 2 degrees, then steady
	{

		const { ctl, ship } = rig();
		const hold = new Hold();
		hold.set( 'stability' );
		hold.assist( false, { x: 0, y: 0 }, ship.quaternion ); // captures the nose
		hold.target.set( 1, 0, 0 ); // 90 degrees to the right of the nose ( - z )
		ctl.assist = ( _dt, steering, tgt ) => hold.assist( steering, tgt, ship.quaternion );
		let t = 0, tSettle = NaN, wMax = 0, over = 0;
		const f = new Vector3();
		while ( t < 40 ) {

			ctl.update( dt, true );
			t += dt;
			wMax = Math.max( wMax, Math.hypot( ctl.omega.x, ctl.omega.y ) );
			if ( Number.isNaN( tSettle ) && hold.error < 0.5 * D2R && Math.hypot( ctl.omega.x, ctl.omega.y ) < 0.2 * D2R ) tSettle = t;
			if ( ! Number.isNaN( tSettle ) ) over = Math.max( over, hold.error );

		}

		f.set( 0, 0, - 1 ).applyQuaternion( ship.quaternion );
		check( 'hold: a 90 degree turn converges under the 15 deg/s and 4 deg/s^2 limits, settles within 14 s, holds within 1 degree', tSettle > 6 && tSettle < 14 && wMax <= Math.SQRT2 * 15 * D2R + 1e-9 && hold.error < 1 * D2R && over < 1 * D2R, `settled after ${ tSettle.toFixed( 1 ) } s, peak rate ${ deg( wMax ).toFixed( 1 ) } deg/s, final error ${ deg( hold.error ).toFixed( 3 ) } deg, nose ${ f.toArray().map( ( v ) => v.toFixed( 3 ) ).join( ', ' ) }` );

	}

}

// ---------------------------------------------------------------------------------- clocks: SHIP is local time of day, EARTH runs at dtdtau

function checkClocks() {

	const t0 = new Date( 2026, 5, 15, 13, 5, 7, 250 );
	const ec = new EarthClock( t0 );
	const shipAtLoad = ec.ship( t0 );
	check( 'clocks: the SHIP clock reads the real local time of day and EARTH starts equal to it', formatTod( shipAtLoad ) === '13:05:07' && formatTod( ec.earth( t0 ) ) === '13:05:07' && Math.abs( ec.earth( t0 ) - shipAtLoad ) < 1e-9, `ship ${ formatTod( shipAtLoad ) }, earth ${ formatTod( ec.earth( t0 ) ) }` );

	// a driven dtdtau of 12.4 for 10 wall seconds: Earth gains 12.4 s per ship second
	const dt = 1 / 60, wall = new Date( t0.getTime() );
	for ( let i = 0; i < 600; i ++ ) { ec.advance( dt, 12.4 ); wall.setTime( t0.getTime() + Math.round( ( i + 1 ) * dt * 1000 ) ); }
	const shipDelta = ec.ship( wall ) - shipAtLoad, earthDelta = ec.earth( wall ) - shipAtLoad;
	check( 'clocks: with dtdtau = 12.4 for 10 s the EARTH clock advances 12.4 times faster than the SHIP clock and the label reads x12.4', Math.abs( earthDelta / shipDelta - 12.4 ) < 0.01 && formatRatio( ec.ratio ) === 'x12.4', `ship +${ shipDelta.toFixed( 3 ) } s, earth +${ earthDelta.toFixed( 3 ) } s, ratio ${ ( earthDelta / shipDelta ).toFixed( 3 ) }, label ${ formatRatio( ec.ratio ) }, Earth ${ formatTod( ec.earth( wall ) ) }` );
	check( 'clocks: a day passed on the Earth clock shows the day count', formatTod( 90061 ) === '1d 01:01:01' && formatRatio( 1 ) === 'x1.00' && formatRatio( 120 ) === 'x120' && formatRatio( NaN ) === 'x1.00', `${ formatTod( 90061 ) }, ${ formatRatio( 1 ) }, ${ formatRatio( 120 ) }` );

	// driven by the real flight model: a circular orbit at r = 3 M has dtdtau well above 1; EARTH leads by the mean of it, and survives a respawn
	{

		const f = new ShipFlight(), c = new EarthClock( t0 ), w = new Date( t0.getTime() );
		f.setPose( { world: [ rhoOf( 3 ), 0, 0 ], beta: zamoOrbitalSpeed( 3, A_SPIN ), dir: [ 0, 0, - 1 ], observer: 'zamo' } ); // the circular orbit at r = 3 M, coasting
		let sum = 0, n = 0;
		for ( let i = 0; i < 120 && f.state === 'flying'; i ++ ) {

			f.update( dt, { forward: [ 1, 0, 0 ], up: [ 0, 1, 0 ], throttle: 0 } );
			c.advance( dt, f.dtdtau );
			w.setTime( t0.getTime() + Math.round( ( i + 1 ) * dt * 1000 ) );
			sum += f.dtdtau; n ++;

		}

		const lead = c.earth( w ) - c.ship( t0 ), shipSec = c.ship( w ) - c.ship( t0 );
		const before = c.earth( w );
		f.respawn();
		c.advance( dt, f.dtdtau );
		check( 'clocks: driven by the flight model, EARTH gains the mean dtdtau over the SHIP clock, and a respawn does not reset it', n > 100 && sum / n > 1.2 && Math.abs( lead / shipSec - sum / n ) < 0.02 && c.earth( w ) > before && c.earth( w ) - c.ship( w ) > 0.5, `${ n } frames, mean dtdtau ${ ( sum / n ).toFixed( 3 ) }, earth +${ lead.toFixed( 3 ) } s over ship +${ shipSec.toFixed( 3 ) } s, Earth after respawn ${ formatTod( c.earth( w ) ) }` );

	}

}

try {

	await GPU.init( { canvas: document.createElement( 'canvas' ) } );
	checkCharts();
	checkOrbit();
	checkDrop();
	checkTide();
	checkBelowHorizon();
	checkEscape();
	checkThrustEscape();
	checkGravity();
	checkAttitude();
	checkClocks();
	checkForwardView();
	await checkTetradRoundTrip();
	await checkErgosphereTrace();
	window.__result = { checks };

} catch ( e ) {

	console.error( e && e.stack || String( e ) );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
