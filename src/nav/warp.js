// Time warp: the factors and the rule that drops it to 1x before something that needs the pilot.
export const WARPS = [ 1, 5, 10, 50, 100, 1000 ];
export { RAILS_ABOVE } from '../flight/ShipFlight.js';

const FRAME = 1 / 30; // s: the longest frame the lead allows for
const LEAD_M = 6; // M of proper time of margin on top of the frames
const STOPS = new Set( [ 'soi-in', 'soi-out', 'impact', 'inner' ] );

export function stepWarp( w, dir ) {

	const i = WARPS.indexOf( w );
	return WARPS[ Math.min( WARPS.length - 1, Math.max( 0, ( i < 0 ? 0 : i ) + dir ) ) ];

}

// The warp the situation allows: `warp` itself, or 1 when the hole is close ( r under 3 horizon radii ), an SOI change, an impact or the strong field ( 'inner' ) is
// within the next few frames, or a node's burn is about to start. events: the prediction's, with tau ( proper time, M ); burnStart: the
// node's burn start as a tau, or Infinity.
export function warpAllowed( { warp, r, rHorizon, events, tau, burnStart, timeRate } ) {

	if ( warp <= 1 ) return 1;
	if ( r < 3 * rHorizon ) return 1;
	const lead = 4 * FRAME * timeRate * warp + LEAD_M;
	if ( burnStart - tau < lead && burnStart > tau - 1e-9 ) return 1;
	for ( const e of events || [] ) if ( STOPS.has( e.kind ) && e.tau - tau < lead && e.tau > tau - 1e-9 ) return 1;
	return warp;

}
