// Headless test runner: a Vite dev server plus Chrome with WebGPU enabled (the Dawn node bindings
// do not load on this machine). Usage: node test/run.mjs physics [other-page ...]
// Each page test/<name>.html sets window.__result = { checks: [ { name, pass, detail } ], error? }.
import { createServer } from 'vite';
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
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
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

			await page.waitForFunction( () => window.__result, null, { timeout: 120000 } );

		} catch {

			console.log( `FAIL ${ name }: no result within 120 s` );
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
