// Captures of the REAL app ( src/main.js, no test page ): node test/app-shots.mjs [name ...]
//   /tmp/ramnets_app_{explore,ship,light,hidden,galaxy,nogpu}.png at 1440x900, /tmp/ramnets_app_phone.png at 390x844.
// Dark views are captured with colorScheme 'dark'; only the light shot uses 'light'. TEST_PORT picks the dev server port.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.TEST_PORT || 5202 );
const only = process.argv.slice( 2 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );

const SHOTS = {
	explore: { w: 1440, h: 900, url: '/?scale=1', setup: () => { __app.selectByName( 'quest-hud' ); } },
	ship: { w: 1440, h: 900, url: '/?scale=1', setup: () => {

		// ship mode, cruising: the flight model reset, then the craft held where it is for the shot
		const a = __app;
		__resetFlight();
		a.flight.setPose( { world: [ 0, 5, 16 ], beta: 0.31, dir: [ 0, 0, - 1 ] } );
		a.ship.position.set( ...a.flight.positionOut );
		a.ship.lookAt( new a.ship.position.constructor( 0, 0, 0 ) );
		a.shipControl.forced = { throttle: 0.64 };
		a.flight.update = () => {};

	} },
	light: { w: 1440, h: 900, url: '/?scale=1', scheme: 'light', setup: () => { localStorage.setItem( 'ru-theme', 'light' ); __app.ui.setTheme( 'light' ); __app.selectByName( 'quest-hud' ); } },
	hidden: { w: 1440, h: 900, url: '/?scale=1', setup: () => { __app.selectByName( 'quest-hud' ); window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'h', bubbles: true } ) ); } },
	galaxy: { w: 1440, h: 900, url: '/?scale=1', setup: () => { window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'g', bubbles: true } ) ); } },
	nogpu: { w: 1440, h: 900, url: '/?nogpu=1', plain: true },
	phone: { w: 390, h: 844, url: '/?scale=1', setup: () => { __app.selectByName( 'quest-hud' ); } },
};

try {

	for ( const [ name, s ] of Object.entries( SHOTS ) ) {

		if ( only.length && ! only.includes( name ) ) continue;
		const ctx = await browser.newContext( { viewport: { width: s.w, height: s.h }, colorScheme: s.scheme || 'dark', deviceScaleFactor: 1 } );
		const page = await ctx.newPage();
		page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[${ name } ${ m.type() }] ${ m.text() }` ); } );
		page.on( 'pageerror', ( e ) => console.log( `[${ name } exception] ${ e.message }` ) );
		await page.goto( `http://127.0.0.1:${ PORT }${ s.url }` );

		if ( s.plain ) {

			await page.waitForSelector( '.ru-fall a.it', { timeout: 30000 } );

		} else {

			await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 90000 } );
			await page.evaluate( s.setup );
			await page.waitForTimeout( name === 'galaxy' ? 1500 : 2500 );

		}

		const out = `/tmp/ramnets_app_${ name }.png`;
		await page.screenshot( { path: out } );
		console.log( 'saved', out );
		await ctx.close();

	}

} finally {

	await browser.close();
	await server.close();

}
