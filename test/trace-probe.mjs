// Trace-only GPU timing: node test/trace-probe.mjs  (explore / chase / cockpit, scale 1)
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: 5231, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {
	for ( const mode of ( process.argv[ 2 ] || 'explore,chase,cockpit' ).split( ',' ) ) {
		const page = await browser.newPage( { viewport: { width: 1280, height: 720 } } );
		await page.goto( 'http://127.0.0.1:5231/?scale=1&dpr=1' );
		await page.waitForFunction( () => window.__app && window.__app.engine.frame > 60, null, { timeout: 60000 } );
		await page.evaluate( ( [ m, pos ] ) => { __app.setMode( m ); if ( pos ) { __app.ship.position.set( ...pos ); __app.ship.lookAt( new __app.ship.position.constructor( 0, 0, 0 ) ); __app.fly.camera.position.set( ...pos ); __app.fly.setPose( __app.fly.camera.position, 0, 0 ); } }, [ mode, process.env.POS ? process.env.POS.split( ',' ).map( Number ) : null ] );
		await page.waitForTimeout( 1500 );
		const r = await page.evaluate( async () => {
			const { GPU } = await import( '/src/engine/gpu/GPU.js' );
			__app.engine.stop();
			await new Promise( ( r ) => setTimeout( r, 200 ) );
			const w = __app.post._inW, h = __app.post._inH;
			const out = [];
			for ( let k = 0; k < 12; k ++ ) {
				GPU.beginFrame();
				const t0 = performance.now();
				__app.trace.render( w, h );
				GPU.submit();
				await GPU.queue.onSubmittedWorkDone();
				out.push( performance.now() - t0 );
			}
			out.sort( ( a, b ) => a - b );
			return { w, h, median: out[ 6 ], cam: __app.camera.position.toArray() };
		} );
		console.log( mode, JSON.stringify( r ) );
		await page.close();
	}
} finally { await browser.close(); await server.close(); }
