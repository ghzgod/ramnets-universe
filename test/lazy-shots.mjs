// Screenshots and layout measures for the sound panel, the phone legend, the thrust stack gap and the chart loading state.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const OUT = process.env.SHOT_DIR || resolve( import.meta.dirname, '.shots/lazy_v1' );
mkdirSync( OUT, { recursive: true } );
const PORT = Number( process.env.TEST_PORT || 5199 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

async function open( ctx, q ) {

	const page = await ctx.newPage();
	await page.goto( `http://127.0.0.1:${ PORT }/${ q }` );
	await page.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 60, null, { timeout: 120000 } );
	return page;

}

const soundMeasure = () => {

	const p = document.querySelector( '[data-snd]' ).getBoundingClientRect();
	const bs = [ ...document.querySelectorAll( '.snd .tracks button' ) ];
	return { panel: [ p.left, p.top, p.right, p.bottom ].map( Math.round ), vw: innerWidth, vh: innerHeight, clipped: bs.filter( ( b ) => b.scrollWidth > b.clientWidth ).map( ( b ) => b.textContent ), overflowX: document.querySelector( '[data-snd]' ).scrollWidth > document.querySelector( '[data-snd]' ).clientWidth, n: bs.length };

};

try {

	// desktop 1280
	let ctx = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	let page = await open( ctx, '?ui=1' );
	await page.click( '[data-a=sound]' );
	await wait( 400 );
	console.log( 'desktop sound', JSON.stringify( await page.evaluate( soundMeasure ) ) );
	await page.screenshot( { path: `${ OUT }/desktop_sound_1280.png` } );
	await page.keyboard.press( 'Escape' );
	// chart loading state: hold the graph back so the state is visible
	await page.route( '**/graph.json', async ( r ) => { await wait( 4000 ); r.continue().catch( () => {} ); } );
	await page.keyboard.press( 'g' );
	await wait( 600 );
	console.log( 'chart loading text', JSON.stringify( await page.evaluate( () => ( { t: document.querySelector( '[data-loading]' ).textContent, hidden: document.querySelector( '[data-loading]' ).hidden } ) ) ) );
	await page.screenshot( { path: `${ OUT }/desktop_chart_loading_1280.png` } );
	await page.waitForFunction( () => window.__app.galaxy.full, null, { timeout: 60000 } );
	await wait( 500 );
	console.log( 'chart after', JSON.stringify( await page.evaluate( () => ( { full: __app.galaxy.full, sys: document.querySelector( '[data-systems]' ).textContent, loadingHidden: document.querySelector( '[data-loading]' ).hidden } ) ) ) );
	await page.screenshot( { path: `${ OUT }/desktop_chart_loaded_1280.png` } );
	await ctx.close();

	for ( const [ w, h ] of [ [ 390, 844 ], [ 360, 780 ] ] ) {

		ctx = await browser.newContext( { viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } );
		page = await open( ctx, '?ui=1' );
		await wait( 800 );
		await page.screenshot( { path: `${ OUT }/phone_explore_${ w }.png` } );
		await page.evaluate( () => __app.setMode( 'chase' ) );
		await wait( 1500 );
		await page.screenshot( { path: `${ OUT }/phone_chase_${ w }.png` } );
		console.log( 'thrust', w, JSON.stringify( await page.evaluate( () => { const r = document.querySelector( '.thrust' ).getBoundingClientRect(); return [ r.left, r.top, r.right, r.bottom ].map( Math.round ); } ) ) );
		if ( w === 390 ) {

			await page.evaluate( () => __app.setMode( 'explore' ) );
			await wait( 500 );
			await page.tap( '[data-a=sound]' );
			await wait( 500 );
			console.log( 'phone sound', JSON.stringify( await page.evaluate( soundMeasure ) ) );
			await page.screenshot( { path: `${ OUT }/phone_sound_390.png` } );

		}

		await ctx.close();

	}

} finally {

	await browser.close();
	await server.close();

}
