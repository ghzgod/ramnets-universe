// Audio test runner: Vite dev server plus headless Chrome with autoplay allowed, clicking #go as the gesture.
// Usage: AUDIO_PORT=5216 node test/audio-run.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { resolve, dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.AUDIO_PORT || 5216 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const linux = process.platform === 'linux'; // Linux ( the job-runner container ): bundled headless shell, WebGPU through Vulkan; macOS: installed Chrome
const browser = await chromium.launch( linux ? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required' ] } : { channel: 'chrome', headless: true, args: [ '--autoplay-policy=no-user-gesture-required' ] } );
let failed = 0;

try {

	const page = await browser.newPage();
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.error( '[page error] ' + m.text() ); } );
	page.on( 'pageerror', ( e ) => console.error( '[page exception] ' + e.message ) );
	await page.goto( `http://127.0.0.1:${ PORT }/test/audio.html` );
	await page.waitForSelector( '#go' );
	await page.click( '#go' );
	try {

		await page.waitForFunction( () => window.__result, null, { timeout: 240000 } );

	} catch ( e ) {

		console.log( 'no result; last checks: ' + JSON.stringify( ( await page.evaluate( () => ( window.__live || [] ).slice( - 4 ) ) ) ) );
		throw e;

	}
	const result = await page.evaluate( () => window.__result );
	const wavs = await page.evaluate( () => window.__wavs || null );
	if ( wavs ) {

		const dir = process.env.SHOT_DIR || resolve( import.meta.dirname, '.shots/audio_v2' );
		mkdirSync( dir, { recursive: true } );
		for ( const [ name, b64 ] of Object.entries( wavs ) ) writeFileSync( resolve( dir, name + '.wav' ), Buffer.from( b64, 'base64' ) );
		console.log( 'wrote ' + Object.keys( wavs ).join( ', ' ) + ' to ' + dir );

	}

	if ( process.env.AUDIO_METRICS ) console.log( JSON.stringify( await page.evaluate( () => window.__metrics ) ) );
	for ( const c of result.checks ) {

		console.log( `${ c.pass ? 'PASS' : 'FAIL' } ${ c.name }: ${ c.detail }` );
		if ( ! c.pass ) failed ++;

	}

	if ( result.error ) {

		console.log( 'FAIL audio: ' + result.error );
		failed ++;

	}

} finally {

	await browser.close();
	await server.close();

}

console.log( failed ? `\n${ failed } FAILED` : '\nALL PASS' );
process.exit( failed ? 1 : 0 );
