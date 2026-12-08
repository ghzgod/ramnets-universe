// Spaghettification render page, run by test/run.mjs (node test/run.mjs tide) or driven by a headless browser script
// with ?drive=1 ( no result is posted; window.__tide.set( tau ) puts the stretch at proper time tau ). The real boot
// path ( src/main.js ) runs here; the page applies the tide uniforms itself every frame, the way App.js does from flight.tide.
import { setTideUniforms } from '../src/ship/ShipMaterials.js';
import { tideReadouts, tideFade } from '../src/flight/tide.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const frames = async ( n ) => { for ( let i = 0; i < n; i ++ ) await new Promise( ( r ) => requestAnimationFrame( r ) ); };
const until = async ( fn, ms = 8000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { if ( await fn() ) return true; await wait( 30 ); } return false; };
const G = window.__gpu;

let tau = - 1; // < 0: the intact ship
let rH = 1.436;

function loop() {

	setTideUniforms( tau < 0 ? {} : tideReadouts( 'stretching', tau, 1, rH ) );
	requestAnimationFrame( loop );

}

async function boot() {

	await import( '../src/main.js' );
	await until( () => window.__app && window.__app.engine.frame > 20, 90000 );
	const app = window.__app, f = window.__flight;
	rH = f.rHorizon;
	app.setMode( 'chase' );
	f.advanceProper = () => f; // hold the start pose: the page only exercises the deformation
	app.ship.setView( 'external' );
	loop();
	window.__tide = {
		app, f,
		set: ( t ) => { tau = t; },
		readouts: ( t ) => tideReadouts( 'stretching', t, 1, rH ),
		fade: tideFade,
	};
	return app;

}

try {

	const app = await boot();
	if ( ! new URLSearchParams( location.search ).has( 'drive' ) ) {

		await frames( 30 );
		for ( const t of [ - 1, 0, 2, 4, 6, 7.5 ] ) {

			window.__tide.set( t );
			await frames( 12 );

		}

		window.__tide.set( - 1 );
		await frames( 6 );
		check( 'tide render: no WebGPU validation errors across tau 0 .. 7.5', G.errors.length === 0, G.errors.length ? G.errors.slice( 0, 3 ).join( ' | ' ) : `${ G.devices } device` );
		check( 'tide render: no uncaught page errors', G.page.length === 0, G.page.length ? G.page.slice( 0, 3 ).join( ' | ' ) : 'none' );
		check( 'tide render: chase view', app.mode === 'chase', app.mode );
		window.__result = { checks };

	}

} catch ( e ) {

	window.__result = { checks, error: String( e && e.stack || e ) };

}
