// The interface starts hidden: hidden only hides the chrome, it never disables an action. And the free camera that dives into the hole
// becomes the ship (node test/hidden.mjs). Headless Chrome with WebGPU, real key presses and mouse clicks on a 1280 x 720 desktop page.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.TEST_PORT || 5198 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null /* a file synced into the shared worker tree must not reload the page mid-test */ } } );
await server.listen();
const linux = process.platform === 'linux'; // Linux ( the job-runner container ): bundled headless shell, WebGPU through Vulkan; macOS: installed Chrome
const browser = await chromium.launch( linux ? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required' ] } : { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
let failed = 0;
const check = ( name, pass, detail ) => { console.log( `${ pass ? 'PASS' : 'FAIL' } ${ name }: ${ detail }` ); if ( ! pass ) failed ++; };
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

async function open( q = '' ) {

	const ctx = await browser.newContext( { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 } );
	const page = await ctx.newPage();
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	page.on( 'console', ( m ) => { if ( /TARS|tars/.test( m.text() ) ) console.log( `[page ${ m.type() }] ${ m.text().slice( 0, 200 ) }` ); } );
	await page.goto( `http://127.0.0.1:${ PORT }/${ q }` );
	await page.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 60, null, { timeout: 90000 } );
	return page;

}

const until = async ( page, fn, ms = 15000, arg ) => { try { await page.waitForFunction( fn, arg, { timeout: ms, polling: 50 } ); return true; } catch { return false; } };

try {

	const page = await open();
	const S = ( fn, arg ) => page.evaluate( fn, arg );
	check( 'boot: explore mode, interface hidden', await S( () => __app.mode === 'explore' && __app.ui.hidden ), 'ok' );

	// ---- G with the interface hidden opens the chart, Escape closes it and hides again
	await page.keyboard.press( 'g' );
	await wait( 600 );
	const ch = await S( () => {

		const el = document.querySelector( '[data-chart]' ), cv = el.querySelector( 'canvas' );
		const data = cv.getContext( '2d' ).getImageData( 0, 0, cv.width, cv.height ).data;
		let lit = 0;
		for ( let i = 0; i < data.length; i += 16 ) if ( data[ i ] + data[ i + 1 ] + data[ i + 2 ] > 40 ) lit ++;
		return { mode: __app.ui.mode, d: getComputedStyle( el ).display, vis: getComputedStyle( document.querySelector( '.layer' ) ).visibility, lit, w: cv.width, h: cv.height };

	} );
	check( 'G while hidden: the chart opens, displays and drew', ch.mode === 'galaxy' && ch.d !== 'none' && ch.vis === 'visible' && ch.lit > 50, JSON.stringify( ch ) );
	await page.keyboard.press( 'Escape' );
	await wait( 400 );
	check( 'Escape closes the chart and hides the interface again', await S( () => __app.ui.mode === 'explore' && __app.ui.hidden && getComputedStyle( document.querySelector( '[data-chart]' ) ).display === 'none' ), JSON.stringify( await S( () => ( { mode: __app.ui.mode, hidden: __app.ui.hidden } ) ) ) );
	await page.keyboard.press( 'g' );
	await wait( 300 );
	await page.keyboard.press( 'g' );
	await wait( 300 );
	check( 'G again closes it and re-hides', await S( () => __app.ui.mode === 'explore' && __app.ui.hidden ), 'ok' );

	// ---- click a planet while hidden ( the clock is paused so the planet holds still between the pick and the click )
	await S( () => { __app.clockPaused = true; } );
	await wait( 300 );
	const target = await S( async () => {

		const cam = __app.camera;
		cam.updateMatrixWorld();
		const out = [];
		__app.world.bodies.forEach( ( b, i ) => {

			if ( b.kind === 'wormhole' || b.kind === 'moon' ) return;
			const v = b.position.clone().project( cam );
			const x = ( v.x * 0.5 + 0.5 ) * innerWidth, y = ( 0.5 - v.y * 0.5 ) * innerHeight;
			if ( v.z < 1 && x > 60 && x < innerWidth - 60 && y > 60 && y < innerHeight - 60 ) out.push( { i, x, y, d: b.position.distanceTo( cam.position ) } );

		} );
		out.sort( ( a, b ) => a.d - b.d );
		for ( const c of out ) { const id = await __app.pickAt( c.x, c.y ); if ( id === c.i ) return { ...c, name: __app._bodyName( __app.world.bodies[ c.i ] ) }; }
		return { n: out.length };

	} );
	check( 'a pickable planet is on screen', target.i !== undefined, JSON.stringify( target ) );
	await page.mouse.move( target.x, target.y );
	await wait( 400 );
	check( 'hover while hidden: the pointer cursor shows over a planet', await S( () => __app.engine.canvas.style.cursor === 'pointer' ), JSON.stringify( await S( ( t ) => { const e = document.elementFromPoint( t.x, t.y ); return { cursor: __app.engine.canvas.style.cursor, at: e && e.tagName + '.' + e.className, hxy: __app._hoverXY, hid: __app.hoverId, mode: __app.mode, ui: __app.ui.mode }; }, target ) ) );
	await page.mouse.click( target.x, target.y );
	await wait( 900 );
	const sel = await S( () => ( { sel: __app.selected, uiSel: __app.ui.selected, card: getComputedStyle( __app.ui.$.card ).display, cardHidden: __app.ui.$.card.hidden, hidden: __app.ui.hidden, layer: getComputedStyle( document.querySelector( '.layer' ) ).visibility } ) );
	check( 'click on a planet while hidden: selects it and shows the card', sel.sel === target.i && sel.uiSel === target.name && ! sel.cardHidden && sel.card !== 'none' && ! sel.hidden && sel.layer === 'visible', JSON.stringify( sel ) );

	// ---- F flies to it
	await S( () => { __app.clockPaused = false; } );
	await page.keyboard.press( 'f' );
	const dist0 = await S( () => __app.camera.position.distanceTo( __app.world.bodies[ __app.selected ].position ) );
	await wait( 3600 );
	const arr = await S( () => { const b = __app.world.bodies[ __app.selected ]; return { d: __app.camera.position.distanceTo( b.position ), r: b.radius }; } );
	check( 'F flies to the selected planet', arr.d < dist0 * 0.6 && arr.d < arr.r * 8, `distance ${ dist0.toFixed( 1 ) } -> ${ arr.d.toFixed( 2 ) } (body radius ${ arr.r.toFixed( 2 ) })` );
	await page.keyboard.press( 'Escape' );
	await wait( 400 );
	check( 'clearing the selection (Escape) hides the interface again', await S( () => __app.selected === - 1 && __app.ui.hidden && __app.ui.$.card.hidden ), JSON.stringify( await S( () => ( { sel: __app.selected, hidden: __app.ui.hidden } ) ) ) );

	// ---- F while hidden with a selection made programmatically still flies (no hidden gate)
	await S( () => { __app.selectByName( __app._bodyName( __app.world.bodies[ [ ...__app.world.bodies.keys() ].find( ( i ) => __app.world.bodies[ i ].kind === 'planet' ) ] ) ); __app.ui.setHidden( true ); __app.setMode( 'explore' ); } );
	await page.keyboard.press( 'f' );
	await wait( 300 );
	check( 'F with the interface hidden starts the glide', await S( () => !! __app._fly ), 'glide active' );
	await wait( 3000 );
	await S( () => { __app.selectByName( null ); __app._fly = null; } );

	// ---- dive into the hole
	await S( () => { __app.fly.setPose( new __app.camera.position.constructor( 0, 1.5, 12 ), 0, 0 ); __app.fly.velocity.set( 0, 0, 0 ); __app.camera.lookAt( 0, 0, 0 ); __app.fly.yaw = 0; __app.fly.pitch = 0; __app.fly.apply(); } );
	await page.keyboard.down( 'w' );
	const handed = await until( page, () => __app.mode === 'chase', 15000 );
	const hand = await S( () => ( { mode: __app.mode, flight: __app.flight.state, from: __app._plungeFrom, r: __app.ship.position.length(), spd: __app.flight.speedC } ) );
	await page.keyboard.up( 'w' );
	check( 'dive: the free camera inside r < 3 hands over to the ship (chase, flying)', handed && hand.from === 'explore', JSON.stringify( hand ) );
	const stretched = await until( page, () => __app.flight.state === 'stretching' || __app.flight.state === 'lost', 30000 );
	const st = await S( () => ( { state: __app.flight.state, phase: __app.flight.tide && __app.flight.tide.phase, mode: __app.mode, before: __app._modeBeforeStretch } ) );
	check( 'dive: the stretch phase runs', stretched && st.mode === 'chase' && st.before === 'explore', JSON.stringify( st ) );
	const lost = await until( page, () => __app.ui.mode === 'lost', 40000 );
	check( 'dive: the lost screen shows (even with the interface hidden)', lost && await S( () => getComputedStyle( document.querySelector( '.lostscreen' ) ).display !== 'none' && getComputedStyle( document.querySelector( '.layer' ) ).visibility === 'visible' ), 'lost screen up' );
	const back = await until( page, () => __app.ui.mode === 'explore' && __app.mode === 'explore' && __app.flight.state === 'flying', 20000 );
	const bk = await S( () => ( { mode: __app.mode, ui: __app.ui.mode, flight: __app.flight.state, cam: __app.camera.position.toArray().map( ( v ) => +v.toFixed( 1 ) ), hidden: __app.ui.hidden } ) );
	check( 'dive: respawn returns to explore at the opening pose, interface hidden again', back && bk.cam[ 2 ] > 30 && bk.hidden, JSON.stringify( bk ) );
	await wait( 600 );
	check( 'dive: no second handoff after the respawn', await S( () => __app.mode === 'explore' ), 'explore' );

	// ---- a fast pass through the shadow between two frames still hands over
	await S( () => { __app.fly.setPose( new __app.camera.position.constructor( 0.2, 0.1, 10 ), 0, 0 ); __app.fly.velocity.set( 0, 0, - 1500 ); } );
	const fast = await until( page, () => __app.mode === 'chase' && __app.flight.state !== 'lost', 5000 );
	check( 'fast pass: the segment test hands over', fast, JSON.stringify( await S( () => ( { mode: __app.mode, flight: __app.flight.state, r: __app.ship.position.length() } ) ) ) );
	await until( page, () => __app.ui.mode === 'lost', 40000 );
	await S( () => __app.ui.$ && document.querySelector( '[data-a=return]' )?.click() );
	const back2 = await until( page, () => __app.mode === 'explore' && __app.flight.state === 'flying', 10000 );
	check( 'fast pass: Return button goes back to explore', back2, JSON.stringify( await S( () => ( { mode: __app.mode, ui: __app.ui.mode } ) ) ) );
	await page.close();

	// ---- TARS with the interface hidden: the pill and E still work, and E does nothing while the voice reads Loading
	{

		const cp = await open( '?mode=cockpit&dpr=0.3' ) /* the voice path needs the main thread: a software-GPU frame at full size takes 10 s+ and starves every timer */;
		const T = ( fn, arg ) => cp.evaluate( fn, arg );
		await T( async () => {

			const { TARS } = await import( '/src/cockpit/layout.js' );
			const ck = __app.cockpit;
			__app.setWalking( true );
			ck.feet.set( TARS.base.x - 1, TARS.base.y, TARS.base.z );
			ck.walkYaw = - Math.PI / 2; ck.walkPitch = 0;
			window.__realLoading = ck.tarsLoading;
			ck.tarsLoading = () => true;

		} );
		await wait( 700 );
		const n0 = await T( () => __app.tarsVoice.started );
		await cp.keyboard.press( 'e' );
		await wait( 500 );
		const ld = await T( () => ( { hidden: __app.ui.hidden, text: __app.ui.$.ixt.textContent, state: __app.ui.$.ix.dataset.state, n: __app.tarsVoice.started } ) );
		check( 'cockpit, interface hidden: the pill reads Loading and E does nothing', ld.text === 'Loading' && ld.state === 'loading' && ld.n === n0 /* started lines only: a clip that was already playing may end meanwhile */, JSON.stringify( ld ) + ' before ' + n0 );
		await T( () => { __app.cockpit.tarsLoading = window.__realLoading; } );
		await until( cp, () => ! __app.tarsVoice.loading && ! __app.tarsVoice.busy && __app.tarsVoice.queue.length === 0, 60000 );
		await until( cp, () => { const v = __app.tarsVoice; return v.manifest && Object.keys( v.manifest.clips ).filter( ( id ) => /^(e_|s_|call_)/.test( id ) ).every( ( id ) => v.clips.has( id ) ); }, 90000 ); // the prefetch is done: a pre-rendered reply is in memory
		await wait( 1000 );
		const s0 = await T( () => { window.__s0 = __app.tarsVoice.started; return window.__s0; } );
		await T( () => {

			const v = __app.tarsVoice, real = v.click.bind( v );
			window.__clicks = [];
			v.click = () => { const r = real(); window.__clicks.push( { r, t: performance.now() } ); return r; };
			window.__ek = 0;
			window.addEventListener( 'keydown', ( e ) => { if ( e.code === 'KeyE' ) window.__ek = performance.now(); }, true );

		} );
		await T( () => { window.__lt = []; try { new PerformanceObserver( ( l ) => { for ( const e of l.getEntries() ) window.__lt.push( Math.round( e.startTime ) + ':' + Math.round( e.duration ) ); } ).observe( { entryTypes: [ 'longtask' ] } ); } catch { /* none */ } window.__f0 = __app.engine.frame; window.__t0 = performance.now(); } );
		await T( () => { window.__tr = []; const a = __app.tarsVoice.audio; const iv = setInterval( () => { window.__tr.push( [ Math.round( performance.now() ), a.ctx && a.ctx.state, a.ctx && +a.ctx.currentTime.toFixed( 2 ), __app.tarsVoice.busy, __app.tarsVoice.queue.length ].join( '|' ) ); if ( window.__tr.length > 40 ) clearInterval( iv ); }, 1000 ); } );
		await cp.keyboard.press( 'e' );
		const talked = await until( cp, ( n ) => __app.tarsVoice.started > n, 120000, s0 ); // a software-GPU frame of the new cabin takes seconds: the audio start is timed on the audio clock, not on the poll
		console.log( 'E-to-audio-start ms: ' + await T( () => 'keydown ' + Math.round( __app.tarsVoice.lastStartMs - window.__ek ) + ', handler ' + Math.round( __app.tarsVoice.lastStartMs - window.__clicks[ 0 ].t ) ) );
		const rd = await T( () => { const v = __app.tarsVoice, t = __app.cockpit.interactTarget(); return { text: __app.ui.$.ixt.textContent, speaking: __app.cockpit.screens.tars.speaking, line: __app.cockpit.screens.tars.lineText, target: t && t.name, tl: t && t.loading, assets: v.assets, busy: v.busy, q: v.queue.length, started: v.started, clicks: window.__clicks, ek: window.__ek, startMs: v.lastStartMs, latencyMs: v.lastStartMs - window.__ek, lastReply: v.lastReply, dropped: v.dropped, s0: window.__s0, walking: __app.cockpit.walking, mode: __app.mode, ctx: v.audio && v.audio.ctx && v.audio.ctx.state, ct: v.audio && v.audio.ctx && v.audio.ctx.currentTime, tr: window.__tr, lt: window.__lt, frames: __app.engine.frame - window.__f0, dt: performance.now() - window.__t0, sc: __app.engine.renderScale, enabled: __app.input.enabled }; } );
		check( 'cockpit, interface hidden: once ready E plays a reply and the display shows it', talked && rd.text === 'Talk to TARS' && rd.clicks.length > 0 && rd.startMs - rd.clicks[ 0 ].t >= 0 && rd.startMs - rd.clicks[ 0 ].t < 300, JSON.stringify( rd ) );
		await cp.close();

	}

} finally {

	await browser.close();
	await server.close();

}

console.log( failed ? `\n${ failed } failure(s)` : '\nall hidden / plunge checks passed' );
process.exit( failed ? 1 : 0 );
