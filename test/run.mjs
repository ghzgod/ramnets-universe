// Headless test runner: a Vite dev server plus Chrome with WebGPU enabled (the Dawn node bindings
// do not load on this machine). Usage: node test/run.mjs physics [other-page ...]
// Each page test/<name>.html sets window.__result = { checks: [ { name, pass, detail } ], error? }.
import { createServer } from 'vite';
const RESULT_MS = Number( process.env.RESULT_MS ) || 120000; // a suite that runs long ( flight on a busy machine ) can raise it
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const names = process.argv.slice( 2 );
if ( ! names.length ) {

	console.error( 'usage: node test/run.mjs <name> [name ...]' );
	process.exit( 2 );

}

const PORT = Number( process.env.TEST_PORT || 5195 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } ); // no hot reload: an edit elsewhere must not restart a running suite
await server.listen();
// macOS: installed Chrome, unchanged. Linux ( the job-runner container ): bundled Chromium headless shell, WebGPU through Vulkan.
const linux = process.platform === 'linux';
const browser = await chromium.launch( linux
	? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', ...( process.env.TEST_CHROME_ARGS ? process.env.TEST_CHROME_ARGS.split( ' ' ) : [] ) ] }
	: { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required' ] } ); // the voice suite resumes an AudioContext with no gesture
let failed = 0;

try {

	for ( const name of names ) {

		console.log( `\n== ${ name }` );
		const page = await browser.newPage();
		page.on( 'console', ( msg ) => {

			if ( msg.type() === 'error' ) console.error( `[page error] ${ msg.text() }` );

		} );
		page.on( 'pageerror', ( err ) => console.error( `[page exception] ${ err.message }` ) );
		await page.goto( `http://127.0.0.1:${ PORT }/test/${ name }.html` );
		try {

			await page.waitForFunction( () => window.__result, null, { timeout: RESULT_MS } );

		} catch {

			console.log( `FAIL ${ name }: no result within ${ RESULT_MS / 1000 } s` );
			// the checks recorded so far ( suites that keep a live list ) show where it stopped
			const partial = await page.evaluate( () => window.__live || window.__checks || [] ).catch( () => [] );
			for ( const c of partial ) console.log( `  ${ c.pass ? 'ok' : 'FAIL' } ${ c.name }${ c.detail ? ': ' + c.detail : '' }` );
			failed ++;
			await page.close();
			continue;

		}

		const result = await page.evaluate( () => window.__result );
		for ( const c of result.checks ) {

			console.log( `${ c.pass ? 'PASS' : 'FAIL' } ${ c.name }: ${ c.detail }` );
			if ( ! c.pass ) failed ++;

		}

		if ( result.error ) {

			console.log( `FAIL ${ name }: ${ result.error }` );
			failed ++;

		}

		await page.close();

	}

} finally {

	await browser.close();
	await server.close();

}

console.log( failed ? `\n${ failed } failure(s)` : '\nall checks passed' );
process.exit( failed ? 1 : 0 );
