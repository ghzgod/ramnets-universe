// Label captures: node test/tag-shots.mjs <outDir> <suffix>. explore labels on with the interface hidden, explore with a selection and ?ui=1, chase.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = process.argv[ 2 ], suf = process.argv[ 3 ] || 'after';
const PORT = Number( process.env.PROBE_PORT || 5238 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
const SH = [
	[ 'explore_hidden_labels', '/?mode=explore&scale=1', () => { __app.setLabels( true ); } ],
	[ 'explore_selected_ui', '/?mode=explore&scale=1&ui=1', () => { __app.setLabels( true ); __app.selectByName( 'quest-hud' ); } ],
	[ 'chase', '/?mode=chase&scale=1', () => { __app.setLabels( true ); } ],
];
try {

	for ( const [ name, url, setup ] of SH ) {

		const page = await browser.newPage( { viewport: { width: 1440, height: 900 } } );
		page.on( 'pageerror', ( e ) => console.log( `[${ name } exception] ${ e.message }` ) );
		await page.goto( `http://127.0.0.1:${ PORT }${ url }` );
		await page.waitForFunction( () => window.__app && window.__app.engine && window.__app.engine.frame > 5, null, { timeout: 60000 } );
		await page.evaluate( setup );
		await page.waitForTimeout( 4000 );
		await page.screenshot( { path: `${ out }/${ name }_${ suf }.png` } );
		console.log( name, await page.evaluate( () => __app.tags.length + ' tags' ) );
		await page.close();

	}

} finally { await browser.close(); await server.close(); }
