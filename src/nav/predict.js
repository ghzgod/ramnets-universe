// Trajectory prediction. Pure: the worker, the tests and the main thread share it. It integrates a ShipFlight with the
// planets' field set, the very integrator the flight uses ( rails substeps: the same stepper, larger steps ), from a state
// snapshot, and reports the path and its events.
//
//   predict( req ) -> {
//     id, count, points: Float32Array( count * STRIDE ), nodeAt, events, node, end, T0, tau0
//   }
//   req = { id, state: { P, p, pt, t, tau }, timeOffset, model, spin, node: null | { tau, dv: [ pro, nrm, rad ] }, steps?, revs? }
//
// Path point ( STRIDE floats ): x y z slot T tau branch. slot 0: the hole's frame, x y z the world position; slot k > 0: the
// frame of model body k - 1, x y z the position relative to it ( drawn at the body's position then plus this ). branch 0
// before the maneuver node, 1 after it ( a node also cuts the original path there ).
//
// Event: { kind, slot, rel: [ x y z ], dist, T, tau, body, name, branch }, kind one of periapsis | apoapsis | soi-in | soi-out |
// closest | impact | inner. dist is the distance in M from the frame centre ( Boyer-Lindquist r about the hole ).
import * as K from '../physics/kerrCPU.js';
import { ShipFlight, substepSize } from '../flight/ShipFlight.js';
import { pointToOut } from '../flight/charts.js';
import { PlanetField } from './field.js';
import { shipMotion, makeMotion, orbitBasis, unit3 } from './frame.js';

export const STRIDE = 7;
const SLICE_STEPS = 150; // integration steps between the points where a prediction can be paused
export const MAX_STEPS = 4000;
export const MAX_REVS = 3;
export const R_ESCAPE = 300; // M: past this the path ends ( a hyperbolic escape )
export const INNER_RADII = 3; // 'inner' event: r under this many horizon radii
const FLAT = 1e-3; // an apsis counts when r differs from the previous one by this fraction

const sp = K.shipParams;
let _sim = null;

// vertex of the parabola through three samples ( a, b, c ) of f at t0 < t1 < t2: { t, v } or null on a straight line
function vertex( t0, t1, t2, f0, f1, f2 ) {

	const d01 = ( f1 - f0 ) / ( t1 - t0 ), d12 = ( f2 - f1 ) / ( t2 - t1 );
	const a = ( d12 - d01 ) / ( t2 - t0 );
	if ( ! ( Math.abs( a ) > 1e-14 ) ) return null;
	const t = 0.5 * ( t0 + t1 ) - d01 / ( 2 * a );
	return { t, v: f0 + d01 * ( t - t0 ) + a * ( t - t0 ) * ( t - t1 ) };

}

// quadratic through three samples, evaluated at t
const quad = ( t0, t1, t2, f0, f1, f2, t ) => {

	const d01 = ( f1 - f0 ) / ( t1 - t0 ), d12 = ( f2 - f1 ) / ( t2 - t1 );
	return f0 + d01 * ( t - t0 ) + ( d12 - d01 ) / ( t2 - t0 ) * ( t - t0 ) * ( t - t1 );

};

// Local extrema of a sampled value: push( T, v, rel, tau ) returns the extremum between the last three samples, once
export class Extrema {

	constructor() {

		this.reset();

	}

	reset() {

		this.n = 0;
		this.T = [ 0, 0, 0 ]; this.v = [ 0, 0, 0 ]; this.tau = [ 0, 0, 0 ]; this.p = [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ];
		this.last = null; // the last accepted extremum value, or the first sample
		this.first = NaN;

	}

	push( T, v, rel, tau ) {

		if ( this.n === 3 ) for ( let i = 0; i < 2; i ++ ) { this.T[ i ] = this.T[ i + 1 ]; this.v[ i ] = this.v[ i + 1 ]; this.tau[ i ] = this.tau[ i + 1 ]; this.p[ i ] = this.p[ i + 1 ]; }
		else this.n ++;
		const k = this.n - 1;
		this.T[ k ] = T; this.v[ k ] = v; this.tau[ k ] = tau; this.p[ k ] = [ rel[ 0 ], rel[ 1 ], rel[ 2 ] ];
		if ( Number.isNaN( this.first ) ) this.first = v;
		if ( this.n < 3 ) return null;
		const [ a, b, c ] = this.v;
		const min = b < a && b <= c, max = b > a && b >= c;
		if ( ! min && ! max ) return null;
		const x = vertex( this.T[ 0 ], this.T[ 1 ], this.T[ 2 ], a, b, c );
		if ( ! x || x.t < this.T[ 0 ] || x.t > this.T[ 2 ] ) return null;
		const ref = this.last === null ? this.first : this.last;
		if ( Math.abs( x.v - ref ) <= FLAT * Math.abs( x.v ) ) return null; // a circular orbit's numerical ripple is no apsis
		this.last = x.v;
		const [ t0, t1, t2 ] = this.T, [ p0, p1, p2 ] = this.p;
		return {
			kind: min ? 'min' : 'max', v: x.v, T: x.t,
			tau: quad( t0, t1, t2, this.tau[ 0 ], this.tau[ 1 ], this.tau[ 2 ], x.t ),
			rel: [ 0, 1, 2 ].map( ( i ) => quad( t0, t1, t2, p0[ i ], p1[ i ], p2[ i ], x.t ) ),
		};

	}

}

function simulator( req ) {

	if ( req.spin !== undefined && Math.abs( K.cpuParams.spin - req.spin ) > 1e-12 ) K.setSpinCPU( req.spin );
	const sim = _sim || ( _sim = new ShipFlight() );
	sim.field = new PlanetField( req.model );
	sim.timeOffset = req.timeOffset;
	const s = sim.s, q = req.state;
	s.P = q.P.slice(); s.p = q.p.slice(); s.pt = q.pt; s.t = q.t; s.tau = q.tau;
	sim.state = 'flying';
	sim.crash = - 1;
	return sim;

}

const lerp3 = ( a, b, f ) => [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * f, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * f, a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * f ];

// A walk of the simulator along its geodesic: appends points and events to `out`
class Walk {

	constructor( sim, out ) {

		this.sim = sim;
		this.field = sim.field;
		this.out = out;
		this.rH = K.cpuParams.rHorizon;
		this.inner = false;

	}

	// the radius of the current frame: Boyer-Lindquist about the hole, the distance about a body
	_r( slot ) {

		return slot > 0 ? this.field.dist : K.radius( this.sim.s.P, sp );

	}

	// position relative to the slot's frame ( world for the hole )
	_rel( slot ) {

		return slot > 0 ? this.field.rel : this.field.pos;

	}

	_point( slot, branch ) {

		const { out, sim } = this, f = this.field, rel = this._rel( slot );
		out.pts.push( rel[ 0 ], rel[ 1 ], rel[ 2 ], slot, f.T, sim.s.tau, branch );

	}

	_event( kind, slot, rel, dist, T, tau, branch, body = slot - 1 ) {

		const b = this.field.bodies[ body ];
		this.out.events.push( { kind, slot, rel: [ rel[ 0 ], rel[ 1 ], rel[ 2 ] ], dist, T, tau, body, name: b ? b.name : 'hole', branch } );

	}

	// the sphere crossing between two consecutive points: where on the segment the ship was at the frame radius of body i
	_cross( i, prev, now ) {

		const f = this.field, b = f.bodies[ i ], tmp = [ 0, 0, 0 ];
		const d0 = Math.hypot( ...f.position( i, prev.T, tmp ).map( ( c, k ) => prev.pos[ k ] - c ) );
		const d1 = Math.hypot( ...f.position( i, now.T, tmp ).map( ( c, k ) => now.pos[ k ] - c ) );
		const u = d0 === d1 ? 0.5 : Math.min( 1, Math.max( 0, ( d0 - b.frame ) / ( d0 - d1 ) ) );
		const T = prev.T + ( now.T - prev.T ) * u, pos = lerp3( prev.pos, now.pos, u );
		f.position( i, T, tmp );
		return { T, tau: prev.tau + ( now.tau - prev.tau ) * u, rel: [ pos[ 0 ] - tmp[ 0 ], pos[ 1 ] - tmp[ 1 ], pos[ 2 ] - tmp[ 2 ] ] };

	}

	// integrate until a stop; returns why: 'node' | 'revs' | 'steps' | 'escape' | 'impact'. A generator: it yields every SLICE_STEPS steps so a
	// caller without a worker can spread the work over frames ( predictIter )
	*run( branch, steps, revs, tauStop ) {

		const { sim, field, out } = this;
		const s = sim.s;
		const apsis = new Extrema(), near = new Extrema();
		let slot = - 1, nearBody = - 2, swept = 0, n = 0;
		let prev = null;
		const sample = () => ( { T: field.T, tau: s.tau, pos: field.pos.slice() } );
		const unitPos = () => unit3( field.pos );
		let uPrev = null;

		// the starting point
		const o0 = pointToOut( s.t, s.P, sp );
		field.pull( o0.t + sim.timeOffset, K.fromKS( o0.P ) );

		for ( ;; ) {

			const slotNow = field.frame + 1;
			const r = this._r( slotNow );
			if ( slotNow !== slot ) {

				if ( prev ) {

					if ( slot > 0 ) { const c = this._cross( slot - 1, prev, sample() ); this._event( 'soi-out', slot, c.rel, field.bodies[ slot - 1 ].frame, c.T, c.tau, branch ); }
					if ( slotNow > 0 ) { const c = this._cross( slotNow - 1, prev, sample() ); this._event( 'soi-in', slotNow, c.rel, field.bodies[ slotNow - 1 ].frame, c.T, c.tau, branch ); }

				}

				slot = slotNow;
				apsis.reset();

			}

			this._point( slot, branch );
			const ex = apsis.push( field.T, r, this._rel( slot ), s.tau );
			if ( ex ) this._event( ex.kind === 'min' ? 'periapsis' : 'apoapsis', slot, ex.rel, ex.v, ex.T, ex.tau, branch );

			// closest approach to a body: the minimum of the distance to the nearest body, kept for the end
			const nb = field.near;
			if ( nb !== nearBody ) { near.reset(); nearBody = nb; }
			if ( nb >= 0 ) {

				const m = near.push( field.T, field.dist, field.rel, s.tau );
				if ( m && m.kind === 'min' && m.v < 2.5 * field.bodies[ nb ].frame && ( ! out.closest || m.v < out.closest.dist ) ) out.closest = { kind: 'closest', slot: nb + 1, rel: m.rel, dist: m.v, T: m.T, tau: m.tau, body: nb, name: field.bodies[ nb ].name, branch };

			}

			if ( ! this.inner && K.radius( s.P, sp ) < INNER_RADII * this.rH ) {

				this.inner = true;
				this._event( 'inner', 0, field.pos, K.radius( s.P, sp ), field.T, s.tau, branch, - 1 );

			}

			const u = unitPos();
			if ( uPrev ) swept += Math.acos( Math.min( 1, Math.max( - 1, uPrev[ 0 ] * u[ 0 ] + uPrev[ 1 ] * u[ 1 ] + uPrev[ 2 ] * u[ 2 ] ) ) );
			uPrev = u;

			if ( s.tau >= tauStop - 1e-9 ) return 'node';
			if ( swept >= revs * 2 * Math.PI ) return 'revs';
			if ( n >= steps ) return 'steps';
			if ( r > R_ESCAPE && slot === 0 ) return 'escape';

			if ( n % SLICE_STEPS === SLICE_STEPS - 1 ) yield;
			prev = sample();
			const h = Math.min( substepSize( s.P, tauStop - s.tau, true ), field.cap );
			sim.substep( s, h, 0, null );
			n ++;
			const rn = K.radius( s.P, sp );
			if ( sim.crash >= 0 ) {

				this._event( 'impact', sim.crash + 1, field.rel, field.bodies[ sim.crash ].radius, field.T, s.tau, branch );
				this._point( field.frame + 1, branch );
				return 'impact';

			}

			if ( ! Number.isFinite( rn ) || rn <= 1.02 * this.rH ) {

				this._event( 'impact', 0, field.pos, rn, field.T, s.tau, branch, - 1 );
				return 'impact';

			}

		}

	}

}

// the burn: a kick of dv ( [ prograde, normal, radial out ], in c ) at the current state; returns what the panel and the hold need
function burn( sim, node ) {

	const m = shipMotion( sim.s, sim.field, sim.timeOffset, makeMotion() );
	const b = orbitBasis( m.dir, m.rel );
	const [ dp, dn, dr ] = node.dv;
	const v = [ 0, 1, 2 ].map( ( i ) => dp * b.pro[ i ] + dn * b.nrm[ i ] + dr * b.rad[ i ] );
	const mag = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );
	if ( mag > 0 ) sim._kick( sim.s, mag, unit3( v ), Infinity );
	return { tau: sim.s.tau, slot: m.frame + 1, rel: m.rel.slice(), basis: { pro: b.pro, nrm: b.nrm, rad: b.rad }, dvVec: v, dv: mag };

}

// The prediction as a generator: pauses every SLICE_STEPS steps, returns the result. predict() runs it through.
export function* predictIter( req ) {

	const sim = simulator( req );
	const out = { pts: [], events: [], closest: null };
	const walk = new Walk( sim, out );
	const steps = req.steps || MAX_STEPS, revs = req.revs || MAX_REVS;
	const tau0 = sim.s.tau;
	const node = req.node && req.node.tau > tau0 ? req.node : null;
	let nodeAt = - 1, nodeInfo = null;
	const T0 = pointToOut( sim.s.t, sim.s.P, sp ).t + req.timeOffset;

	let end = yield* walk.run( 0, steps, revs, node ? node.tau : Infinity );
	if ( node && end === 'node' ) {

		nodeInfo = burn( sim, node );
		nodeAt = out.pts.length / STRIDE;
		end = yield* walk.run( 1, steps, revs, Infinity );

	}

	if ( out.closest && ! out.events.some( ( e ) => e.kind === 'soi-in' && e.body === out.closest.body ) ) out.events.push( out.closest );
	out.events.sort( ( a, b ) => a.tau - b.tau );
	const points = new Float32Array( out.pts );
	return { id: req.id, count: points.length / STRIDE, points, nodeAt, events: out.events, node: nodeInfo, end, T0, tau0 };

}

export function predict( req ) {

	const it = predictIter( req );
	let r;
	while ( ! ( r = it.next() ).done );
	return r.value;

}
