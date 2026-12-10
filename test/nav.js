// Orbital navigation tests, run in headless Chrome by test/run.mjs (node test/run.mjs nav). CPU only: the prediction, the on-rails
// stepper, the sphere of influence, the maneuver node, the toggle-off identity against the recorded flight, the worker's main-thread cost.
import * as K from '../src/physics/kerrCPU.js';
import { ShipFlight, BETA_CRUISE, GAMMA_MAX, THRUST } from '../src/flight/ShipFlight.js';
import { pointToOut } from '../src/flight/charts.js';
import { predict, STRIDE } from '../src/nav/predict.js';
import { Predictor } from '../src/nav/Predictor.js';
import { soiRadius, frameRadius, bodyMass, orbitOmega, SOI_FLOOR_RADII, MASS_LO, MASS_HI } from '../src/nav/bodies.js';
import { PlanetField } from '../src/nav/field.js';
import { shipMotion, makeMotion } from '../src/nav/frame.js';
import { stepWarp, WARPS } from '../src/nav/warp.js';
import { Hold } from '../src/nav/hold.js';
import { Nav } from '../src/nav/Nav.js';
import { Quaternion } from '../src/engine/math/index.js';
import { runScenario } from './fixtures/flightScenario.js';
import { MILLER_REPO, MILLER_ORBIT } from '../src/data/special.js';
import { planSystem, bodyParams } from '../src/data/seed.js';
import { circularClockRate } from '../src/physics/orbits.js';
import { buildNavModel } from '../src/nav/bodies.js';

const checks = []; window.__checks = checks;
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const fmt = ( v, d = 5 ) => Number( v ).toPrecision( d );

const A = K.cpuParams.spin, op = K.cpuParams;
const EMPTY = { spin: A, bodies: [] };
const rOf = ( pts, o ) => K.radius( K.toKS( [ pts[ o ], pts[ o + 1 ], pts[ o + 2 ] ] ), op ); // Boyer-Lindquist radius of a slot 0 path point

// a prograde circular equatorial orbit at r, as a prediction request
const circular = ( r, extra = {} ) => ( { id: 1, state: K.circularOrbitState( r, A, 0, 'in' ), timeOffset: 0, model: EMPTY, spin: A, node: null, ...extra } );
const simAt = ( r ) => { const f = new ShipFlight(); const s = f.s, q = K.circularOrbitState( r, A, 0, 'in' ); s.P = q.P.slice(); s.p = q.p.slice(); s.pt = q.pt; s.t = 0; s.tau = 0; return f; };

// ---------------------------------------------------------------------------------- 1. navigation off: the flight is bit for bit the recorded one ( first: it is the default global state that is pinned )
{

	const golden = await ( await fetch( './fixtures/nav_golden.json' ) ).json();
	const now = JSON.parse( JSON.stringify( runScenario( ShipFlight ) ) ); // the field is null, the warp 1: what the app runs with the toggle off
	// the golden was written by node: Chrome's math library differs from node's in the last digits of a trig call, so here the match is
	// to 1e-7 ( relative, the plunge amplifies it ) with the state names equal; the bit-for-bit comparison against the same file is node test/nav_golden.mjs
	let worst = 0, names = true;
	for ( let i = 0; i < golden.length; i ++ ) for ( let j = 0; j < golden[ i ].length; j ++ ) {

		const g = golden[ i ][ j ], v = now[ i ] && now[ i ][ j ];
		if ( typeof g === 'string' ) names = names && g === v;
		else worst = Math.max( worst, Math.abs( g - v ) / Math.max( 1, Math.abs( g ) ) );

	}

	// and a second run in this engine is the same flight bit for bit
	const again = JSON.parse( JSON.stringify( runScenario( ShipFlight ) ) );
	const same = JSON.stringify( again ) === JSON.stringify( now );
	check( 'toggle off matches nav_golden.json ( 1e-7 here, bit for bit in node )', now.length === golden.length && names && worst < 1e-7 && same, `${ now.length } samples, worst relative difference ${ worst.toExponential( 2 ) }, state names equal ${ names }, repeat run identical ${ same }` );

}

// ---------------------------------------------------------------------------------- 2. a circular orbit stays circular for 3 revolutions
{

	const r0 = 12, res = predict( circular( r0 ) );
	let worst = 0;
	for ( let i = 0; i < res.count; i ++ ) worst = Math.max( worst, Math.abs( rOf( res.points, i * STRIDE ) / r0 - 1 ) );
	check( 'circular orbit holds within 1 % over 3 revolutions', res.end === 'revs' && worst < 0.01, `end ${ res.end }, ${ res.count } points, worst |r/r0 - 1| ${ fmt( worst, 3 ) }` );

}

// ---------------------------------------------------------------------------------- 2. the predicted apsides are the integrated extrema
{

	const f = new ShipFlight();
	f.setPose( { world: [ 25, 0, 0 ], beta: 0.2, dir: [ 0, 0, 1 ] } ); // a bound, eccentric orbit that starts at its apoapsis
	const q = { P: f.s.P.slice(), p: f.s.p.slice(), pt: f.s.pt, t: f.s.t, tau: 0 };
	const res = predict( { id: 1, state: q, timeOffset: 0, model: EMPTY, spin: A, node: null, revs: 2 } );
	const peri = res.events.find( ( e ) => e.kind === 'periapsis' ), apo = res.events.find( ( e ) => e.kind === 'apoapsis' );

	// the reference: the same state stepped finely, the first minimum and the first maximum after it
	const ref = new ShipFlight(); ref.s = { P: q.P.slice(), p: q.p.slice(), pt: q.pt, t: q.t, tau: 0 };
	const rs = [];
	for ( let i = 0; i < 15000; i ++ ) { ref.advanceProper( 0.05 ); rs.push( K.radius( ref.s.P, K.shipParams ) ); }
	let iMin = - 1, iMax = - 1;
	for ( let i = 1; i < rs.length - 1 && iMax < 0; i ++ ) {

		if ( iMin < 0 && rs[ i ] < rs[ i - 1 ] && rs[ i ] <= rs[ i + 1 ] ) iMin = i;
		else if ( iMin >= 0 && rs[ i ] > rs[ i - 1 ] && rs[ i ] >= rs[ i + 1 ] ) iMax = i;

	}

	const okP = peri && iMin > 0 && Math.abs( peri.dist / rs[ iMin ] - 1 ) < 0.005, okA = apo && iMax > 0 && Math.abs( apo.dist / rs[ iMax ] - 1 ) < 0.005;
	check( 'periapsis matches the integrated minimum', okP, peri ? `predicted ${ fmt( peri.dist ) } M, integrated ${ iMin > 0 ? fmt( rs[ iMin ] ) : 'none' } M` : 'no periapsis event' );
	check( 'apoapsis matches the integrated maximum', okA, apo ? `predicted ${ fmt( apo.dist ) } M, integrated ${ iMax > 0 ? fmt( rs[ iMax ] ) : 'none' } M` : 'no apoapsis event' );

}

// ---------------------------------------------------------------------------------- 3. sphere of influence
{

	let worst = 0;
	for ( const [ a, m ] of [ [ 20, MASS_LO ], [ 35, 1e-4 ], [ 60, MASS_HI ], [ 12, 5e-5 ] ] ) worst = Math.max( worst, Math.abs( soiRadius( a, m ) / ( a * Math.pow( m, 0.4 ) ) - 1 ) );
	check( 'SOI radius is a ( m / M )^( 2 / 5 )', worst < 1e-12 && Math.abs( soiRadius( 40, 1e-4, 2 ) - 40 * Math.pow( 0.5e-4, 0.4 ) ) < 1e-12, `worst relative error ${ worst.toExponential( 1 ) }; a = 40, m = 1e-4: ${ fmt( soiRadius( 40, 1e-4 ) ) } M` );
	const soi = soiRadius( 40, 1e-4 ), small = frameRadius( soi, 1.5 ), giant = frameRadius( soi, 4 );
	check( 'the working frame is 5 planet radii up to 1.5 M, a giant tapers to 2.5 more per radius ( inside the planet-to-planet gap ), soiRadius stays pure', small === Math.max( soi, SOI_FLOOR_RADII * 1.5 ) && Math.abs( giant - ( 7.5 + 2.5 * 2.5 ) ) < 1e-12 && giant > 3 * 4 && frameRadius( soi, 0.01 ) === soi && bodyMass( 0 ) === MASS_LO && Math.abs( bodyMass( 1000 ) / MASS_HI - 1 ) < 1e-9, `soi ${ fmt( soi ) } M, frame for radius 1.5 ${ fmt( small ) } M, radius 4 ${ fmt( giant ) } M` );

	// and the prediction meets it: a ship on a planet's orbit, offset by 0.7 of the frame, goes in and out at the frame radius
	const r = 40, mass = 1e-4, rad = 0.6, s = soiRadius( r, mass ), fr = frameRadius( s, rad );
	const body = { index: 0, name: 'P', r, phase: 0, tilt: 0, omega: orbitOmega( r, A ), mass, radius: rad, soi: s, frame: fr };
	const q = K.circularOrbitState( r + 0.7 * fr, A, 0, 'in' );
	const res = predict( { id: 1, state: q, timeOffset: 0, model: { spin: A, bodies: [ body ] }, spin: A, node: null, revs: 1 } );
	const evs = res.events.filter( ( e ) => e.kind === 'soi-in' || e.kind === 'soi-out' );
	check( 'the prediction crosses the sphere at the frame radius', evs.length > 0 && evs.every( ( e ) => Math.abs( e.dist / fr - 1 ) < 0.01 ), `${ evs.length } crossings at ${ evs.map( ( e ) => fmt( e.dist, 4 ) ).join( ', ' ) } M, frame ${ fmt( fr, 4 ) } M` );

}

// ---------------------------------------------------------------------------------- 4. a prograde burn raises the opposite apsis
{

	const r0 = 15, dv = 0.02;
	const res = predict( circular( r0, { node: { tau: 30, dv: [ dv, 0, 0 ] }, revs: 2 } ) );
	const post = res.events.filter( ( e ) => e.branch === 1 );
	const apo = post.find( ( e ) => e.kind === 'apoapsis' ), pre = res.events.filter( ( e ) => e.branch === 0 && ( e.kind === 'apoapsis' || e.kind === 'periapsis' ) );
	// the reference: the same orbit, the same kick along the world velocity at tau 30, stepped finely to the first maximum
	const ref = simAt( r0 );
	ref.advanceProper( 30 );
	const at30 = { P: ref.s.P.slice(), p: ref.s.p.slice(), pt: ref.s.pt, t: ref.s.t, tau: ref.s.tau };
	const o0 = pointToOut( ref.s.t, ref.s.P, K.shipParams ).P;
	ref.advanceProper( 0.05 );
	const o1 = pointToOut( ref.s.t, ref.s.P, K.shipParams ).P, w = K.fromKS( o1.map( ( c, i ) => c - o0[ i ] ) ), wl = Math.hypot( ...w );
	ref.s = at30;
	ref._kick( ref.s, dv, w.map( ( c ) => c / wl ), Infinity );
	let prev = K.radius( ref.s.P, K.shipParams ), refApo = NaN;
	for ( let i = 0; i < 20000; i ++ ) { ref.advanceProper( 0.05 ); const r = K.radius( ref.s.P, K.shipParams ); if ( r < prev && prev > 1.05 * r0 ) { refApo = prev; break; } prev = r; }
	const last = res.count - 1;
	let minPost = Infinity;
	for ( let i = res.nodeAt; i < res.count; i ++ ) minPost = Math.min( minPost, rOf( res.points, i * STRIDE ) );
	check( 'a prograde node raises the apoapsis, the burn point stays the periapsis', !! res.node && !! apo && pre.length === 0 && apo.dist > 1.1 * r0 && Math.abs( apo.dist / refApo - 1 ) < 0.015 && Math.abs( minPost / r0 - 1 ) < 0.02,
		`apoapsis ${ apo ? fmt( apo.dist ) : 'none' } M after the burn ( an independent kick and fine integration: ${ fmt( refApo ) } ), lowest point ${ fmt( minPost ) } M, nothing before the burn: ${ pre.length === 0 }, node at ${ res.nodeAt } of ${ last + 1 }` );

}

// ---------------------------------------------------------------------------------- 5. on rails: the larger steps are the same orbit
{

	const r0 = 15, period = 2 * Math.PI * ( Math.pow( r0, 1.5 ) + A ) * 1.01; // about one revolution of proper time
	const a = simAt( r0 ), b = simAt( r0 );
	for ( let t = 0; t < period; t += 5 ) { a.advanceProper( 5, null, { rails: false } ); b.advanceProper( 5, null, { rails: true } ); }
	const pa = K.fromKS( a.s.P ), pb = K.fromKS( b.s.P ), d = Math.hypot( pa[ 0 ] - pb[ 0 ], pa[ 1 ] - pb[ 1 ], pa[ 2 ] - pb[ 2 ] ) / r0;
	check( 'on-rails stepping stays within 0.5 % after one revolution', d < 0.005, `separation ${ fmt( 100 * d, 3 ) } % of r after ${ fmt( period, 4 ) } M of proper time ( radius ${ fmt( K.radius( a.s.P, K.shipParams ) ) } vs ${ fmt( K.radius( b.s.P, K.shipParams ) ) } M )` );

}

// ---------------------------------------------------------------------------------- 7. the worker costs the main thread under 0.3 ms a frame
{

	const body = ( i ) => { const r = 20 + 9 * i; return { index: i, name: 'P' + i, r, phase: i, tilt: 0.05 * i, omega: orbitOmega( r, A ), mass: 5e-5, radius: 0.5, soi: soiRadius( r, 5e-5 ), frame: frameRadius( soiRadius( r, 5e-5 ), 0.5 ) }; };
	const model = { spin: A, bodies: [ 0, 1, 2, 3, 4, 5 ].map( body ) };
	const f = simAt( 22 );
	let busy = 0, frames = 0, worst = 0, results = 0, workerMs = 0, maxWorkerMs = 0;
	const p = new Predictor( { onResult: ( r ) => { results ++; workerMs += r.ms || 0; maxWorkerMs = Math.max( maxWorkerMs, r.ms || 0 ); } } );
	const build = () => ( { state: { P: f.s.P.slice(), p: f.s.p.slice(), pt: f.s.pt, t: f.s.t, tau: f.s.tau }, timeOffset: 0, model, spin: A, node: { tau: 60, dv: [ 0.01, 0, 0 ] } } );
	const t0 = performance.now();
	await new Promise( ( done ) => {

		const frame = () => {

			const t = performance.now();
			p.tick( t, build ); // the whole main-thread cost: the snapshot, the post, and ( below ) the handler
			const dt = performance.now() - t;
			busy += dt; worst = Math.max( worst, dt ); frames ++;
			if ( t - t0 > 4000 ) done(); else requestAnimationFrame( frame );

		};

		requestAnimationFrame( frame );

	} );

	p.dispose();
	const per = busy / frames;
	check( 'prediction costs the main thread under 0.3 ms a frame', !! p.worker && results >= 8 && per < 0.3, `${ p.worker ? 'worker' : 'main thread fallback' }, ${ frames } frames, mean ${ fmt( per, 3 ) } ms, worst ${ fmt( worst, 3 ) } ms; ${ results } predictions, worker ${ fmt( workerMs / Math.max( 1, results ), 3 ) } ms mean, ${ fmt( maxWorkerMs, 3 ) } ms max` );

}

// ---------------------------------------------------------------------------------- 8. regressions from the review
{

	// F1: outside every frame with a planet in pull range, the motion's rel is the position about the hole, not about the planet
	const r = 40, mass = 1e-4, rad = 0.6, soi = soiRadius( r, mass ), fr = frameRadius( soi, rad );
	const body = { index: 0, name: 'P', r, phase: 0, tilt: 0, omega: orbitOmega( r, A ), mass, radius: rad, soi, frame: fr };
	const field = new PlanetField( { spin: A, bodies: [ body ] } );
	const f = simAt( r + 1.6 * fr );
	const m = shipMotion( f.s, field, 0, makeMotion() );
	const o = pointToOut( f.s.t, f.s.P, K.shipParams ), pos = K.fromKS( o.P );
	const dRel = Math.hypot( m.rel[ 0 ] - pos[ 0 ], m.rel[ 1 ] - pos[ 1 ], m.rel[ 2 ] - pos[ 2 ] );
	check( 'F1 outside every frame the motion rel is about the hole, with a planet in pull range', m.frame === - 1 && field.near === 0 && dRel < 1e-9 && Math.hypot( ...field.rel ) < Math.hypot( ...pos ), `frame ${ m.frame }, nearest body ${ field.near }, |rel - position| ${ dRel.toExponential( 1 ) }, planet-relative distance ${ fmt( Math.hypot( ...field.rel ), 4 ) } vs ${ fmt( Math.hypot( ...pos ), 4 ) } from the hole` );

}

{

	// F2: a maneuver burn is held to GAMMA_MAX, not the cruise cap: above 0.2 c it still raises the speed; an ordinary burn is skipped there
	const r0 = 14;
	const a = simAt( r0 ), b = simAt( r0 ), c = simAt( r0 );
	const o0 = pointToOut( a.s.t, a.s.P, K.shipParams ).P;
	c.advanceProper( 0.05 );
	const o1 = pointToOut( c.s.t, c.s.P, K.shipParams ).P, w = K.fromKS( o1.map( ( x, i ) => x - o0[ i ] ) ), wl = Math.hypot( ...w ), fwd = w.map( ( x ) => x / wl );
	const ctl = { forward: fwd, throttle: 1, afterburner: false };
	const coast = simAt( r0 );
	for ( const q of [ a, b, coast ] ) q.thrust = 0.05;
	a.advanceProper( 1, ctl );
	b.maneuver = true;
	b.advanceProper( 1, ctl );
	coast.advanceProper( 1 );
	const shift = ( q ) => Math.hypot( q.s.p[ 0 ] - coast.s.p[ 0 ], q.s.p[ 1 ] - coast.s.p[ 1 ], q.s.p[ 2 ] - coast.s.p[ 2 ] );
	check( 'F2 a maneuver burn is not dropped by the cruise cap, and is one frame only', shift( a ) === 0 && shift( b ) > 1e-3 && b.maneuver === false, `cruise burn shift ${ shift( a ) }, maneuver burn shift ${ shift( b ).toExponential( 2 ) }, flag cleared ${ b.maneuver === false }` );

}

{

	// F3: once the node time has passed, a burn under way stays in the request ( an impulse now ) and the prediction keeps it
	const f = simAt( 15 );
	f.advanceProper( 50 );
	const node = { tau: 30, dv: [ 0.01, 0, 0 ], total0: 0.02 };
	const fake = { flight: { s: { P: f.s.P.slice(), p: f.s.p.slice(), pt: f.s.pt, t: f.s.t, tau: f.s.tau }, timeOffset: 0, timeRate: f.timeRate }, node, model: EMPTY };
	const req = Nav.prototype._request.call( fake );
	const res = predict( { id: 1, ...req, revs: 1 } );
	const old = predict( { id: 1, ...req, node, revs: 1 } );
	const idle = Nav.prototype._request.call( { ...fake, node: { tau: 30, dv: [ 0.01, 0, 0 ] } } ); // no burn begun, the window ( 30 +- 12.5 M ) is over
	check( 'F3 a burn under way past its node time stays in the prediction', req.node && req.node.tau > f.s.tau && !! res.node && res.nodeAt >= 0 && ! old.node && idle.node.tau === 30, `node.tau ${ req.node && fmt( req.node.tau - f.s.tau, 2 ) } M ahead of now, node in the result ${ !! res.node }, the unclamped request drops it ${ ! old.node }` );

	const hold = new Hold();
	hold.set( 'maneuver' );
	hold.error = 0.01;
	hold.assist( false, { x: 0, y: 0 }, new Quaternion() );
	check( 'F3 a hold with no direction to point at leaves no stale alignment angle', hold.error === Math.PI, `error ${ hold.error }` );

}

{

	// the warp drive: a level that acts only under W, time always at 1x
	const DT = 1 / 60, ctlFor = ( throttle, extra = {} ) => ( { forward: [ 0, 0, 1 ], up: [ 0, 1, 0 ], throttle, afterburner: false, ...extra } );
	const at = ( level ) => { const f = new ShipFlight(); f.setPose( { world: [ 0, 0, 200 ], beta: 0, dir: [ 0, 0, 1 ], observer: 'zamo' } ); f.warpLevel = level; return f; };
	const run = ( f, frames, ctl, dt = DT ) => { for ( let i = 0; i < frames; i ++ ) f.update( dt, ctl ); return f; };

	// 1. idle: five Period taps change nothing over 5 s
	const a = at( 1 ), b = at( 1 );
	for ( let i = 0; i < 5; i ++ ) a.warpLevel = stepWarp( a.warpLevel, 1 );
	run( a, 300, ctlFor( 0 ) ); run( b, 300, ctlFor( 0 ) );
	const dPos = Math.hypot( ...a.positionOut.map( ( x, i ) => x - b.positionOut[ i ] ) ), dSpeed = Math.abs( a.speedC - b.speedC );
	const dFwd = Math.hypot( ...a.forward.map( ( x, i ) => x - b.forward[ i ] ) );
	check( 'warp drive: idle with Period tapped five times moves nothing over 5 s', a.warpLevel === 1000 && dPos === 0 && dSpeed === 0 && dFwd === 0 && a.s.tau === b.s.tau, `level ${ a.warpLevel }, position diff ${ dPos }, speed diff ${ dSpeed }, nose diff ${ dFwd }` );

	// 2. W held: acceleration along the nose rises with the level, the speed cap rises with it, always under c
	const acc = [], top = [], dir = [];
	for ( const L of WARPS ) {

		const f = at( L ), p0 = f.positionOut.slice();
		run( f, 6, ctlFor( 1 ), 1 / 120 ); // 0.05 s wall = 0.5 M of proper time
		acc.push( Math.atanh( f.speedC ) / ( 6 / 120 * f.timeRate ) ); // rapidity per M of proper time ( the proper acceleration, c per M )
		const p1 = f.positionOut.slice(), d = p1.map( ( x, i ) => x - p0[ i ] ), dl = Math.hypot( ...d );
		dir.push( d[ 2 ] / dl );
		run( f, 1200, ctlFor( 1 ) ); // 20 s: 200 M
		top.push( f.speedC );

	}

	check( 'warp drive: with W held a higher level gives a higher proper acceleration', acc.every( ( v, i ) => i === 0 || v > acc[ i - 1 ] * 0.999 ) && WARPS.slice( 0, 5 ).every( ( L, i ) => Math.abs( acc[ i ] / ( THRUST * L ) - 1 ) < 0.03 ), `rapidity per M ( THRUST x level ): ${ acc.map( ( v ) => fmt( v, 3 ) ).join( ', ' ) }` );
	check( 'warp drive: the top speed rises with the level, level 1 holds 0.2 c, the top level nears the Lorentz cap, never c', Math.abs( top[ 0 ] - BETA_CRUISE ) < 0.01 && top.every( ( v, i ) => v < 1 && ( i === 0 || v > top[ i - 1 ] ) ) && Math.abs( 1 / Math.sqrt( 1 - top[ 5 ] ** 2 ) - GAMMA_MAX ) < 0.5, `speed in c: ${ top.map( ( v ) => fmt( v, 5 ) ).join( ', ' ) }` );
	check( 'warp drive: the push is along the nose at every level', dir.every( ( c ) => c > 0.99 ), `cos to the nose: ${ dir.map( ( v ) => fmt( v, 5 ) ).join( ', ' ) }` );

	// 3. Comma steps down and holds at 1; Period holds at the top
	check( 'warp drive: Comma steps down, Period steps up, both stop at the ends', stepWarp( 1000, - 1 ) === 100 && stepWarp( 50, - 1 ) === 10 && stepWarp( 1, - 1 ) === 1 && stepWarp( 1000, 1 ) === 1000 && stepWarp( 1, 1 ) === 5, `${ stepWarp( 1000, - 1 ) } ${ stepWarp( 50, - 1 ) } ${ stepWarp( 1, - 1 ) } ${ stepWarp( 1000, 1 ) } ${ stepWarp( 1, 1 ) }` );

	// 4. proper time runs at exactly 1x the wall clock times timeRate: idle, level 1000 under W, afterburner
	const taus = [];
	for ( const [ lvl, ctl ] of [ [ 1000, ctlFor( 0 ) ], [ 1000, ctlFor( 1 ) ], [ 100, ctlFor( 1, { afterburner: true } ) ], [ 1, ctlFor( 1 ) ] ] ) {

		const f = run( at( lvl ), 300, ctl );
		taus.push( f.s.tau / ( 300 * DT * f.timeRate ) );

	}

	check( 'warp drive: tau advances at exactly 1x the wall clock times timeRate in every case', taus.every( ( v ) => Math.abs( v - 1 ) < 1e-9 ), `tau / ( wall x rate ): ${ taus.map( ( v ) => fmt( v, 12 ) ).join( ', ' ) }` );

	// 5. W released: the level is kept and the engine is off
	const c = at( 50 );
	run( c, 120, ctlFor( 1 ) );
	const sp0 = c.speedC;
	run( c, 120, ctlFor( 0 ) );
	check( 'warp drive: W released keeps the level and the engine is off ( speed coasts )', c.warpLevel === 50 && Math.abs( c.speedC - sp0 ) < 1e-3, `level ${ c.warpLevel }, speed ${ fmt( sp0 ) } to ${ fmt( c.speedC ) }` );

}

// the Miller-style water world: just outside the innermost stable orbit of the home spin, a slow clock, clear of every other orbit and of the horizon
{

	const a = 0.94, isco = K.isco( a ), rH = K.horizon( a );
	const dil = 1 / circularClockRate( MILLER_ORBIT, a );
	check( 'miller planet: circular prograde orbit just outside the ISCO with dt/dtau of at least 3 ( the most a stable orbit at a = 0.94 gives: 3.21 )', MILLER_ORBIT > isco && MILLER_ORBIT < 1.03 * isco && dil >= 3 && dil < 3.22, `r ${ fmt( MILLER_ORBIT ) } M, isco ${ fmt( isco ) }, dt/dtau ${ fmt( dil, 6 ) } ( at the isco ${ fmt( 1 / circularClockRate( isco, a ), 6 ) } )` );

	const home = await ( await fetch( '/data/home.json' ) ).json();
	const planets = home.repos.filter( ( r ) => ! r.fork ), forks = home.repos.filter( ( r ) => r.fork );
	const [ pp, pf ] = planSystem( planets, forks );
	const all = [ ...planets.map( ( r, i ) => bodyParams( r, i, 'planet', planets.length, pp[ i ] ) ), ...forks.map( ( r, i ) => bodyParams( r, i, 'fork', forks.length, pf[ i ] ) ) ];
	const mp = bodyParams( MILLER_REPO, 0, 'planet', 1, null );
	const gap = Math.min( ...all.map( ( p ) => Math.abs( p.orbitRadius - mp.orbitRadius ) - p.reach - mp.reach ) );
	check( 'miller planet: no orbit of another body comes within the two reaches of it', gap > 0 && all.length === home.repos.length, `smallest clearance ${ fmt( gap ) } M over ${ all.length } bodies` );
	check( 'miller planet: water look, rocky size, its own name', mp.surface === 'water' && mp.variant % 3 === 0 && mp.earthRadii >= 0.4 && mp.earthRadii <= 1.6 && ! home.repos.some( ( r ) => r.name === MILLER_REPO.name ), `${ MILLER_REPO.name }: ${ mp.surface }, variant ${ mp.variant }, ${ mp.earthRadii } Earth radii` );
	const model = buildNavModel( { bodies: [ { kind: 'planet', index: 0, repo: MILLER_REPO, params: mp, radius: mp.radius } ] }, a );
	const fr = model.bodies[ 0 ].frame;
	check( 'miller planet: its frame holds the planet and stays clear of the horizon', fr >= mp.radius && MILLER_ORBIT - fr > rH + 0.3, `frame ${ fmt( fr ) } M, planet ${ fmt( mp.radius ) }, inner edge r ${ fmt( MILLER_ORBIT - fr ) } over horizon ${ fmt( rH ) }` );

}

window.__result = { checks };
