// Audio test runner: Vite dev server plus headless Chrome with autoplay allowed, clicking #go as the gesture.
// Usage: AUDIO_PORT=5216 node test/audio-run.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.AUDIO_PORT || 5216 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--autoplay-policy=no-user-gesture-required' ] } );
let failed = 0;

try {

	const page = await browser.newPage();
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.error( '[page error] ' + m.text() ); } );
	page.on( 'pageerror', ( e ) => console.error( '[page exception] ' + e.message ) );
	await page.goto( `http://127.0.0.1:${ PORT }/test/audio.html` );
	await page.waitForSelector( '#go' );
	await page.click( '#go' );
	await page.waitForFunction( () => window.__result, null, { timeout: 60000 } );
	const result = await page.evaluate( () => window.__result );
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
