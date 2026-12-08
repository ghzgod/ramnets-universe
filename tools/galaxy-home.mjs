// The boot slice of the galaxy: the root account, the accounts it follows that exist in the graph, and the repos those
// accounts list. Written next to graph.json as galaxy-home.json so the page loads a few tens of KB at boot and the
// full graph only when something needs it (src/data/galaxy.js indexSlice).
// Usage: node tools/galaxy-home.mjs [graph.json] [out.json]   (defaults: public/data/graph.json -> public/data/galaxy-home.json)
import { readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_WORMHOLES = 8;
const MAX_UNCHARTED = 4;

export function buildGalaxyHome( graph ) {

	const all = graph.accounts || {};
	const allRepos = graph.repos || {};
	const root = all[ graph.root ];
	if ( ! root ) throw new Error( 'graph has no root account ' + graph.root );

	// wormholes and uncharted, exactly as galaxy.js system() computes them from the full graph
	const links = ( a ) => {

		const follows = a.follows || [];
		const known = follows.filter( ( l ) => all[ l ] );
		known.sort( ( x, y ) => ( all[ y ].fw || 0 ) - ( all[ x ].fw || 0 ) );
		return { wh: known.slice( 0, MAX_WORMHOLES ), un: follows.filter( ( l ) => ! all[ l ] ).slice( 0, MAX_UNCHARTED ) };

	};

	const accounts = {};
	const repos = {};
	const logins = [ graph.root, ...( root.follows || [] ).filter( ( l ) => all[ l ] && l !== graph.root ) ];

	for ( const login of logins ) {

		const a = { ...all[ login ], ...links( all[ login ] ) };
		if ( login !== graph.root ) delete a.follows; // only the root's follow list is read in full; the others answer from wh and un
		accounts[ login ] = a;

		for ( const full of [ ...( a.top || [] ), ...( a.own || [] ) ] ) if ( allRepos[ full ] ) repos[ full ] = allRepos[ full ];

	}

	return { root: graph.root, built: graph.built, totals: { systems: Object.keys( all ).length }, accounts, repos };

}

export async function writeGalaxyHome( graph, outFile ) {

	const tmp = outFile + '.tmp';
	await writeFile( tmp, JSON.stringify( buildGalaxyHome( graph ) ) + '\n' );
	await rename( tmp, outFile );

}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === process.argv[ 1 ] ) {

	const data = join( dirname( fileURLToPath( import.meta.url ) ), '..', 'public', 'data' );
	const src = process.argv[ 2 ] || join( data, 'graph.json' );
	const out = process.argv[ 3 ] || join( data, 'galaxy-home.json' );
	const graph = JSON.parse( await readFile( src, 'utf8' ) );
	await writeGalaxyHome( graph, out );
	const slice = buildGalaxyHome( graph );
	console.log( 'galaxy-home: ' + Object.keys( slice.accounts ).length + ' accounts, ' + Object.keys( slice.repos ).length + ' repos, ' + slice.totals.systems + ' systems total -> ' + out );

}
