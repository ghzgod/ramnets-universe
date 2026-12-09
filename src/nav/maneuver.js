// Maneuver node arithmetic. A node is { tau, dv: [ prograde, normal, radial out ] } ( tau: ship proper time in M, dv in c ).
// The engine's thrust is 0.05 c per M of proper time, so a burn of dv takes dv / THRUST M: a few hundredths of a second for the
// delta-v a fraction of a percent of c. The panel says so ( formatSpan ) instead of rounding a burn to nothing.
import { THRUST } from '../flight/ShipFlight.js';

export const C_KMS = 299792.458;
export const AXES = [ 'prograde', 'retrograde', 'normal', 'anti-normal', 'radial out', 'radial in' ]; // six handles, axis k = 2 * component + sign

export const newNode = ( tau ) => ( { tau, dv: [ 0, 0, 0 ] } );

export const dvMagnitude = ( dv ) => Math.hypot( dv[ 0 ], dv[ 1 ], dv[ 2 ] );

// move handle k by `amount` c: the even axes push their component up, the odd ones down
export function dragHandle( node, k, amount ) {

	node.dv[ k >> 1 ] += ( k & 1 ? - 1 : 1 ) * amount;

}

// burn duration in M of proper time
export const burnM = ( dv ) => dvMagnitude( dv ) / THRUST;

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

// What the panel shows. info: the prediction's node record ( dv, wPost ); motion: the current velocity ( dir * speed ), or null; tau: now.
// startIn is the countdown to the burn start ( node time minus half the burn ), in ship seconds; remaining counts down inside the burn window.
export function describe( node, info, tau, timeRate, wNow = null ) {

	const total = info ? info.dv : dvMagnitude( node.dv );
	const bm = total / THRUST;
	const start = node.tau - bm / 2, end = node.tau + bm / 2;
	let remaining = total;
	if ( info && wNow && tau >= start && tau <= end + 1e-9 ) remaining = Math.hypot( info.wPost[ 0 ] - wNow[ 0 ], info.wPost[ 1 ] - wNow[ 1 ], info.wPost[ 2 ] - wNow[ 2 ] );
	else if ( tau > end ) remaining = 0;
	return { total, remaining, burnS: toSeconds( bm, timeRate ), startIn: toSeconds( start - tau, timeRate ), burning: tau >= start && tau <= end, burnStart: start };

}
