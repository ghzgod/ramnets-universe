// CPU helpers for equatorial prograde orbits around a Kerr black hole. Geometric units (G = c = M = 1),
// r in units of M, a = spin in [ 0, 1 ).

// Clock rate dtau/dt of a prograde equatorial circular orbit.
export function circularClockRate( r, a ) {

	const w = a * Math.pow( r, - 1.5 );
	return Math.sqrt( Math.max( 0, 1 - 3 / r + 2 * w ) ) / ( 1 + w );

}

// Orbital speed measured by a local zero-angular-momentum observer, as a fraction of c.
export function zamoOrbitalSpeed( r, a ) {

	const delta = r * r - 2 * r + a * a;
	return ( r * r - 2 * a * Math.sqrt( r ) + a * a ) / ( Math.sqrt( Math.max( 1e-12, delta ) ) * ( Math.pow( r, 1.5 ) + a ) );

}

// Radius of the prograde equatorial photon orbit.
export function photonOrbitPrograde( a ) {

	return 2 * ( 1 + Math.cos( ( 2 / 3 ) * Math.acos( - a ) ) );

}
