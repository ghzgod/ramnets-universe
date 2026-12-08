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

// ---- archetypes: what a repo is decides what its planet looks like
//
// The names are the surface strings World maps to BODY_KIND ( bodies.wgsl.js ). Each rule lists keywords: a word of three
// letters or fewer must equal a word of the text ( 'os', 'ui', 'gpt' ), a longer one is a prefix of a word of the
// description / topics, or anywhere inside the repo name ( the names are slugs: 'elkcert', 'bookbot', 'vLLMForge' ).
// A keyword with a space, dot or hyphen is looked up in the lower-cased field as written.

export const ARCHETYPES = [ 'terran', 'water', 'desert', 'haze', 'iceGiant', 'city', 'crystal', 'eyeball', 'barren', 'lava', 'ice', 'gas' ];

const RULES = {
	lava: [ 'forge', 'hell', 'fire', 'burn', 'exploit', 'pentest', 'penetration', 'attack', 'offensive', 'red team', 'malware', 'rust' ],
	city: [ 'hud', 'ui', 'dashboard', 'web', 'browser', 'network', 'server', 'infra', 'docker', 'unraid', 'store', 'status', 'frontend' ],
	haze: [ 'private', 'privacy', 'secret', 'ghost', 'stealth', 'encrypt', 'vpn', 'anonymous' ],
	desert: [ 'gold', 'mineral', 'prospect', 'mining', 'terrain', 'map', 'geo', 'horizon', 'claim' ],
	gas: [ 'exchange', 'market', 'trade', 'commodit', 'finance', 'stock', 'llm', 'model', 'orchestrat', 'vllm' ],
	crystal: [ 'data', 'science', 'elastic', 'search', 'index', 'knowledge', 'semantic', 'vector', 'embed', 'router' ],
	iceGiant: [ 'stream', 'pipeline', 'audio', 'voice', 'tts', 'sound', 'speech', 'flow' ],
	ice: [ 'cert', 'archive', 'docs', 'documentation', 'backup', 'cold' ],
	eyeball: [ 'prometheus', 'archon', 'os', 'kernel', 'agent' ],
	barren: [ 'robot', 'actuator', 'hardware', '3d', 'print', 'drive', 'motor', 'cad', 'qdd' ],
	water: [ 'bot', 'book', 'chat', 'gpt', 'assistant', 'voice-bot' ],
	terran: [ 'portfolio', 'homepage', 'github.io', 'home', 'site' ]
};

// the language is only a fallback: a weak vote for the kinds of world that language tends to build
const LANG_VOTE = {
	'Rust': [ 'lava' ], 'C': [ 'lava' ], 'C++': [ 'lava' ], 'Go': [ 'lava' ],
	'Python': [ 'water', 'crystal' ], 'JavaScript': [ 'city', 'gas' ], 'TypeScript': [ 'city', 'gas' ],
	'HTML': [ 'terran', 'city' ], 'CSS': [ 'city' ], 'PHP': [ 'city' ], 'Shell': [ 'barren' ], 'Jupyter Notebook': [ 'crystal' ]
};

const LANG_WEIGHT = 0.6; // below one keyword match in a description ( 1 )
const FIELD_WEIGHT = { name: 3, topics: 2, description: 1 };

function words( text ) {

	return String( text || '' ).replace( /([a-z0-9])([A-Z])/g, '$1 $2' ).replace( /([A-Z]+)([A-Z][a-z])/g, '$1 $2' ).toLowerCase().split( /[^a-z0-9+]+/ ).filter( Boolean );

}

function matches( kw, field, text, ws ) {

	if ( /[ .-]/.test( kw ) ) return text.includes( kw );
	if ( kw.length <= 3 ) return ws.includes( kw );
	if ( field === 'name' ) return text.includes( kw );
	return ws.some( ( w ) => w.startsWith( kw ) );

}

// score per archetype from the repo's name, topics and description ( keywords ), then the language ( fallback )
export function scoreArchetypes( repo ) {

	const fields = {
		name: String( repo.name || '' ),
		topics: ( repo.topics || [] ).join( ' ' ),
		description: String( repo.description || '' )
	};
	const score = {};

	for ( const a of ARCHETYPES ) score[ a ] = 0;

	for ( const field of Object.keys( fields ) ) {

		const lower = fields[ field ].toLowerCase();
		const ws = [ ...new Set( [ ...words( fields[ field ] ), ...lower.split( /[^a-z0-9+]+/ ).filter( Boolean ) ] ) ];

		for ( const a of ARCHETYPES ) {

			for ( const kw of RULES[ a ] ) if ( matches( kw, field, lower, ws ) ) score[ a ] += FIELD_WEIGHT[ field ];

		}

	}

	for ( const a of LANG_VOTE[ repo.language || repo.lang ] || [] ) score[ a ] += LANG_WEIGHT;
	return score;

}

function repoSeed( repo ) {

	return fnv1a( repo.full || repo.name || '' );

}

function circ( a, b ) {

	const d = Math.abs( a - b ) % 1;
	return Math.min( d, 1 - d );

}

// Archetype, palette position and ring of every body of a system. groups: [ repos of the planets, repos of the forks, ... ]
// ( each in system order ). Per group at most ceil( n / 12 ) of one archetype, and one terran in the whole system: repos
// take their best scoring archetype, the strongest matches first; a repo whose choices are full takes the least used one.
// Palette position: golden-ratio steps in system order, pushed apart again between bodies of one archetype.
export function planSystem( ...groups ) {

	let terran = 0;
	const ordinal = {}; // bodies of each archetype so far in the whole system: the variant a shader reads

	return groups.map( ( repos, g ) => {

		const n = repos.length;
		const cap = Math.max( 1, Math.ceil( n / ARCHETYPES.length ) );
		const used = {};
		for ( const a of ARCHETYPES ) used[ a ] = 0;
		const scores = repos.map( scoreArchetypes );
		const tie = repos.map( ( r ) => rand( repoSeed( r ), 11 ) );
		const open = ( a ) => used[ a ] < cap && ! ( a === 'terran' && terran >= 1 );
		const out = Array.from( { length: n }, () => null );
		const cands = [];

		repos.forEach( ( r, i ) => { for ( const a of ARCHETYPES ) if ( scores[ i ][ a ] > 0 ) cands.push( { i, a, v: scores[ i ][ a ] + 0.001 * tie[ i ] } ); } );
		cands.sort( ( x, y ) => y.v - x.v );

		for ( const c of cands ) {

			if ( out[ c.i ] !== null || ! open( c.a ) ) continue;
			out[ c.i ] = c.a;
			used[ c.a ] ++;
			if ( c.a === 'terran' ) terran ++;

		}

		// the rest: the least used open archetype, ties by their own score then a hash of the repo
		repos.forEach( ( r, i ) => {

			if ( out[ i ] !== null ) return;
			let best = null, bv = Infinity;
			ARCHETYPES.forEach( ( a, k ) => {

				if ( ! open( a ) ) return;
				const v = used[ a ] * 10 - scores[ i ][ a ] + ( ( rand( repoSeed( r ), 20 + k ) ) );
				if ( v < bv ) { bv = v; best = a; }

			} );
			out[ i ] = best || ARCHETYPES[ 0 ];
			used[ out[ i ] ] ++;
			if ( out[ i ] === 'terran' ) terran ++;

		} );

		// palette positions
		const hues = out.map( ( a, i ) => ( 0.12 + 0.37 * g + i * 0.6180339887 ) % 1 );
		const seen = {};

		out.forEach( ( a, i ) => {

			const prior = seen[ a ] || ( seen[ a ] = [] );
			let h = hues[ i ];

			if ( prior.length ) {

				let bestH = h, bestD = Math.min( ...prior.map( ( o ) => circ( h, o ) ) );

				for ( const d of [ 0.5, 0.25, 0.75 ] ) {

					const c = ( h + d ) % 1;
					const m = Math.min( ...prior.map( ( o ) => circ( c, o ) ) );
					if ( bestD < 0.3 && m > bestD ) { bestD = m; bestH = c; }

				}

				h = bestH;

			}

			prior.push( h );
			hues[ i ] = h;

		} );

		return out.map( ( a, i ) => ( { surface: a, hue: hues[ i ], variant: ordinal[ a ] = ( ordinal[ a ] ?? - 1 ) + 1 } ) );

	} );

}

// the single repo's best archetype with no system around it ( no uniqueness pass )
export function surfaceFor( repo ) {

	const sc = scoreArchetypes( repo );
	let best = 'barren', bv = 0;
	for ( const a of ARCHETYPES ) if ( sc[ a ] > bv ) { bv = sc[ a ]; best = a; }
	return best;

}

// ring flags ( bodies.wgsl.js ): bit 0 ring, bits 1..4 inner radius index, bits 5..8 outer radius index
const RINGED = { gas: true, iceGiant: true };

function ringFor( repo, surface, seed ) {

	if ( ! RINGED[ surface ] ) return null;
	const stars = repo.stars || repo.sg || 0;
	const forks = repo.forks || 0;
	if ( ! ( stars >= 1 || forks >= 1 || rand( seed, 8 ) < 1 / 3 ) ) return null;
	const i = Math.floor( rand( seed, 9 ) * 16 ), j = Math.floor( rand( seed, 10 ) * 16 );
	return { inner: 1.4 + 0.4 * i / 15, outer: 2.0 + 0.6 * j / 15, flags: 1 | ( i << 1 ) | ( j << 5 ) };

}

// count is the number of bodies of this kind (spreads the orbits); defaults match the live account.
// plan: { surface, hue } from planSystem(); without one the repo stands alone ( best archetype, hashed palette position ).
export function bodyParams( repo, index, kind, count, plan ) {

	const seed = repoSeed( repo );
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

	const surface = plan ? plan.surface : surfaceFor( repo );
	const ring = ringFor( repo, surface, seed );

	return {
		seed,
		surface,
		archetype: surface,
		radius,
		ring: !! ring,
		ringInner: ring ? ring.inner : 0,
		ringOuter: ring ? ring.outer : 0,
		flags: ( ring ? ring.flags : 0 ) | ( ( plan ? plan.variant : 0 ) << 9 ),
		reach: radius * ( ring ? ring.outer : 1 ), // the bound for the broad phase and the camera
		orbitRadius,
		orbitPhase: rand( seed, 3 ) * TAU,
		orbitTilt,
		hue: plan ? plan.hue : rand( seed, 4 ),
		variant: plan ? plan.variant : 0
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
