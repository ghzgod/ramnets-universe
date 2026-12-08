// Snapshot of the Ramnet-Lab account and the live galaxy file.
// Usage: GH_TOKEN=... node tools/snapshot.mjs
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeGalaxyHome } from './galaxy-home.mjs';

const USER = 'Ramnet-Lab';
const GRAPH_URL = 'https://ramnet-lab.github.io/graph.json';
const OUT = join( dirname( fileURLToPath( import.meta.url ) ), '..', 'public', 'data' );
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

if ( ! TOKEN ) {

	console.error( 'snapshot: set GH_TOKEN or GITHUB_TOKEN' );
	process.exit( 1 );

}

const headers = ( accept ) => ( {
	'User-Agent': 'ramnets-universe-snapshot',
	'Authorization': 'Bearer ' + TOKEN,
	'Accept': accept || 'application/vnd.github+json',
	'X-GitHub-Api-Version': '2022-11-28'
} );

async function gh( path, accept, allow404 ) {

	const res = await fetch( 'https://api.github.com' + path, { headers: headers( accept ) } );
	if ( res.status === 404 && allow404 ) return null;
	if ( ! res.ok ) throw new Error( 'GitHub ' + res.status + ' for ' + path );
	return accept ? res.text() : res.json();

}

function cleanReadme( raw ) {

	let t = raw;
	t = t.replace( /```[\s\S]*?```/g, ' ' );
	t = t.replace( /~~~[\s\S]*?~~~/g, ' ' );
	t = t.replace( /<!--[\s\S]*?-->/g, ' ' );
	t = t.replace( /!\[[^\]]*\]\([^)]*\)/g, ' ' );
	t = t.replace( /!\[[^\]]*\]\[[^\]]*\]/g, ' ' );
	t = t.replace( /\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ' );
	t = t.replace( /<[^>]+>/g, ' ' );
	t = t.replace( /\[([^\]]*)\]\([^)]*\)/g, '$1' );
	t = t.replace( /\[([^\]]*)\]\[[^\]]*\]/g, '$1' );
	t = t.replace( /^\s*\[[^\]]+\]:\s+\S+.*$/gm, ' ' );
	t = t.replace( /^\s{0,3}#{1,6}\s*/gm, '' );
	t = t.replace( /^\s*[-*+]\s+/gm, '' );
	t = t.replace( /^\s*>\s?/gm, '' );
	t = t.replace( /^[-=*_]{3,}\s*$/gm, ' ' );
	t = t.replace( /[*_`~]{1,3}/g, '' );
	t = t.replace( /https?:\/\/\S+/g, '' );
	t = t.replace( /\s+/g, ' ' ).trim();
	if ( ! t ) return null;
	if ( t.length <= 600 ) return t;
	let cut = t.slice( 0, 600 );
	const sp = cut.lastIndexOf( ' ' );
	if ( sp > 0 && t[ 600 ] !== ' ' ) cut = cut.slice( 0, sp );
	return cut.trim();

}

async function atomicWrite( file, text ) {

	const tmp = file + '.tmp';
	await writeFile( tmp, text );
	await rename( tmp, file );

}

async function main() {

	await mkdir( OUT, { recursive: true } );

	const p = await gh( '/users/' + USER );
	const account = {
		login: p.login,
		name: p.name,
		avatar: p.avatar_url,
		bio: p.bio,
		followers: p.followers,
		following: p.following,
		publicRepos: p.public_repos,
		url: p.html_url
	};

	const list = await gh( '/users/' + USER + '/repos?per_page=100&type=owner' );
	const repos = [];

	for ( const r of list ) {

		const full = r.full_name;
		const [ branches, langs, readme, detail ] = await Promise.all( [
			gh( '/repos/' + full + '/branches?per_page=100' ),
			gh( '/repos/' + full + '/languages' ),
			gh( '/repos/' + full + '/readme', 'application/vnd.github.raw', true ),
			r.fork ? gh( '/repos/' + full ) : null
		] );

		repos.push( {
			name: r.name,
			full,
			url: r.html_url,
			homepage: r.homepage || null,
			description: r.description || null,
			language: r.language || null,
			languages: Object.entries( langs ).sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).slice( 0, 3 ).map( ( e ) => e[ 0 ] ),
			topics: r.topics || [],
			stars: r.stargazers_count,
			forks: r.forks_count,
			watchers: r.watchers_count,
			size: r.size,
			fork: !! r.fork,
			parent: detail && detail.parent ? detail.parent.full_name : null,
			created: r.created_at,
			updated: r.updated_at,
			pushed: r.pushed_at,
			defaultBranch: r.default_branch,
			branches: branches.map( ( b ) => b.name ).slice( 0, 12 ),
			readme: readme ? cleanReadme( readme ) : null
		} );

	}

	repos.sort( ( a, b ) => new Date( b.pushed ) - new Date( a.pushed ) );

	const home = { built: new Date().toISOString(), account, repos };
	await atomicWrite( join( OUT, 'home.json' ), JSON.stringify( home, ( k, v ) => ( typeof v === 'string' ? v.replace( /\s*\u2014\s*/g, ', ' ) : v ), '\t' ) + '\n' );

	const res = await fetch( GRAPH_URL, { headers: { 'User-Agent': 'ramnets-universe-snapshot' } } );
	if ( ! res.ok ) throw new Error( 'graph.json ' + res.status );
	const text = await res.text();
	const graph = JSON.parse( text );
	await atomicWrite( join( OUT, 'graph.json' ), text );
	await writeGalaxyHome( graph, join( OUT, 'galaxy-home.json' ) );

	const forks = repos.filter( ( r ) => r.fork ).length;
	console.log( 'snapshot: ' + repos.length + ' repos (' + ( repos.length - forks ) + ' own, ' + forks + ' forks), graph ' + ( text.length / 1e6 ).toFixed( 1 ) + ' MB' );

}

main().catch( ( e ) => {

	console.error( 'snapshot failed: ' + e.message );
	process.exit( 1 );

} );
