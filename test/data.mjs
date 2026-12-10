// Data layer checks, plain node. Run: node test/data.mjs
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bodyParams, moonParams, planSystem, scoreArchetypes, ARCHETYPES } from '../src/data/seed.js';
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

check( 'home repo count is 1..100 ( one API page )', repos.length >= 1 && repos.length <= 100, String( repos.length ) );
check( 'planets + forks = total', planets.length + forks.length === repos.length, planets.length + ' + ' + forks.length );
check( 'sorted by pushed desc', repos.every( ( r, i ) => i === 0 || new Date( repos[ i - 1 ].pushed ) >= new Date( r.pushed ) ) );

const [ planPlanets, planForks ] = planSystem( planets, forks );
const pp = planets.map( ( r, i ) => bodyParams( r, i, 'planet', planets.length, planPlanets[ i ] ) );
const fp = forks.map( ( r, i ) => bodyParams( r, i, 'fork', forks.length, planForks[ i ] ) );

check( 'planet orbitRadius in [12, 70]', pp.every( ( p ) => p.orbitRadius >= 12 && p.orbitRadius <= 70 ) );
check( 'fork orbitRadius in [52, 92], outside every planet reach', fp.every( ( p ) => p.orbitRadius >= 52 && p.orbitRadius <= 92 && pp.every( ( q ) => p.orbitRadius - q.orbitRadius > q.reach ) ) );
check( 'bodies inside r 26 have |tilt| >= 0.18', pp.concat( fp ).every( ( p ) => p.orbitRadius >= 26 || Math.abs( p.orbitTilt ) >= 0.18 ) );
check( 'planets inside r 22 clear the disk by 3', pp.every( ( p ) => p.orbitRadius >= 22 || Math.abs( p.orbitRadius * Math.sin( p.orbitTilt ) ) >= 3 ) );
const count = ( list, a ) => list.filter( ( p ) => p.surface === a ).length;
const cap = ( n ) => Math.ceil( n / ARCHETYPES.length );
check( 'every body has a known archetype', pp.concat( fp ).every( ( p ) => ARCHETYPES.includes( p.surface ) ) );
check( 'forks are not all one look', new Set( fp.map( ( p ) => p.surface ) ).size >= 6, [ ...new Set( fp.map( ( p ) => p.surface ) ) ].join( ',' ) );
check( 'planets are not all one look', new Set( pp.map( ( p ) => p.surface ) ).size >= 8, [ ...new Set( pp.map( ( p ) => p.surface ) ) ].join( ',' ) );
check( 'at most ceil( n / 12 ) of one archetype per group', ARCHETYPES.every( ( a ) => count( pp, a ) <= cap( pp.length ) && count( fp, a ) <= cap( fp.length ) ) );
check( 'at most one terran in the system', count( pp, 'terran' ) + count( fp, 'terran' ) <= 1 );
const kw = ( name, description, language ) => scoreArchetypes( { name, description, language, topics: [] } );
const top = ( sc ) => Object.keys( sc ).sort( ( a, b ) => sc[ b ] - sc[ a ] )[ 0 ];
check( 'keywords pick the archetype', top( kw( 'PCAP_HELL', '' ) ) === 'lava' && top( kw( 'x', 'Terrain horizon analysis tool' ) ) === 'desert' && top( kw( 'KCX', 'Player-driven commodities exchange' ) ) === 'gas' && top( kw( 'x', 'SoTA open-source TTS' ) ) === 'iceGiant' && top( kw( 'x', 'Open source 3D printed Robotic Actuator' ) ) === 'barren' );
check( 'language is only the fallback', top( kw( 'zzz', '', 'Rust' ) ) === 'lava' && top( kw( 'forge-x', '', 'Python' ) ) === 'lava' );
check( 'rings only on gas and ice giants', pp.concat( fp ).every( ( p ) => ! p.ring || p.surface === 'gas' || p.surface === 'iceGiant' ) );
check( 'ring flags decode to radii in range', pp.concat( fp ).filter( ( p ) => p.ring ).every( ( p ) => ( p.flags & 1 ) === 1 && Math.abs( 1.4 + 0.4 * ( ( p.flags >> 1 ) & 15 ) / 15 - p.ringInner ) < 1e-9 && Math.abs( 2 + 0.6 * ( ( p.flags >> 5 ) & 15 ) / 15 - p.ringOuter ) < 1e-9 && p.ringInner >= 1.4 && p.ringInner <= 1.8 && p.ringOuter >= 2 && p.ringOuter <= 2.6 && Math.abs( p.reach - p.radius * p.ringOuter ) < 1e-9 ) );
const starred = { name: 'zz-gas', description: 'LLM model', stars: 1, language: 'Python' };
check( 'a starred giant has a ring', bodyParams( starred, 0, 'planet', 1, { surface: 'gas', hue: 0.5 } ).ring === true );
const hues = pp.map( ( p ) => p.hue );
check( 'palette positions are spread', hues.every( ( h, i ) => hues.every( ( g, j ) => i === j || Math.abs( h - g ) > 0.01 ) ) );
check( 'same archetype, different palette position', ARCHETYPES.every( ( a ) => { const h = pp.filter( ( p ) => p.surface === a ).map( ( p ) => p.hue ); return h.every( ( x, i ) => h.every( ( y, j ) => i === j || Math.min( Math.abs( x - y ), 1 - Math.abs( x - y ) ) >= 0.15 ) ); } ) );
check( 'seed and radius finite', pp.concat( fp ).every( ( p ) => Number.isFinite( p.seed ) && Number.isFinite( p.radius ) && p.radius > 0 ) );
check( 'phase and hue ranges', pp.concat( fp ).every( ( p ) => p.orbitPhase >= 0 && p.orbitPhase < Math.PI * 2 && p.hue >= 0 && p.hue < 1 ) );
const rad = pp.map( ( p ) => p.radius ).sort( ( a, b ) => a - b ), MID = Math.floor( ( rad.length - 1 ) / 2 ), TOP = rad.length - 1;
check( 'planet classes: rocky 0.4-1.6, ice 3.5-4, gas 9-10 Earth radii', pp.every( ( p ) => ( p.cls === 'rocky' && p.earthRadii >= 0.4 - 1e-9 && p.earthRadii <= 1.6 + 1e-9 ) || ( p.cls === 'ice' && p.earthRadii >= 3.5 - 1e-9 && p.earthRadii <= 4 + 1e-9 ) || ( p.cls === 'gas' && p.earthRadii >= 9 - 1e-9 && p.earthRadii <= 10 + 1e-9 ) ) && pp.some( ( p ) => p.cls === 'gas' ) && pp.some( ( p ) => p.cls === 'ice' ) );
check( 'median planet keeps its old size, largest is 10-25x the smallest', Math.abs( rad[ MID ] - 0.54 ) < 0.03 && rad[ TOP ] / rad[ 0 ] >= 10 && rad[ TOP ] / rad[ 0 ] <= 25, `median ${ rad[ MID ].toFixed( 3 ) }, ${ rad[ 0 ].toFixed( 2 ) } .. ${ rad[ TOP ].toFixed( 2 ) }` );
check( 'no body reaches into another body orbit', pp.concat( fp ).every( ( p, i, all ) => all.every( ( q, j ) => i === j || p.reach < Math.abs( p.orbitRadius - q.orbitRadius ) ) ) );
check( 'the biggest planet is the gas giant', pp.every( ( p ) => p.radius <= Math.max( ...pp.map( ( q ) => q.radius ) ) ) && pp.find( ( p ) => p.radius === rad[ TOP ] ).cls === 'gas' );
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
