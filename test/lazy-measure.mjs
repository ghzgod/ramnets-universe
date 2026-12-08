// Boot cost on a local vite server: bytes transferred, JS heap after 120 frames, time to first reveal.
// Variants: "lazy" (the shipped behaviour) and "eager" (the old behaviour: no home slice so the whole graph loads at boot,
// the cockpit built and the feed started at boot). Run: node test/lazy-measure.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.TEST_PORT || 5198 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu', '--enable-precise-memory-info' ] } );

async function run( variant ) {

	const ctx = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	const page = await ctx.newPage();
	const cdp = await ctx.newCDPSession( page );
	await cdp.send( 'Network.enable' );
	const sizes = new Map();
	const urls = new Map();
	cdp.on( 'Network.requestWillBeSent', ( e ) => urls.set( e.requestId, e.request.url ) );
	cdp.on( 'Network.loadingFinished', ( e ) => sizes.set( e.requestId, e.encodedDataLength ) );
	if ( variant === 'eager' ) await page.route( '**/data/galaxy-home.json', ( r ) => r.fulfill( { status: 404, body: '' } ) );
	await page.addInitScript( () => {

		const tick = () => { if ( window.__app && window.__app.revealed && ! window.__tReveal ) window.__tReveal = performance.now(); else requestAnimationFrame( tick ); };
		requestAnimationFrame( tick );

	} );
	await page.goto( `http://127.0.0.1:${ PORT }/?ui=1` );
	await page.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 120, null, { timeout: 120000 } );
	if ( variant === 'eager' ) await page.evaluate( () => { window.__app._ensureCockpit(); window.__app._startFeed(); } );
	await page.waitForTimeout( 2500 );
	const bootBytes = [ ...sizes ].reduce( ( n, [ , b ] ) => n + b, 0 );
	const graphBytes = [ ...sizes ].filter( ( [ id ] ) => /graph\.json|galaxy-home\.json/.test( urls.get( id ) || '' ) ).reduce( ( n, [ id, b ] ) => n + b, 0 );
	await cdp.send( 'HeapProfiler.enable' );
	await cdp.send( 'HeapProfiler.collectGarbage' );
	const r = await page.evaluate( () => ( { heapMB: performance.memory.usedJSHeapSize / 1048576, reveal: window.__tReveal, full: window.__app.galaxy.full, cockpit: !! window.__app.cockpit, feed: !! window.__app._feed, frame: window.__app.engine.frame } ) );
	await ctx.close();
	return { variant, bootMB: +( bootBytes / 1e6 ).toFixed( 2 ), graphMB: +( graphBytes / 1e6 ).toFixed( 2 ), heapMB: +r.heapMB.toFixed( 1 ), revealMs: Math.round( r.reveal ), full: r.full, cockpit: r.cockpit, feed: r.feed };

}

try {

	for ( const v of [ 'eager', 'lazy', 'eager', 'lazy' ] ) console.log( JSON.stringify( await run( v ) ) );

} finally {

	await browser.close();
	await server.close();

}
