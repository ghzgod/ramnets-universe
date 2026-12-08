// Node test for src/data/feed.js: node test/feed.mjs
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFeed, startFeed } from '../src/data/feed.js';
import { indexGraph } from '../src/data/galaxy.js';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const home = JSON.parse( readFileSync( resolve( root, 'public/data/home.json' ), 'utf8' ) );
const galaxy = indexGraph( JSON.parse( readFileSync( resolve( root, 'public/data/graph.json' ), 'utf8' ) ) );
let failed = 0;

function check( name, ok, detail = '' ) {

	console.log( ( ok ? 'PASS ' : 'FAIL ' ) + name + ( detail ? ': ' + detail : '' ) );
	if ( ! ok ) failed ++;

}

const now = Date.parse( '2026-12-08T04:00:00Z' );
const feed = buildFeed( home, galaxy, now );

check( 'non-empty', feed.length > 0, feed.length + ' items' );
check( 'max 40', feed.length <= 40 );
check( 'newest first', feed.every( ( it, i ) => i === 0 || feed[ i - 1 ].at >= it.at ) );
check( 'text <= 34', feed.every( ( it ) => it.text.length <= 34 ), feed.filter( ( it ) => it.text.length > 34 ).map( ( it ) => it.text ).join( ',' ) );
check( 'no undefined/NaN', feed.every( ( it ) => ! /undefined|NaN|null/.test( it.text ) ) );
check( 'tones valid', feed.every( ( it ) => [ 'info', 'new', 'warn' ].includes( it.tone ) ) );
check( 'no em dash', feed.every( ( it ) => ! it.text.includes( String.fromCharCode( 8212 ) ) ) );
check( 'no line has two ellipses', feed.every( ( it ) => ( it.text.match( /…/g ) || [] ).length <= 1 ) );
const repoKeys = feed.map( ( it ) => it.url ).filter( Boolean );
check( 'no repo appears twice', new Set( repoKeys ).size === repoKeys.length, repoKeys.length + ' urls' );
check( 'portfolio renamed', feed.some( ( it ) => it.text.startsWith( 'portfolio' ) ) && ! feed.some( ( it ) => it.text.includes( 'github.io' ) ) );
check( 'long name trimmed', buildFeed( { repos: [ { name: 'x'.repeat( 40 ), created: '2026-12-08T00:00:00Z', pushed: '2026-12-08T00:00:00Z' } ] }, null, now )[ 0 ].text.length <= 34 );
console.log( feed.slice( 0, 10 ).map( ( it ) => '  ' + it.text + ' [' + it.tone + ']' ).join( '\n' ) );

const realFetch = globalThis.fetch;
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

async function survive( name, response ) {

	let calls = 0;
	let updates = 0;
	let last = null;
	globalThis.fetch = async () => {

		calls ++;
		if ( response === 'throw' ) throw new Error( 'network down' );
		return response;

	};

	const handle = startFeed( { home, galaxy, intervalMs: 20, onUpdate: ( f ) => { updates ++; last = f; } } );
	await wait( 400 );
	handle.stop();
	const settled = calls;
	await wait( 100 );
	check( name + ': keeps items', updates >= 1 && last && last.length === feed.length + 0 || ( last && last.length > 0 ), updates + ' updates' );
	check( name + ': backs off', calls >= 2 && calls <= 6, calls + ' calls in 400 ms' );
	check( name + ': stop halts polling', calls === settled );

}

await survive( '403', { ok: false, status: 403, json: async () => ( {} ) } );
await survive( '429', { ok: false, status: 429, json: async () => ( {} ) } );
await survive( 'malformed', { ok: true, status: 200, json: async () => ( { not: 'an array' } ) } );
await survive( 'network error', 'throw' );

globalThis.fetch = async () => ( { ok: true, status: 200, json: async () => [
	{ type: 'PushEvent', created_at: new Date( Date.now() - 60000 ).toISOString(), repo: { name: 'Ramnet-Lab/live-repo' }, payload: {} },
	{ type: 'ForkEvent', created_at: new Date( Date.now() - 120000 ).toISOString(), repo: { name: 'a/b' }, payload: { forkee: { name: 'b' } } },
	null, { type: 'PushEvent' }
] } );
let merged = null;
const h = startFeed( { home, galaxy, intervalMs: 20, onUpdate: ( f ) => { merged = f; } } );
await wait( 150 );
h.stop();
check( 'live events merged', merged && merged.some( ( it ) => it.text === 'live-repo pushed' ) && merged.some( ( it ) => it.text === 'b aboard' ) );
check( 'merged sorted + quips last', merged.every( ( it, i ) => i === 0 || merged[ i - 1 ].at >= it.at ) && merged[ merged.length - 1 ].at === 0 );

globalThis.fetch = realFetch;
console.log( failed ? `\n${ failed } FAILED` : '\nALL PASS' );
process.exit( failed ? 1 : 0 );
