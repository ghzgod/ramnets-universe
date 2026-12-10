// Warp drive levels: Period steps up, Comma steps down. The level is remembered whatever the pilot does; it acts only while W fires the
// main engine forward ( ShipFlight: acceleration times the level, the speed cap raised with it ). It never touches the clock.
export { WARPS, warpGamma } from '../flight/ShipFlight.js';
import { WARPS } from '../flight/ShipFlight.js';

export function stepWarp( w, dir ) {

	const i = WARPS.indexOf( w );
	return WARPS[ Math.min( WARPS.length - 1, Math.max( 0, ( i < 0 ? 0 : i ) + dir ) ) ];

}
