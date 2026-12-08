// Deterministic visual parameters derived from a repo. World units: black hole mass M = 1.

const TAU = Math.PI * 2;

export function fnv1a( str ) {

	let h = 0x811c9dc5;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 0x01000193 ) >>> 0;

	}

	return h >>> 0;

}

// Uniform [0, 1) value from a seed and a salt.
function rand( seed, salt ) {

	let h = ( seed ^ Math.imul( salt + 1, 0x9e3779b1 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 16 ), 0x85ebca6b ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 0xc2b2ae35 ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return h / 4294967296;

}

function clamp( v, lo, hi ) {

	return Math.min( hi, Math.max( lo, v ) );

}

const SURFACES = {
	'Python': 'ocean',
	'JavaScript': 'gas',
	'TypeScript': 'gas',
	'C': 'lava',
	'C++': 'lava',
	'Rust': 'lava',
	'Go': 'lava',
	'Jupyter Notebook': 'rocky',
	'HTML': 'rocky',
	'CSS': 'rocky'
};

export function surfaceFor( language, kind ) {

	if ( kind === 'fork' ) return 'ice';
	return SURFACES[ language ] || 'rocky';

}

// count is the number of bodies of this kind (spreads the orbits); defaults match the live account.
export function bodyParams( repo, index, kind, count ) {

	const seed = fnv1a( repo.full || repo.name || '' );
	const isFork = kind === 'fork';
	const n = count || 15;
	const t = n > 1 ? clamp( index / ( n - 1 ), 0, 1 ) : 0;

	const stars = repo.stars || 0;
	const sizeKB = repo.size || 0;
	const raw = 0.45 + 0.25 * Math.log10( 1 + stars ) + 0.15 * Math.min( 1, Math.log10( 1 + sizeKB ) / 5 );
	let radius;

	if ( isFork ) radius = 0.25 + 0.2 * clamp( ( raw - 0.45 ) / 1.15, 0, 1 );
	else radius = clamp( raw, 0.45, 1.6 );

	const jitter = ( rand( seed, 1 ) * 2 - 1 ) * 1.2;
	const orbitRadius = isFork ? 54 + 26 * t + jitter : 14 + 32 * t + jitter;

	let orbitTilt;

	if ( isFork ) {

		orbitTilt = ( rand( seed, 2 ) * 2 - 1 ) * 0.6;

	} else {

		orbitTilt = ( rand( seed, 2 ) * 2 - 1 ) * 0.35;

		if ( orbitRadius < 26 ) {

			// Inside the disk edge (r = 22) the body must clear the plane by 3+ units.
			const minTilt = Math.max( 0.18, orbitRadius < 22 ? Math.asin( Math.min( 1, 3.2 / orbitRadius ) ) : 0 );
			if ( Math.abs( orbitTilt ) < minTilt ) orbitTilt = ( orbitTilt < 0 ? - 1 : 1 ) * minTilt;

		}

	}

	return {
		seed,
		surface: surfaceFor( repo.language || repo.lang || null, kind ),
		radius,
		orbitRadius,
		orbitPhase: rand( seed, 3 ) * TAU,
		orbitTilt,
		hue: rand( seed, 4 )
	};

}

export function moonParams( branchName, i, planetRadius ) {

	const seed = fnv1a( String( branchName ) );

	return {
		seed,
		radius: planetRadius * ( 0.12 + 0.1 * rand( seed, 5 ) ),
		orbitRadius: planetRadius * ( 2.2 + 0.7 * i ),
		phase: rand( seed, 6 ) * TAU
	};

}
