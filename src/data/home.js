// Home account: bundled snapshot, refreshed by one unauthenticated live call.
import { withSpecial } from './special.js';

const LIVE_URL = 'https://api.github.com/users/Ramnet-Lab/repos?per_page=100&type=owner&sort=pushed';

async function fetchJson( url, timeoutMs ) {

	const ctl = new AbortController();
	const timer = setTimeout( () => ctl.abort(), timeoutMs );

	try {

		const res = await fetch( url, { signal: ctl.signal, headers: { 'Accept': 'application/vnd.github+json' } } );
		if ( ! res.ok ) throw new Error( 'HTTP ' + res.status );
		return await res.json();

	} finally {

		clearTimeout( timer );

	}

}

export async function loadHome() {

	const snap = await fetchJson( './data/home.json', 12000 );
	const byFull = new Map( snap.repos.map( ( r ) => [ r.full, { ...r } ] ) );
	let live = false;

	try {

		const list = await fetchJson( LIVE_URL, 6000 );

		for ( const r of list ) {

			const known = byFull.get( r.full_name );

			if ( known ) {

				known.stars = r.stargazers_count;
				known.updated = r.updated_at;
				known.pushed = r.pushed_at;
				known.description = r.description || null;

			} else {

				byFull.set( r.full_name, {
					name: r.name,
					full: r.full_name,
					url: r.html_url,
					homepage: r.homepage || null,
					description: r.description || null,
					language: r.language || null,
					languages: r.language ? [ r.language ] : [],
					topics: r.topics || [],
					stars: r.stargazers_count,
					forks: r.forks_count,
					watchers: r.watchers_count,
					size: r.size,
					fork: !! r.fork,
					parent: null,
					created: r.created_at,
					updated: r.updated_at,
					pushed: r.pushed_at,
					defaultBranch: r.default_branch,
					branches: [ r.default_branch ],
					readme: null
				} );

			}

		}

		live = true;

	} catch {

		live = false;

	}

	const repos = [ ...byFull.values() ];
	repos.sort( ( a, b ) => new Date( b.pushed ) - new Date( a.pushed ) );
	for ( const r of repos ) r.kind = r.fork ? 'fork' : 'planet';

	return { account: snap.account, repos: withSpecial( repos ), built: snap.built, live };

}
