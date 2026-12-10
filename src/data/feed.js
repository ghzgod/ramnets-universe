// Automatic feed for the cockpit screen (Tars). Everything is derived from real fields: the bundled
// home snapshot, the galaxy graph, and the public GitHub events of the account. Nothing is invented,
// apart from at most two static quips at the end.

const MAX_ITEMS = 40;
const MAX_TEXT = 34;
const MAX_NAME = 18;
const HOUR = 3600000;
const DAY = 86400000;
const QUIPS = [ 'humor holding at 75%', 'slingshot math: plenty' ];

function fit( text ) {

	const t = String( text ).replace( /\s+/g, ' ' ).trim();
	return t.length <= MAX_TEXT ? t : t.slice( 0, MAX_TEXT - 1 ).trimEnd() + '…';

}

// One truncation rule: the repo name is cut to 18 chars with a single ellipsis; the suffix is never cut.
function shortName( name ) {

	const n = String( name ) === 'ramnet-lab.github.io' ? 'portfolio' : String( name );
	return n.length <= MAX_NAME ? n : n.slice( 0, MAX_NAME - 1 ).trimEnd() + '…';

}

function named( name, suffix ) {

	return shortName( name ) + suffix;

}

function time( s ) {

	const t = Date.parse( s );
	return Number.isFinite( t ) ? t : null;

}

function snapshotItems( home, galaxy, now ) {

	const out = [];
	const repos = ( home && home.repos ) || [];

	// One item per repo, by priority: new world (created within 7 d) > pushed (within 7 d) > quiet (7 to 60 d).
	for ( const r of repos ) {

		if ( ! r || ! r.name ) continue;
		const created = time( r.created );
		const pushed = time( r.pushed );
		const key = r.full || r.name;

		if ( created !== null && created <= now && now - created < 7 * DAY ) {

			out.push( r.fork
				? { text: named( r.name, ' aboard' ), tone: 'new', at: created, url: r.url, _repo: key, _rank: 3 }
				: { text: named( r.name, ': new world' ), tone: 'new', at: created, url: r.url, _repo: key, _rank: 3 } );

		} else if ( pushed !== null && pushed <= now && ! r.fork && now - pushed < 7 * DAY ) {

			out.push( { text: named( r.name, ' pushed' ), tone: 'info', at: pushed, url: r.url, _repo: key, _rank: 2 } );

		} else if ( pushed !== null && pushed <= now && ! r.fork ) {

			const days = Math.floor( ( now - pushed ) / DAY );
			if ( days >= 7 && days <= 60 ) out.push( { text: named( r.name, ' quiet ' + days + 'd' ), tone: 'warn', at: pushed, url: r.url, _repo: key, _rank: 1 } );

		}

	}

	const following = home && home.account && home.account.following;
	const built = time( home && home.built );
	if ( Number.isFinite( following ) && following > 0 ) {

		out.push( { text: following + ' systems followed', tone: 'info', at: built !== null && built <= now ? built : now } );

	}

	// What followed accounts shipped: only when the graph carries a push time for their repos.
	const accounts = galaxy && galaxy.accounts;
	const root = accounts && accounts.get && accounts.get( galaxy.root );
	if ( root && galaxy.repos ) {

		for ( const login of root.follows || [] ) {

			const acc = accounts.get( login );
			let best = null;
			for ( const full of ( acc && acc.own ) || [] ) {

				const repo = galaxy.repos.get( full );
				const t = repo && time( repo.pushed );
				if ( t !== null && t !== undefined && t <= now && ( ! best || t > best.at ) ) best = { at: t, repo };

			}

			if ( best && now - best.at < 14 * DAY ) {

				out.push( { text: fit( login + ' shipped ' + best.repo.n ), tone: 'new', at: best.at, url: best.repo.url, _repo: best.repo.full, _rank: 3 } );

			}

		}

	}

	return out;

}

function assemble( items, now ) {

	const seen = new Map();
	for ( const it of items ) {

		if ( ! it || typeof it.text !== 'string' || ! Number.isFinite( it.at ) || it.at > now ) continue;
		const key = it._repo ? 'r:' + String( it._repo ).toLowerCase() : 't:' + it.text;
		const prev = seen.get( key );
		const rank = it._rank || 0;
		if ( ! prev || rank > ( prev._rank || 0 ) || ( rank === ( prev._rank || 0 ) && it.at > prev.at ) ) seen.set( key, it );

	}

	const list = [ ...seen.values() ].sort( ( a, b ) => b.at - a.at ).slice( 0, MAX_ITEMS - QUIPS.length )
		.map( ( it ) => ( { text: it.text, tone: it.tone, at: it.at, ...( it.url ? { url: it.url } : {} ) } ) );
	for ( const q of QUIPS ) list.push( { text: q, tone: 'info', at: 0 } );
	return list;

}

export function buildFeed( home, galaxy, now = Date.now() ) {

	return assemble( snapshotItems( home, galaxy, now ), now );

}

function eventItems( events ) {

	const out = [];
	if ( ! Array.isArray( events ) ) return out;

	for ( const e of events ) {

		try {

			const at = time( e.created_at );
			const full = e.repo && e.repo.name;
			if ( at === null || ! full ) continue;
			const name = String( full ).split( '/' ).pop();
			const url = 'https://github.com/' + full;
			const p = e.payload || {};

			if ( e.type === 'PushEvent' ) out.push( { text: named( name, ' pushed' ), tone: 'info', at, url, _repo: full, _rank: 2 } );
			else if ( e.type === 'CreateEvent' && p.ref_type === 'repository' ) out.push( { text: named( name, ': new world' ), tone: 'new', at, url, _repo: full, _rank: 3 } );
			else if ( e.type === 'CreateEvent' && p.ref_type === 'branch' ) out.push( { text: named( name, ': new moon' ), tone: 'new', at, url, _repo: full, _rank: 3 } );
			else if ( e.type === 'ForkEvent' ) {

				const fork = ( p.forkee && p.forkee.name ) || name;
				out.push( { text: named( fork, ' aboard' ), tone: 'new', at, url: ( p.forkee && p.forkee.html_url ) || url, _repo: p.forkee && p.forkee.full_name, _rank: 3 } );

			} else if ( e.type === 'WatchEvent' ) out.push( { text: named( name, ' tracked' ), tone: 'info', at, url, _repo: full, _rank: 1 } );
			else if ( e.type === 'ReleaseEvent' ) {

				const tag = p.release && p.release.tag_name;
				out.push( { text: named( name, tag ? ' ' + String( tag ).slice( 0, 8 ) : ' released' ), tone: 'new', at, url, _repo: full, _rank: 3 } );

			}

		} catch { /* skip a malformed event */ }

	}

	return out;

}

export function startFeed( { home, galaxy, onUpdate, onPoll, intervalMs = 300000, login = 'Ramnet-Lab' } = {} ) {

	const MAX_BACKOFF = HOUR;
	let live = [];
	let delay = intervalMs;
	let timer = null;
	let ticker = null;
	let stopped = false;
	let lastPoll = Date.now();

	function emit() {

		const now = Date.now();
		const base = snapshotItems( home, galaxy, now );
		try {

			if ( typeof onUpdate === 'function' ) onUpdate( assemble( base.concat( live ), now ) );

		} catch { /* a consumer error never stops the feed */ }

	}

	async function poll() {

		timer = null;
		if ( stopped ) return;

		try {

			const res = await globalThis.fetch( 'https://api.github.com/users/' + encodeURIComponent( login ) + '/events/public?per_page=30', { headers: { Accept: 'application/vnd.github+json' } } );
			if ( ! res.ok ) throw new Error( 'HTTP ' + res.status );
			const json = await res.json();
			if ( ! Array.isArray( json ) ) throw new Error( 'bad payload' );
			live = eventItems( json );
			delay = intervalMs;
			lastPoll = Date.now();
			if ( ! stopped ) emit();

		} catch {

			delay = Math.min( MAX_BACKOFF, delay * 2 );

		}

		if ( ! stopped ) timer = setTimeout( poll, delay );

	}

	emit();
	timer = setTimeout( poll, intervalMs );
	ticker = setInterval( () => {

		try {

			if ( typeof onPoll === 'function' ) onPoll( Math.floor( ( Date.now() - lastPoll ) / 1000 ) );

		} catch { /* ignore */ }

	}, 1000 );

	return {

		stop() {

			stopped = true;
			if ( timer ) clearTimeout( timer );
			if ( ticker ) clearInterval( ticker );
			timer = ticker = null;

		}

	};

}
