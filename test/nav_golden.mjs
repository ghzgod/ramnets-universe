// Orbital navigation off must leave the flight untouched: the scripted flight of test/fixtures/flightScenario.js, run on the current
// ShipFlight, equals test/fixtures/nav_golden.json ( recorded before orbital navigation existed ) bit for bit.
// Usage: node test/nav_golden.mjs. In node, as the golden was: Chrome's math library differs in the last digits, so test/nav.js checks it to 1e-7.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ShipFlight } from '../src/flight/ShipFlight.js';
import { runScenario } from './fixtures/flightScenario.js';

const golden = JSON.parse( fs.readFileSync( fileURLToPath( new URL( './fixtures/nav_golden.json', import.meta.url ) ), 'utf8' ) );
const out = runScenario( ShipFlight );
let bad = 0;
out.forEach( ( row, i ) => row.forEach( ( v, j ) => { if ( ! Object.is( v, golden[ i ][ j ] ) ) bad ++; } ) );
const ok = out.length === golden.length && bad === 0;
console.log( `${ ok ? 'PASS' : 'FAIL' } toggle off is bit-identical to nav_golden.json: ${ out.length } samples, ${ bad } differing values` );
process.exit( ok ? 0 : 1 );
