// Screenshots of every interface state: node test/ui-shot.mjs
// Writes /tmp/ramnets_ui_{explore,ship,warn,lost,hidden,galaxy,light}.png (1440x900) and _phone.png (390x844).
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = 5196;
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );

try {

	const shots = [ [ 'explore', 1440, 900 ], [ 'ship', 1440, 900 ], [ 'warn', 1440, 900 ], [ 'lost', 1440, 900 ], [ 'hidden', 1440, 900 ], [ 'galaxy', 1440, 900 ], [ 'light', 1440, 900 ], [ 'phone', 390, 844 ] ];
	for ( const [ name, w, h ] of shots ) {

		const page = await browser.newPage( { viewport: { width: w, height: h } } );
		page.on( 'pageerror', ( e ) => console.error( '[page exception]', e.message ) );
		page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.error( '[page error]', m.text() ); } );
		await page.goto( `http://127.0.0.1:${ PORT }/test/ui.html?shots` );
		await page.waitForFunction( () => window.__ready || window.__shotError, null, { timeout: 60000 } );
		const err = await page.evaluate( () => window.__shotError );
		if ( err ) throw new Error( err );
		await page.evaluate( ( n ) => window.__shots.set( n ), name );
		await page.waitForTimeout( 500 );
		await page.screenshot( { path: `/tmp/ramnets_ui_${ name }.png` } );
		console.log( `saved /tmp/ramnets_ui_${ name }.png` );
		await page.close();

	}

} finally {

	await browser.close();
	await server.close();

}
