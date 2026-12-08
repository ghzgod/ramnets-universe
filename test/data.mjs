// Data layer checks, plain node. Run: node test/data.mjs
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bodyParams, moonParams } from '../src/data/seed.js';
import { indexGraph } from '../src/data/galaxy.js';

const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const home = JSON.parse( await readFile( join( root, 'public/data/home.json' ), 'utf8' ) );
const graph = JSON.parse( await readFile( join( root, 'public/data/graph.json' ), 'utf8' ) );

let failed = 0;

function check( name, ok, extra ) {

	if ( ! ok ) failed ++;
	console.log( ( ok ? 'PASS ' : 'FAIL ' ) + name + ( extra ? ' (' + extra + ')' : '' ) );

}

const repos = home.repos;
const forks = repos.filter( ( r ) => r.fork );
const planets = repos.filter( ( r ) => ! r.fork );

check( 'home repo count is 30', repos.length === 30, String( repos.length ) );
check( 'planets + forks = total', planets.length + forks.length === repos.length, planets.length + ' + ' + forks.length );
check( 'sorted by pushed desc', repos.every( ( r, i ) => i === 0 || new Date( repos[ i - 1 ].pushed ) >= new Date( r.pushed ) ) );

const pp = planets.map( ( r, i ) => bodyParams( r, i, 'planet', planets.length ) );
const fp = forks.map( ( r, i ) => bodyParams( r, i, 'fork', forks.length ) );

check( 'planet orbitRadius in [12, 48]', pp.every( ( p ) => p.orbitRadius >= 12 && p.orbitRadius <= 48 ) );
check( 'fork orbitRadius in [52, 82]', fp.every( ( p ) => p.orbitRadius >= 52 && p.orbitRadius <= 82 ) );
check( 'bodies inside r 26 have |tilt| >= 0.18', pp.concat( fp ).every( ( p ) => p.orbitRadius >= 26 || Math.abs( p.orbitTilt ) >= 0.18 ) );
check( 'planets inside r 22 clear the disk by 3', pp.every( ( p ) => p.orbitRadius >= 22 || Math.abs( p.orbitRadius * Math.sin( p.orbitTilt ) ) >= 3 ) );
check( 'forks are ice', fp.every( ( p ) => p.surface === 'ice' ) );
check( 'seed and radius finite', pp.concat( fp ).every( ( p ) => Number.isFinite( p.seed ) && Number.isFinite( p.radius ) && p.radius > 0 ) );
check( 'phase and hue ranges', pp.concat( fp ).every( ( p ) => p.orbitPhase >= 0 && p.orbitPhase < Math.PI * 2 && p.hue >= 0 && p.hue < 1 ) );
check( 'planet radius in [0.45, 1.6]', pp.every( ( p ) => p.radius >= 0.45 && p.radius <= 1.6 ) );
check( 'fork radius in [0.25, 0.45]', fp.every( ( p ) => p.radius >= 0.25 && p.radius <= 0.45 ) );
check( 'deterministic', bodyParams( planets[ 0 ], 0, 'planet', planets.length ).seed === pp[ 0 ].seed );

const m = moonParams( 'main', 1, 1 );
check( 'moonParams shape', Number.isFinite( m.seed ) && m.radius >= 0.12 && m.radius <= 0.22 && Math.abs( m.orbitRadius - 2.9 ) < 1e-9 );

const g = indexGraph( graph );
check( 'graph accounts > 1000', g.accounts.size > 1000, String( g.accounts.size ) );
check( 'communities indexed', g.communities.size > 0, String( g.communities.size ) );

const sys = g.system( 'Ramnet-Lab' );
check( 'system(Ramnet-Lab) has planets', sys && sys.planets.length > 0, sys ? String( sys.planets.length ) : '' );
check( 'system(Ramnet-Lab) has wormholes', sys && sys.wormholes.length > 0 && sys.wormholes.length <= 8, sys ? String( sys.wormholes.length ) : '' );
check( 'planets carry starred and moons', sys && sys.planets.every( ( p ) => typeof p.starred === 'boolean' && Array.isArray( p.moons ) ) );
check( 'wormholes sorted by followers', sys && sys.wormholes.every( ( l, i ) => i === 0 || g.accounts.get( sys.wormholes[ i - 1 ] ).fw >= g.accounts.get( l ).fw ) );
check( 'uncharted capped at 4', sys && sys.uncharted.length <= 4 );
check( 'system(unknown) is null', g.system( 'no-such-login-xyz' ) === null );

const hits = g.search( 'ramnet' );
check( 'search finds Ramnet-Lab first, max 20', hits.length > 0 && hits.length <= 20 && hits[ 0 ].login === 'Ramnet-Lab' );

process.exit( failed ? 1 : 0 );
