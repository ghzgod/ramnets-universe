// Flight smoothness probe: a Vite dev server plus headless Chrome (WebGPU) at 1600x900. For chase and explore it
// settles 8 s, holds W for 10 s and reports frame intervals, GPU resource churn, render scale changes and HUD uploads.
// Usage: PERF_PORT=5201 node test/perf-probe.mjs [cockpit] [chase] [explore]   ( NOMUSIC=1 blocks the music files, NOAUDIO=1 disables Web Audio )
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.PERF_PORT || 5201 );
const modes = process.argv.slice( 2 ).length ? process.argv.slice( 2 ) : [ 'chase', 'explore' ];
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( process.platform === 'linux'
	? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist' ] }
	: { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );

const pct = ( a, p ) => { const s = [ ...a ].sort( ( x, y ) => x - y ); return s.length ? s[ Math.min( s.length - 1, Math.floor( p * s.length ) ) ] : 0; };
const rows = [];

try {

	for ( const mode of modes ) {

		const page = await browser.newPage( { viewport: { width: 1600, height: 900 } } );
		page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.error( `[page error] ${ m.text() }` ); } );
		page.on( 'framenavigated', ( f ) => { if ( f === page.mainFrame() ) console.error( `[nav] ${ f.url() }` ); } );
		page.on( 'pageerror', ( e ) => console.error( `[page exception] ${ e.message }` ) );
		if ( process.env.NOAUDIO ) await page.addInitScript( () => { window.AudioContext = window.webkitAudioContext = function () { throw new Error( 'probe: audio off' ); }; } );
		await page.addInitScript( () => {

			const c = window.__perf = { createTexture: 0, createBindGroup: 0, uploads: 0, scale: 0, on: false };
			const wrap = ( proto, name, key ) => {

				const f = proto[ name ];
				proto[ name ] = function ( ...a ) { if ( c.on ) c[ key ] ++; return f.apply( this, a ); };

			};

			if ( window.GPUDevice ) { wrap( GPUDevice.prototype, 'createTexture', 'createTexture' ); wrap( GPUDevice.prototype, 'createBindGroup', 'createBindGroup' ); }
			if ( window.GPUQueue ) wrap( GPUQueue.prototype, 'copyExternalImageToTexture', 'uploads' );

		} );
		if ( process.env.NOMUSIC ) await page.route( /music\//, ( r ) => r.abort() ); // isolate the music cost
		await page.goto( `http://127.0.0.1:${ PORT }/?mode=${ mode }` );
		await page.waitForFunction( () => window.__app && window.__app.engine && window.__app.engine.frame > 5, null, { timeout: 60000 } );
		await page.evaluate( () => {

			const app = window.__app, f = app.setRenderScale.bind( app );
			app.setRenderScale = ( v ) => { if ( window.__perf.on ) window.__perf.scale ++; return f( v ); };
			window.__iv = [];
			let last = performance.now();
			const tick = ( t ) => { if ( window.__perf.on ) window.__iv.push( t - last ); last = t; requestAnimationFrame( tick ); };
			requestAnimationFrame( tick );

		} );
		await page.waitForTimeout( 8000 );
		await page.evaluate( () => { window.__perf.on = true; } );
		await page.keyboard.down( 'KeyW' );
		await page.waitForTimeout( 10000 );
		const r = await page.evaluate( () => { window.__perf.on = false; return { c: window.__perf, iv: window.__iv, scale: window.__app.renderScale, gpu: window.__app.gpuMs }; } );
		await page.keyboard.up( 'KeyW' );
		const med = pct( r.iv, 0.5 ), p95 = pct( r.iv, 0.95 );
		rows.push( { mode, frames: r.iv.length, median: med.toFixed( 1 ), p95: p95.toFixed( 1 ), ratio: ( p95 / med ).toFixed( 2 ), max: Math.max( ...r.iv ).toFixed( 1 ), createTexture: r.c.createTexture, createBindGroup: r.c.createBindGroup, scaleChanges: r.c.scale, hudUploadsPerS: ( r.c.uploads / 10 ).toFixed( 1 ), finalScale: r.scale, gpuMs: r.gpu === undefined ? '-' : r.gpu.toFixed( 1 ) } );
		await page.close();

	}

} finally {

	await browser.close();
	await server.close();

}

console.table( rows );
