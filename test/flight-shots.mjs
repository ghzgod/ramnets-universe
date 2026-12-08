// Flight screenshots through the running app (Vite + headless Chrome with WebGPU):
//   node test/flight-shots.mjs [cruise|fast|ergo|crossing ...]   writes /tmp/ramnets_flight_<name>.png
// The ship is placed with __flight.setPose; for the still shots the proper-time integration is frozen so the pose holds
// ( outputs, camera and tetrad still update every frame ).
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const A = 0.9;
const rho = ( r ) => Math.sqrt( r * r + A * A );
const SHOTS = {
	// chase, 0.3 c tangential ( prograde ) at r = 12
	cruise: { mode: 'chase', pose: { world: [ rho( 12 ), 1.2, 0 ], beta: 0.3, dir: [ 0, 0, - 1 ] }, freeze: true },
	// cockpit, 0.8 c toward the hole from r = 20
	fast: { mode: 'cockpit', pose: { world: [ 0, 1.5, rho( 20 ) ], beta: 0.8, dir: [ 0, - 0.07, - 1 ] }, freeze: true },
	// chase at r = 1.8 on the equator, inside the ergosphere, nose toward the hole
	ergo: { mode: 'chase', pose: { world: [ rho( 1.8 ), 0.12, 0 ], beta: 0.0, dir: [ - 1, 0, 0 ] }, freeze: true },
	// a radial dive through the horizon, shot in the middle of the fade
	crossing: { mode: 'cockpit', pose: { world: [ 4.5, 0.4, 0 ], beta: 0.35, dir: [ - 1, - 0.05, 0 ] }, freeze: false, until: 'crossing' },
};

const names = process.argv.slice( 2 ).length ? process.argv.slice( 2 ) : Object.keys( SHOTS );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: Number( process.env.TEST_PORT || 5196 ), strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	for ( const name of names ) {

		const shot = SHOTS[ name ];
		const page = await browser.newPage( { viewport: { width: 1280, height: 720 } } );
		page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
		page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
		await page.goto( `http://127.0.0.1:${ server.config.server.port }/?scale=1&dpr=1&mode=${ shot.mode }` );
		await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
		await page.evaluate( ( [ s ] ) => {

			const app = __app, f = __flight;
			f.setPose( s.pose );
			const p = s.pose.world, d = s.pose.dir;
			app.ship.position.set( ...p );
			app.ship.lookAt( new app.ship.position.constructor( p[ 0 ] + d[ 0 ], p[ 1 ] + d[ 1 ], p[ 2 ] + d[ 2 ] ) );
			app.shipCamera.snapNext = true;
			if ( s.freeze ) f.advanceProper = () => f;

		}, [ shot ] );
		if ( shot.until ) {

			await page.waitForFunction( () => __flight.state === 'crossing' && __flight.crossT > 0.2, null, { timeout: 60000, polling: 16 } );

		} else await page.waitForTimeout( 2500 );
		await page.screenshot( { path: `/tmp/ramnets_flight_${ name }.png` } );
		console.log( name, await page.evaluate( () => JSON.stringify( ( ( f ) => ( { state: f.state, r: +f.radiusM.toFixed( 3 ), speedC: +f.speedC.toFixed( 3 ), dtdtau: +f.dtdtau.toFixed( 3 ), ship: +f.shipClock.toFixed( 2 ), outside: +f.outsideClock.toFixed( 2 ), warn: f.warn, fade: +f.fade.toFixed( 3 ), crossT: +f.crossT.toFixed( 2 ), gpuMs: __app.gpuMs && +__app.gpuMs.toFixed( 1 ) } ) )( __flight ) ) ) );
		await page.close();

	}

} finally {

	await browser.close();
	await server.close();

}
