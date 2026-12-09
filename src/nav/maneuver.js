// Maneuver node arithmetic. A node is { tau, dv: [ prograde, normal, radial out ] } ( tau: ship proper time in M, dv in c ).
// The engine's thrust is 0.05 c per M of proper time, so full thrust delivers a small burn in a few hundredths of a second. With the
// maneuver hold the engine is throttled so the burn lasts at least MIN_BURN_S; the panel shows that real duration.
import { THRUST, TIME_RATE } from '../flight/ShipFlight.js';

export const C_KMS = 299792.458;
export const AXES = [ 'prograde', 'retrograde', 'normal', 'anti-normal', 'radial out', 'radial in' ]; // six handles, axis k = 2 * component + sign

export const newNode = ( tau ) => ( { tau, dv: [ 0, 0, 0 ] } );

export const dvMagnitude = ( dv ) => Math.hypot( dv[ 0 ], dv[ 1 ], dv[ 2 ] );

// the whole burn: node.total0 once it began ( node.dv is then what is left ), else the node's delta-v
export const nodeTotal = ( node ) => node.total0 || dvMagnitude( node.dv );

// move handle k by `amount` c: the even axes push their component up, the odd ones down
export function dragHandle( node, k, amount ) {

	node.dv[ k >> 1 ] += ( k & 1 ? - 1 : 1 ) * amount;

}

// burn duration in M of proper time: the maneuver hold throttles the engine so a burn lasts at least MIN_BURN_S of wall time
export const MIN_BURN_S = 2.5;
export const burnM = ( dv, timeRate = TIME_RATE ) => Math.max( dvMagnitude( dv ) / THRUST, MIN_BURN_S * timeRate );

// seconds of wall time ( ship clock ) from M of proper time
export const toSeconds = ( m, timeRate ) => m / timeRate;

// "41 ms", "1.20 s", "2:05" from seconds
export function formatSpan( s ) {

	if ( ! Number.isFinite( s ) ) return '--';
	s = Math.max( 0, s );
	if ( s < 0.995 ) return s < 0.0005 ? '< 1 ms' : `${ Math.round( s * 1000 ) } ms`;
	if ( s < 60 ) return `${ s.toFixed( s < 10 ? 2 : 1 ) } s`;
	const m = Math.floor( s / 60 );
	return `${ m }:${ String( Math.floor( s % 60 ) ).padStart( 2, '0' ) }`;

}

export function formatDv( c ) {

	const k = c * C_KMS;
	return k >= 100 ? `${ k.toFixed( 0 ) } km/s` : k >= 1 ? `${ k.toFixed( 1 ) } km/s` : `${ ( k * 1000 ).toFixed( 0 ) } m/s`;

}

// a speed in c: as a fraction of light, or in km/s ( against a planet )
export const formatSpeed = ( c, kms = false ) => ( kms ? formatDv( c ) : `${ c.toFixed( 3 ) } c` );

// The burn window in proper time: centred on the node, as long as burnM says
export function burnWindow( node, timeRate = TIME_RATE ) {

	const bm = burnM( [ nodeTotal( node ), 0, 0 ], timeRate );
	return { bm, start: node.tau - bm / 2, end: node.tau + bm / 2 };

}

// What the panel shows. total is the whole burn ( node.total0 once it began ); node.dv is what is left of it. startIn is the countdown
// to the burn start ( node time minus half the burn ), in ship seconds.
export function describe( node, tau, timeRate ) {

	const total = nodeTotal( node );
	const { bm, start, end } = burnWindow( node, timeRate );
	const burning = tau >= start && tau <= end;
	return { total, remaining: tau > end ? 0 : dvMagnitude( node.dv ), burnS: toSeconds( bm, timeRate ), startIn: toSeconds( start - tau, timeRate ), burning, burnStart: start };

}
