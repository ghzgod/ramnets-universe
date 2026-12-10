// The two wall clocks of the HUD and the dash.
//   SHIP   the real local time of day ( HH:MM:SS from Date ), a clock that is simply the time on the pilot's wrist.
//   EARTH  starts equal to the ship clock when the page loads, then advances by wall dt * dtdtau each frame, dtdtau being the flight
//          model's dt_coordinate / dtau ( capped by DTDTAU_MAX ). Near the hole it runs ahead of the ship clock; the lead is kept for good,
//          through a respawn too: only the page load starts it.
// Seconds are counted from local midnight of the day the page loaded, so Earth shows "1d 00:00:03" once it passes the next midnight.

export const secondsOfDay = ( date = new Date() ) => date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds() + date.getMilliseconds() / 1000;

export class EarthClock {

	constructor( date = new Date() ) {

		this.day0 = new Date( date.getFullYear(), date.getMonth(), date.getDate() ).getTime(); // local midnight of the load day
		this.lead = 0; // seconds Earth is ahead of the ship clock: grows by dt ( dtdtau - 1 ) per frame, so the two tick in step while dtdtau is 1
		this.ratio = 1;

	}

	// the ship clock as seconds since the load day's midnight ( keeps counting past 24 h like the Earth clock does, so the two compare )
	ship( date = new Date() ) {

		return ( date.getTime() - this.day0 ) / 1000;

	}

	// Earth = the load-time reading plus every frame's wall dt x dtdtau = the ship clock plus the accumulated lead
	earth( date = new Date() ) {

		return this.ship( date ) + this.lead;

	}

	advance( dtWall, dtdtau ) {

		const k = Number.isFinite( dtdtau ) ? Math.max( 0, dtdtau ) : 1;
		this.ratio = k;
		this.lead += Math.max( 0, dtWall ) * ( k - 1 );

	}

}

// 872 -> "00:14:32"; past a day "1d 01:01:01". The time-of-day face of both clocks ( whole seconds )
export function formatTod( seconds ) {

	const p2 = ( v ) => String( v ).padStart( 2, '0' );
	const s = Math.max( 0, Math.floor( seconds || 0 ) );
	const d = Math.floor( s / 86400 );
	return ( d > 0 ? `${ d }d ` : '' ) + `${ p2( Math.floor( s / 3600 ) % 24 ) }:${ p2( Math.floor( s / 60 ) % 60 ) }:${ p2( s % 60 ) }`;

}

// the Earth / ship rate as the label shows it: "x12.4", "x1.00", "x120"
export function formatRatio( k ) {

	const v = Number.isFinite( k ) ? Math.max( 0, k ) : 1;
	return 'x' + ( v >= 100 ? v.toFixed( 0 ) : v >= 10 ? v.toFixed( 1 ) : v.toFixed( 2 ) );

}
