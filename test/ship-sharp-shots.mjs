// Cockpit sharpness shot: one frozen cockpit view at dpr 2, saved as a full PNG ( the crops are cut from it ), plus the GPU ms readout.
//   node test/ship-sharp-shots.mjs <out.png> [scale]     ( default scale 0.5, the worst rung of the quality ladder )
// env: VW / VH viewport ( default 1280 x 720 ), DSF device scale factor ( default 2 ), MODE ( default cockpit )
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = process.argv[ 2 ] || '/tmp/ship_sharp.png';
const scale = process.argv[ 3 ] || '0.5';
const W = + ( process.env.VW || 1280 ), H = + ( process.env.VH || 720 ), DSF = + ( process.env.DSF || 2 );
const MODE = process.env.MODE || 'cockpit';
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: 5213, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H }, deviceScaleFactor: DSF } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.log( `[page error] ${ m.text() }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:5213/?scale=${ scale }&dpr=${ DSF }&mode=${ MODE }&debug=1` );
	await page.waitForFunction( () => window.__app && window.__app.cockpit && window.__app.engine.frame > 90, null, { timeout: 90000 } );
	await page.evaluate( () => {

		const a = __app, F = a.flight;
		a.ui.setHidden( true );
		if ( a.hud ) a.hud.hidden = true;
		a.shipControl.forced = { throttle: 0, rcs: null };
		F.respawn(); F.update = () => {};
		a.ship.position.set( F.positionOut[ 0 ], F.positionOut[ 1 ], F.positionOut[ 2 ] );

	} );
	await page.waitForTimeout( 4000 );
	await page.screenshot( { path: out } );
	console.log( 'saved', out, await page.evaluate( () => JSON.stringify( { gpuMs: +__app.gpuMs?.toFixed( 2 ), q: __app.quality, size: [ __app.engine.canvas.width, __app.engine.canvas.height ] } ) ) );

} finally {

	await browser.close();
	await server.close();

}
