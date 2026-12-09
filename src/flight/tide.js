// Tidal spaghettification: the shared math of the post-horizon stretch, used by the flight model ( readouts, clock )
// and mirrored in the ship materials' vertex shader ( src/ship/ShipMaterials.js ). Pure functions, no GPU imports.
//
// u runs along the hull from the TAIL ( engines, u = 0 ) to the NOSE ( u = 1 ). The tail is held, the nose is pulled
// toward the singularity along the ship's forward axis ( -Z in ship space ).
//   s( u )   = L0 * l0 * ( e^( k u ) - 1 ) / k          mapped axial distance from the tail, metres ( k -> 0: L0 l0 u )
//   lam( u ) = l0 * e^( k u )                            local stretch
//   cross-section scale about the hull centreline = max( lam^-0.75, 0.012 )
// tau is the ship's proper time in seconds since the horizon crossing.

export const HULL_LEN = 16.55; // metres, nozzle exit to nose tip
export const TAIL_Z = 7.55; // ship-space z of the held tail ( the nozzle exit, EXIT_Z of ShipGeometry )
export const NOSE_Z = - 9.0; // ship-space z of the nose tip ( first hull station )
export const K_MAX = 7;
export const TAU_SLIDE = 5.5; // the tail lets go, the whole body slides forward
export const TAU_NOSE = 7.9; // the nose reaches the singularity
export const TAU_LOST = 8.0; // the phase ends
export const FADE_SECONDS = 0.8; // the frame fades only in the last stretch before the end
export const MIN_SCALE = 0.012;

const G_MSUN = 1.32712440018e20; // m^3 s^-2
const C = 299792458; // m s^-1
const G0 = 9.80665; // m s^-2
export const MASS_MSUN = 1e8; // the hole, in solar masses

// gravitational radius GM / c^2 of the hole, metres
export const RG = G_MSUN * MASS_MSUN / ( C * C );

// radial tidal acceleration 2GM / R^3 per metre of separation, in g, at Boyer-Lindquist radius r ( units of M )
export function tidalGPerM( r, massMsun = MASS_MSUN ) {

	const rg = G_MSUN * massMsun / ( C * C );
	return 2 * C * C / ( rg * rg * r * r * r ) / G0;

}

export const tideK = ( tau ) => ( tau > 0 ? Math.min( K_MAX, 0.12 * ( Math.exp( tau / 1.3 ) - 1 ) ) : 0 );
export const tideL0 = ( tau ) => ( tau > 0 ? 1 + 0.02 * ( Math.exp( tau / 1.1 ) - 1 ) : 1 );
// slide of the whole body toward the nose after the tail lets go, metres
export const tideSlide = ( tau ) => ( tau > TAU_SLIDE ? HULL_LEN * ( 40 / 560 ) * ( Math.exp( ( tau - TAU_SLIDE ) / 0.6 ) - 1 ) : 0 );

// mapped axial distance from the tail, metres
export function stretchS( u, k, l0 ) {

	return HULL_LEN * l0 * ( k < 1e-4 ? u : ( Math.exp( k * u ) - 1 ) / k );

}

export const stretchLam = ( u, k, l0 ) => l0 * Math.exp( k * u );
export const crossScale = ( lam ) => Math.max( Math.pow( lam, - 0.75 ), MIN_SCALE );

// colour: d = distance of a part from the held tail ( mapped position plus slide ), metres. f dims, red reddens.
export function tideTint( d ) {

	const f = Math.exp( - Math.max( 0, d - 0.46 * HULL_LEN ) / ( 1.16 * HULL_LEN ) );
	const red = 1 - Math.exp( - Math.max( 0, d - HULL_LEN ) / ( 1.25 * HULL_LEN ) );
	return { f, red };

}

// frame fade: 1 until the last FADE_SECONDS before the end of the phase, then falls to 0
export function tideFade( tau ) {

	const x = Math.min( 1, Math.max( 0, ( tau - ( TAU_LOST - FADE_SECONDS ) ) / FADE_SECONDS ) );
	return ( 1 - x ) * ( 1 - x );

}

// Readouts. phase 'outside' ( the ship is whole: k = 0, l0 = 1 ), 'stretching', 'gone'.
// r and rH are Boyer-Lindquist radii in units of M. Also carries the shader uniforms ( slide, tailZ, noseZ ).
export function tideReadouts( phase, tau, r, rH ) {

	const live = phase !== 'outside';
	const t = live ? tau : 0;
	const k = live ? tideK( t ) : 0;
	const l0 = live ? tideL0( t ) : 1;
	const slide = live ? tideSlide( t ) : 0;
	const horizonValue = tidalGPerM( rH );
	return {
		phase, tau: t, k, l0, slide, tailZ: TAIL_Z, noseZ: NOSE_Z,
		stretchNose: l0 * Math.exp( k ),
		noseAheadM: stretchS( 1, k, l0 ),
		tideGPerM: live ? horizonValue * Math.exp( 2.1 * k ) * l0 : tidalGPerM( r ),
		toSingularityS: Math.max( 0, TAU_NOSE - t ),
	};

}
