// Orbital bodies for navigation: mass, sphere of influence and where a planet is at a given time.
// Pure functions and plain data only, so the prediction worker and the main thread share them.
// Units: G = c = M = 1 ( lengths and times in M ).

export const TAU = Math.PI * 2;
export const MASS_LO = 2e-5; // planet mass in M, a repo with no stars
export const MASS_HI = 2e-4; // and one with STARS_HI stars
const STARS_HI = 1000;
const LOG_HI = Math.log10( 1 + STARS_HI );

// The sphere of influence is a ( m / M )^( 2 / 5 ) which for these masses is smaller than the planet
// itself, so the frame the ship works in uses at least SOI_FLOOR_RADII planet radii.
export const SOI_FLOOR_RADII = 5;

const clamp01 = ( x ) => Math.min( Math.max( x, 0 ), 1 );

// planet mass from repo stars: log-spaced from MASS_LO ( 0 stars ) to MASS_HI ( 1000 stars or more )
export function bodyMass( stars ) {

	return MASS_LO * Math.pow( MASS_HI / MASS_LO, clamp01( Math.log10( 1 + Math.max( stars || 0, 0 ) ) / LOG_HI ) );

}

// Laplace sphere of influence of a body of mass m on a circular orbit of radius a about mass M
export function soiRadius( a, m, M = 1 ) {

	return a * Math.pow( m / M, 0.4 );

}

// the frame radius actually used: the formula, but never inside the body's own neighbourhood
// Up to FLOOR_FULL_R the floor is 5 radii; a giant gets 2.5 more per extra radius ( 5 radii of a gas giant would swallow its neighbours' orbits )
export const FLOOR_FULL_R = 1.5;
export function frameRadius( soi, radius ) {

	const floor = radius <= FLOOR_FULL_R ? SOI_FLOOR_RADII * radius : SOI_FLOOR_RADII * FLOOR_FULL_R + 0.5 * SOI_FLOOR_RADII * ( radius - FLOOR_FULL_R );
	return Math.max( soi, floor );

}

// Kerr circular-orbit rate, the one the world's bodies follow
export function orbitOmega( r, spin ) {

	return 1 / ( Math.pow( r, 1.5 ) + spin );

}

// world position of a body on its inclined circular orbit at time T ( written into out[ 0..2 ] )
export function orbitPosition( r, phase, tilt, omega, T, out ) {

	const th = phase + omega * T;
	const x = r * Math.cos( th ), zp = - r * Math.sin( th );
	out[ 0 ] = x;
	out[ 1 ] = - Math.sin( tilt ) * zp;
	out[ 2 ] = Math.cos( tilt ) * zp;
	return out;

}

// the same orbit's velocity ( d position / d T )
export function orbitVelocity( r, phase, tilt, omega, T, out ) {

	const th = phase + omega * T;
	const dx = - r * Math.sin( th ) * omega, dzp = - r * Math.cos( th ) * omega;
	out[ 0 ] = dx;
	out[ 1 ] = - Math.sin( tilt ) * dzp;
	out[ 2 ] = Math.cos( tilt ) * dzp;
	return out;

}

// the navigation model of a world: one descriptor per planet and fork, plain data ( postMessage safe )
export function buildNavModel( world, spin ) {

	const bodies = [];
	for ( const b of world.bodies ) {

		if ( b.kind !== 'planet' && b.kind !== 'fork' ) continue;
		const p = b.params;
		const mass = bodyMass( b.repo && b.repo.stars );
		const soi = soiRadius( p.orbitRadius, mass );
		bodies.push( {
			index: b.index,
			name: b.repo && b.repo.name ? b.repo.name : 'planet',
			r: p.orbitRadius,
			phase: p.orbitPhase,
			tilt: p.orbitTilt,
			omega: orbitOmega( p.orbitRadius, spin ),
			mass,
			radius: b.radius,
			soi,
			frame: Math.min( frameRadius( soi, b.radius ), p.frameCap ?? Infinity ) // a body hugging the hole ( data/special.js ) keeps a frame that stays off the horizon
		} );

	}

	return { spin, bodies };

}
