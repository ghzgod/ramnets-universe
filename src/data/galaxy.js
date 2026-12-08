// Galaxy of accounts: the bundled snapshot ( the daily data workflow trims the live graph.json to about a fifth of
// its size ), with the live graph.json as the fallback.

const LIVE_URL = 'https://ramnet-lab.github.io/graph.json';
const SNAPSHOT_URL = './data/graph.json';
const HOME_URL = './data/galaxy-home.json';
const SYSTEMS_KEY = 'ru-systems';
const MAX_WORMHOLES = 8;
const MAX_UNCHARTED = 4;

async function fetchJson( url, timeoutMs ) {

	const ctl = new AbortController();
	const timer = setTimeout( () => ctl.abort(), timeoutMs );

	try {

		const res = await fetch( url, { signal: ctl.signal } );
		if ( ! res.ok ) throw new Error( 'HTTP ' + res.status + ' for ' + url );
		return await res.json();

	} finally {

		clearTimeout( timer );

	}

}

function stubRepo( full ) {

	const parts = full.split( '/' );
	return { n: parts[ 1 ] || full, full, sg: 0, lang: null, d: '', owner: parts[ 0 ], db: 'main', url: 'https://github.com/' + full, by: [], b: [], nb: 0 };

}

// Pure indexing step, shared by loadGalaxy and the node test.
// A home slice ( public/data/galaxy-home.json, tools/galaxy-home.mjs ) carries `wh` ( the account's wormholes, sorted, known
// in the FULL graph ) and `un` ( its first uncharted follows ) on every account, because the follows of its follows are not
// in the slice. system() answers from those until galaxy.ensureFull() has merged the whole graph in.
export function indexGraph( json ) {

	const accounts = new Map( Object.entries( json.accounts || {} ) );
	const repos = new Map( Object.entries( json.repos || {} ) );
	const communities = new Map();

	for ( const a of accounts.values() ) {

		if ( a.c === undefined || a.c === null ) continue;
		communities.set( a.c, ( communities.get( a.c ) || 0 ) + 1 );

	}

	function planet( full, starred ) {

		const r = repos.get( full ) || stubRepo( full );
		return { ...r, starred, moons: ( r.b || [] ).slice() };

	}

	function system( login ) {

		const account = accounts.get( login );
		if ( ! account ) return null;

		const seen = new Set();
		const planets = [];

		for ( const full of account.top || [] ) {

			if ( seen.has( full ) ) continue;
			seen.add( full );
			planets.push( planet( full, true ) );

		}

		for ( const full of account.own || [] ) {

			if ( seen.has( full ) ) continue;
			seen.add( full );
			planets.push( planet( full, false ) );

		}

		if ( ! g.full && account.wh ) return { account, planets, wormholes: account.wh.slice( 0, MAX_WORMHOLES ), uncharted: ( account.un || [] ).slice( 0, MAX_UNCHARTED ) };

		const follows = account.follows || [];
		const known = follows.filter( ( l ) => accounts.has( l ) );
		known.sort( ( a, b ) => ( accounts.get( b ).fw || 0 ) - ( accounts.get( a ).fw || 0 ) );

		return {
			account,
			planets,
			wormholes: known.slice( 0, MAX_WORMHOLES ),
			uncharted: follows.filter( ( l ) => ! accounts.has( l ) ).slice( 0, MAX_UNCHARTED )
		};

	}

	function search( q ) {

		const needle = String( q || '' ).trim().toLowerCase();
		if ( ! needle ) return [];

		const out = [];
		const logins = [];
		const rest = [];

		for ( const a of accounts.values() ) {

			if ( a.login.toLowerCase().includes( needle ) ) logins.push( a );
			else if ( a.name && a.name.toLowerCase().includes( needle ) ) rest.push( a );

		}

		for ( const a of logins ) out.push( { type: 'account', login: a.login, name: a.name } );
		for ( const a of rest ) out.push( { type: 'account', login: a.login, name: a.name } );

		if ( out.length < 20 ) {

			for ( const full of repos.keys() ) {

				if ( full.toLowerCase().includes( needle ) ) out.push( { type: 'repo', full, owner: repos.get( full ).owner } );
				if ( out.length >= 20 ) break;

			}

		}

		return out.slice( 0, 20 );

	}

	const g = { root: json.root, built: json.built, accounts, repos, communities, system, search, full: true, total: accounts.size, ensureFull: () => Promise.resolve( g ), onFull: () => {} };
	return g;

}

function communitiesOf( accounts ) {

	const out = new Map();

	for ( const a of accounts.values() ) {

		if ( a.c === undefined || a.c === null ) continue;
		out.set( a.c, ( out.get( a.c ) || 0 ) + 1 );

	}

	return out;

}

// The count the chart announces while it loads: the last live count this browser saw, else the slice's own total.
export function knownSystems( g ) {

	let n = 0;
	try { n = Number( localStorage.getItem( SYSTEMS_KEY ) ) || 0; } catch { /* storage blocked */ }
	return n > 0 ? n : g.total;

}

// The small boot slice as a galaxy with the same interface as indexGraph; full is false until ensureFull() resolves.
export function indexSlice( slice ) {

	const g = indexGraph( { root: slice.root, built: slice.built, accounts: slice.accounts, repos: slice.repos } );
	const sliceAccounts = new Set( g.accounts.keys() );
	const sliceRepos = new Set( g.repos.keys() );
	const listeners = [];
	let pending = null;

	g.full = false;
	g.total = ( slice.totals && slice.totals.systems ) || g.accounts.size;
	g.onFull = ( cb ) => { if ( g.full ) cb(); else listeners.push( cb ); };
	g.ensureFull = () => {

		if ( g.full ) return Promise.resolve( g );
		if ( pending ) return pending;
		pending = ( async () => {

			let json;
			let source = 'snapshot';

			try { json = await fetchJson( SNAPSHOT_URL, 20000 ); } catch { json = await fetchJson( LIVE_URL, 20000 ); source = 'live'; }

			// merge in place, in the full graph's order; systems added since boot ( registerSystem ) stay
			const extraA = [ ...g.accounts ].filter( ( [ l ] ) => ! sliceAccounts.has( l ) && ! ( l in json.accounts ) );
			const extraR = [ ...g.repos ].filter( ( [ f ] ) => ! sliceRepos.has( f ) && ! ( f in json.repos ) );
			g.accounts.clear();
			g.repos.clear();
			for ( const [ l, a ] of Object.entries( json.accounts || {} ) ) g.accounts.set( l, a );
			for ( const [ f, r ] of Object.entries( json.repos || {} ) ) g.repos.set( f, r );
			for ( const [ l, a ] of extraA ) g.accounts.set( l, a );
			for ( const [ f, r ] of extraR ) g.repos.set( f, r );
			g.communities.clear();
			for ( const [ c, n ] of communitiesOf( g.accounts ) ) g.communities.set( c, n );
			g.built = json.built || g.built;
			g.source = source;
			g.total = g.accounts.size;
			g.full = true;
			try { localStorage.setItem( SYSTEMS_KEY, String( g.total ) ); } catch { /* storage blocked */ }
			for ( const cb of listeners.splice( 0 ) ) { try { cb(); } catch { /* a listener must not break the others */ } }
			return g;

		} )();
		pending.catch( () => { pending = null; } ); // a failed load can be tried again
		return pending;

	};

	return g;

}

export async function loadGalaxy() {

	// the home slice, a few tens of KB; the full graph waits for ensureFull()
	try {

		const g = indexSlice( await fetchJson( HOME_URL, 12000 ) );
		g.source = 'slice';
		return g;

	} catch { /* no slice on this deploy: load the whole graph as before */ }

	let json;
	let source = 'snapshot';

	try {

		json = await fetchJson( SNAPSHOT_URL, 12000 );

	} catch {

		json = await fetchJson( LIVE_URL, 12000 );
		source = 'live';

	}

	const g = indexGraph( json );
	g.source = source;
	return g;

}

function rateError( res, code, message ) {

	const err = new Error( message );
	err.code = code;

	if ( code === 'rate_limited' ) {

		const reset = Number( res.headers.get( 'X-RateLimit-Reset' ) );
		const retry = Number( res.headers.get( 'Retry-After' ) );
		err.resetAt = reset ? new Date( reset * 1000 ) : retry ? new Date( Date.now() + retry * 1000 ) : null;

	}

	return err;

}

async function ghGet( url ) {

	const res = await fetch( url, { headers: { 'Accept': 'application/vnd.github+json' } } );
	if ( res.status === 403 || res.status === 429 ) throw rateError( res, 'rate_limited', 'GitHub rate limit reached' );
	if ( res.status === 404 ) throw rateError( res, 'not_found', 'Account not found' );
	if ( ! res.ok ) throw new Error( 'GitHub ' + res.status );
	return res.json();

}

export async function loadUncharted( login ) {

	const name = encodeURIComponent( login );
	const user = await ghGet( 'https://api.github.com/users/' + name );
	const list = await ghGet( 'https://api.github.com/users/' + name + '/repos?sort=pushed&per_page=10' );

	const account = {
		login: user.login,
		name: user.name,
		bio: user.bio || '',
		av: user.avatar_url,
		fw: user.followers,
		fg: user.following,
		rp: user.public_repos,
		org: user.type === 'Organization',
		follows: [],
		top: [],
		own: list.map( ( r ) => r.full_name ),
		depth: null,
		c: null
	};

	const planets = list.map( ( r ) => ( {
		n: r.name,
		full: r.full_name,
		sg: r.stargazers_count,
		lang: r.language || null,
		d: r.description || '',
		owner: r.owner.login,
		db: r.default_branch,
		url: r.html_url,
		by: [],
		b: [ r.default_branch ],
		nb: 1,
		starred: false,
		moons: [ r.default_branch ]
	} ) );

	return { account, planets, wormholes: [], uncharted: [] };

}

// Adds a loadUncharted() result to a loaded galaxy so galaxy.system( login ) answers for it
export function registerSystem( galaxy, sys ) {

	const a = sys.account;
	galaxy.accounts.set( a.login, a );

	for ( const p of sys.planets ) {

		const repo = { ...p };
		delete repo.starred;
		delete repo.moons;
		galaxy.repos.set( p.full, repo );

	}

	return galaxy.system( a.login );

}

// the plain sentence for a rate-limited answer; the reset time is local, from the response headers
export function rateLimitMessage( err ) {

	const at = err && err.resetAt instanceof Date && ! isNaN( err.resetAt ) ? err.resetAt : null;
	if ( ! at ) return "GitHub's hourly limit is reached. Try this system again later.";
	return "GitHub's hourly limit is reached. Try this system again after " + at.toLocaleTimeString( [], { hour: 'numeric', minute: '2-digit' } ) + '.';

}
