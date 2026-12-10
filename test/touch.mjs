// Touch, legend, thrust buttons and the adaptive quality controller, in headless Chrome with WebGPU (node test/touch.mjs).
// A mobile context ( 390 x 844, dpr 3, touch ) drives real touch events through CDP Input.dispatchTouchEvent; a desktop context
// checks the regression. Headless screenshots go to the touch_v1 folder of the design work (OUT below).
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const OUT = process.env.SHOT_DIR || resolve( import.meta.dirname, '.shots/touch_v1' );
mkdirSync( OUT, { recursive: true } );
const PORT = Number( process.env.TEST_PORT || 5197 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const linux = process.platform === 'linux'; // Linux ( the job-runner container ): bundled headless shell, WebGPU through Vulkan; macOS: installed Chrome
const browser = await chromium.launch( linux ? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required' ] } : { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
let failed = 0;
const check = ( name, pass, detail ) => { console.log( `${ pass ? 'PASS' : 'FAIL' } ${ name }: ${ detail }` ); if ( ! pass ) failed ++; };
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const URL = ( q = '' ) => `http://127.0.0.1:${ PORT }/${ q }`;

async function open( ctx, q ) {

	const page = await ctx.newPage();
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( URL( q ) );
	await page.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 60, null, { timeout: 90000 } );
	return page;

}

const touch = async ( cdp, type, pts ) => cdp.send( 'Input.dispatchTouchEvent', { type, touchPoints: pts.map( ( p, i ) => ( { x: p[ 0 ], y: p[ 1 ], id: i + 1 } ) ) } );

try {

	// ------------------------------------------------------------------ phone
	const phone = await browser.newContext( { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } );
	let page = await open( phone, '?ui=1' );
	let cdp = await phone.newCDPSession( page );
	let S = ( fn, arg ) => page.evaluate( fn, arg );
	check( 'phone: input.touch at boot, quality starts at the coarse rung', await S( () => __app.input.touch === true && __app.quality.rung > 0 ), JSON.stringify( await S( () => __app.quality ) ) );
	check( 'phone: canvas touch-action none', await S( () => __app.engine.canvas.style.touchAction === 'none' ), 'ok' );

	// explore: one-finger drag
	const y0 = await S( () => __app.fly.yaw );
	await touch( cdp, 'touchStart', [ [ 200, 300 ] ] );
	for ( let i = 1; i <= 8; i ++ ) { await touch( cdp, 'touchMove', [ [ 200 + i * 15, 300 ] ] ); await wait( 30 ); }
	await touch( cdp, 'touchEnd', [] );
	await wait( 200 );
	const y1 = await S( () => __app.fly.yaw );
	check( 'explore: one-finger drag turns the view', Math.abs( y1 - y0 ) > 0.1, `yaw ${ y0.toFixed( 3 ) } -> ${ y1.toFixed( 3 ) }` );

	// explore: pinch out moves forward
	const f0 = await S( () => { const c = __app.camera, d = c.getWorldDirection( new c.position.constructor() ); return { p: c.position.toArray(), d: d.toArray() }; } );
	await touch( cdp, 'touchStart', [ [ 150, 260 ], [ 240, 260 ] ] );
	for ( let i = 1; i <= 10; i ++ ) { await touch( cdp, 'touchMove', [ [ 150 - i * 8, 260 ], [ 240 + i * 8, 260 ] ] ); await wait( 30 ); }
	await touch( cdp, 'touchEnd', [] );
	await wait( 900 );
	const f1 = await S( () => __app.camera.position.toArray() );
	const mv = f1.map( ( v, i ) => v - f0.p[ i ] );
	const along = mv[ 0 ] * f0.d[ 0 ] + mv[ 1 ] * f0.d[ 1 ] + mv[ 2 ] * f0.d[ 2 ];
	check( 'explore: pinch out flies forward', along > 1, `${ along.toFixed( 2 ) } units along the view (speed 6, screen 844 px, pinch 160 px)` );

	check( 'phone explore: thrust buttons hidden', await S( () => getComputedStyle( document.querySelector( '[data-thrust]' ) ).display === 'none' ), 'display none' );
	const leg = await S( () => { const e = document.querySelector( '[data-hotkeys]' ); return { d: getComputedStyle( e ).display, t: e.textContent }; } );
	check( 'phone explore (?ui=1): legend shows gestures', leg.d !== 'none' && leg.t.includes( 'Drag: look around' ) && leg.t.includes( 'Pinch' ) && leg.t.includes( 'Tap a planet' ), `${ leg.d }: ${ leg.t }` );
	await page.screenshot( { path: `${ OUT }/phone_explore_ui.png` } );

	// ship modes
	await page.click( '[data-view=chase]' );
	await wait( 600 );
	check( 'phone chase: thrust buttons visible, 48 px targets, no overlap with the view switcher', await S( () => {

		const box = document.querySelector( '[data-thrust]' );
		const cs = getComputedStyle( box );
		const rs = [ ...box.querySelectorAll( 'button' ) ].map( ( b ) => b.getBoundingClientRect() );
		const v = document.querySelector( '.vrow' ).getBoundingClientRect();
		const hit = ( a, b ) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
		return cs.display !== 'none' && rs.every( ( r ) => r.width >= 48 && r.height >= 48 && r.right <= innerWidth && r.bottom <= innerHeight ) && ! rs.some( ( r ) => hit( r, v ) );

	} ), JSON.stringify( await S( () => [ ...document.querySelectorAll( '[data-hold]' ) ].map( ( b ) => { const r = b.getBoundingClientRect(); return [ Math.round( r.left ), Math.round( r.top ), Math.round( r.width ), Math.round( r.height ) ]; } ) ) ) );
	const lg = await S( () => { const e = document.querySelector( '[data-hotkeys]' ); return { d: getComputedStyle( e ).display, t: e.textContent }; } );
	check( 'phone chase: legend says Drag: steer', lg.d !== 'none' && lg.t.includes( 'Drag: steer' ) && lg.t.includes( 'Thrust, Boost or Reverse' ), lg.t );
	// steer by drag
	const q0 = await S( () => __app.ship.quaternion.toArray() );
	await touch( cdp, 'touchStart', [ [ 150, 300 ] ] );
	for ( let i = 1; i <= 8; i ++ ) { await touch( cdp, 'touchMove', [ [ 150 + i * 12, 300 ] ] ); await wait( 30 ); }
	await touch( cdp, 'touchEnd', [] );
	await wait( 300 );
	const q1 = await S( () => __app.ship.quaternion.toArray() );
	check( 'phone chase: one-finger drag steers the ship', q0.some( ( v, i ) => Math.abs( v - q1[ i ] ) > 0.01 ), `${ q0.map( ( v ) => v.toFixed( 2 ) ) } -> ${ q1.map( ( v ) => v.toFixed( 2 ) ) }` );
	await page.screenshot( { path: `${ OUT }/phone_chase.png` } );

	const holdBtn = async ( name, ms = 700 ) => {

		const r = await S( ( n ) => { const b = document.querySelector( `[data-hold=${ n }]` ).getBoundingClientRect(); return [ b.left + b.width / 2, b.top + b.height / 2 ]; }, name );
		await touch( cdp, 'touchStart', [ r ] );
		await wait( ms );
		const during = await S( () => ( { th: __app.ship.throttle, w: __app.input.keys.has( 'KeyW' ), s: __app.input.keys.has( 'KeyS' ), sh: __app.input.keys.has( 'ShiftLeft' ), pr: [ ...document.querySelectorAll( '[data-hold]' ) ].map( ( b ) => b.getAttribute( 'aria-pressed' ) ) } ) );
		await touch( cdp, 'touchEnd', [] );
		await wait( 300 );
		const after = await S( () => ( { w: __app.input.keys.has( 'KeyW' ), s: __app.input.keys.has( 'KeyS' ), sh: __app.input.keys.has( 'ShiftLeft' ), pr: [ ...document.querySelectorAll( '[data-hold]' ) ].map( ( b ) => b.getAttribute( 'aria-pressed' ) ) } ) );
		return { during, after };

	};

	// buttons are in DOM order Boost, Thrust, Reverse
	let h = await holdBtn( 'thrust' );
	check( 'chase: Thrust held: throttle > 0, W down, aria-pressed; released after', h.during.th > 0 && h.during.w && ! h.during.sh && h.during.pr.join() === 'false,true,false' && ! h.after.w && h.after.pr.every( ( v ) => v === 'false' ), JSON.stringify( h ) );
	h = await holdBtn( 'boost' );
	check( 'chase: Boost held: W + Shift; released after', h.during.w && h.during.sh && ! h.after.w && ! h.after.sh, JSON.stringify( h ) );
	h = await holdBtn( 'reverse' );
	check( 'chase: Reverse held: S; released after', h.during.s && ! h.during.w && ! h.after.s, JSON.stringify( h ) );
	// cancel never leaves a key stuck
	{

		const r = await S( () => { const b = document.querySelector( '[data-hold=thrust]' ).getBoundingClientRect(); return [ b.left + b.width / 2, b.top + b.height / 2 ]; } );
		await touch( cdp, 'touchStart', [ r ] );
		await wait( 150 );
		await touch( cdp, 'touchCancel', [] );
		await wait( 300 );
		check( 'chase: touchcancel releases the key', await S( () => ! __app.input.keys.has( 'KeyW' ) ), 'W released' );

	}

	// the button styles: the view switcher's font, radius, colours
	const sty = await S( () => {

		const a = getComputedStyle( document.querySelector( '[data-view=cockpit]' ) ), b = getComputedStyle( document.querySelector( '[data-hold=thrust]' ) );
		return [ 'fontFamily', 'borderTopLeftRadius', 'backgroundColor', 'borderTopColor' ].map( ( k ) => [ k, a[ k ] === b[ k ], a[ k ], b[ k ] ] );

	} );
	check( 'thrust buttons reuse the view buttons style (font, radius, background, border)', sty.every( ( s ) => s[ 1 ] ), JSON.stringify( sty ) );
	check( 'thrust buttons: no text selection (computed) and no long-press callout (declared in ui.css)', await S( () => getComputedStyle( document.querySelector( '[data-hold=thrust]' ) ).userSelect === 'none' ) && /\.tbtn \{[^}]*touch-callout: none/.test( readFileSync( resolve( root, 'src/ui/ui.css' ), 'utf8' ) ), 'user-select none, touch-callout none' );

	// cockpit
	await page.click( '[data-view=cockpit]' );
	await wait( 800 );
	const cl = await S( () => __app.cockpit.yawT );
	await touch( cdp, 'touchStart', [ [ 150, 300 ] ] );
	for ( let i = 1; i <= 8; i ++ ) { await touch( cdp, 'touchMove', [ [ 150 + i * 12, 300 ] ] ); await wait( 30 ); }
	await touch( cdp, 'touchEnd', [] );
	await wait( 300 );
	const cl1 = await S( () => ( { y: __app.cockpit.yawT, l: __app.input.look.x } ) );
	check( 'phone cockpit: one-finger drag looks around the cabin (head yaw), input not double applied', Math.abs( cl1.y - cl ) > 0.05, `yawT ${ cl.toFixed( 3 ) } -> ${ cl1.y.toFixed( 3 ) }, pending look ${ cl1.l }` );
	check( 'phone cockpit: thrust buttons visible, legend says look around', await S( () => getComputedStyle( document.querySelector( '[data-thrust]' ) ).display !== 'none' && document.querySelector( '[data-hotkeys]' ).textContent.includes( 'Drag: look around' ) ), 'ok' );
	{

		// TARS pill on a phone: no key cap, Loading cannot be tapped, then a tap talks
		const tp = await S( async () => {

			const { TARS } = await import( '/src/cockpit/layout.js' );
			const ck = __app.cockpit, wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
			__app.setWalking( true );
			ck.feet.set( TARS.base.x - 1, TARS.base.y, TARS.base.z );
			ck.walkYaw = - Math.PI / 2; ck.walkPitch = 0;
			const real = ck.tarsLoading, realClick = ck.onTarsClick;
			let talks = 0;
			ck.onTarsClick = () => { talks ++; };
			const pill = document.querySelector( '[data-interact] button' ), ix = document.querySelector( '[data-interact]' );
			ck.tarsLoading = () => true;
			await wait( 600 );
			const a = { text: pill.textContent.trim(), kbd: getComputedStyle( pill.querySelector( 'kbd' ) ).display, disabled: pill.disabled };
			pill.click(); window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyE' } ) );
			await wait( 300 );
			const tapsLoading = talks;
			ck.tarsLoading = () => false;
			await wait( 600 );
			const b = { text: pill.textContent.trim(), disabled: pill.disabled, show: ix.dataset.show };
			pill.click();
			await wait( 200 );
			const out = { a, b, tapsLoading, talks };
			ck.tarsLoading = real; ck.onTarsClick = realClick;
			__app.setWalking( false );
			return out;

		} );
		check( 'phone cockpit: the TARS pill reads Loading with no key cap and a tap does nothing, then Talk to TARS and a tap talks', tp.a.text === 'Loading' && tp.a.kbd === 'none' && tp.a.disabled && tp.tapsLoading === 0 && tp.b.text === 'Talk to TARS' && ! tp.b.disabled && tp.talks === 1, JSON.stringify( tp ) );

	}

	await page.screenshot( { path: `${ OUT }/phone_cockpit.png` } );
	await page.close();

	// phone, default hidden interface
	page = await open( phone, '' );
	S = ( fn, arg ) => page.evaluate( fn, arg );
	const hd = await S( () => ( { hidden: __app.ui.hidden, d: getComputedStyle( document.querySelector( '[data-hotkeys]' ) ).display, t: document.querySelector( '[data-hotkeys]' ).textContent } ) );
	check( 'phone explore (default hidden): legend still shows gestures', hd.hidden && hd.d !== 'none' && hd.t.includes( 'Tap a planet' ), JSON.stringify( hd ) );
	await page.screenshot( { path: `${ OUT }/phone_explore_hidden.png` } );
	// hidden + ship: buttons still reachable
	await S( () => __app.setMode( 'chase' ) );
	await wait( 500 );
	check( 'phone chase with the interface hidden: thrust buttons still shown', await S( () => __app.ui.hidden && getComputedStyle( document.querySelector( '[data-thrust]' ) ).display !== 'none' ), 'ok' );
	await page.screenshot( { path: `${ OUT }/phone_chase_hidden.png` } );
	await page.close();

	// ------------------------------------------------------------------ desktop
	const desk = await browser.newContext( { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 } );
	page = await open( desk, '?ui=1' );
	S = ( fn, arg ) => page.evaluate( fn, arg );
	const dk = await S( () => ( { touch: __app.input.touch, q: __app.quality, th: getComputedStyle( document.querySelector( '[data-thrust]' ) ).display, lg: getComputedStyle( document.querySelector( '[data-hotkeys]' ) ).display, t: document.querySelector( '[data-hotkeys]' ).textContent } ) );
	check( 'desktop explore: thrust buttons display none, legend shows keys, rung 0', ! dk.touch && dk.th === 'none' && dk.lg !== 'none' && dk.t.includes( 'WASD' ) && dk.q.rung === 0 && dk.q.scale === 1, JSON.stringify( dk ) );
	await page.screenshot( { path: `${ OUT }/desktop_explore_ui.png` } );
	await S( () => __app.setMode( 'chase' ) );
	await wait( 500 );
	check( 'desktop chase: thrust buttons still display none, legend shows W / Shift', await S( () => getComputedStyle( document.querySelector( '[data-thrust]' ) ).display === 'none' && document.querySelector( '[data-hotkeys]' ).textContent.includes( 'Thrust' ) ), 'ok' );
	await page.close();
	page = await open( desk, '' );
	await page.screenshot( { path: `${ OUT }/desktop_explore_hidden.png` } );
	await page.close();

	// ------------------------------------------------------------------ the quality controller (dpr 2 so every tier exists)
	const hi = await browser.newContext( { viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 } );
	page = await open( hi, '' );
	const res = await page.evaluate( async () => {

		const app = __app, L = app._ladder, px = ( r ) => ( r.dpr * r.scale ) ** 2;
		const real = performance.now.bind( performance );
		let t = real() + 1e6;
		performance.now = () => t;
		const onSample = app._onGpuSample;
		app._onGpuSample = () => {};
		Object.defineProperty( app, '_moving', { get: () => false, set: () => {}, configurable: true } );
		app.adaptive = true;
		app._judgeAt = 0;
		const reset = ( rung ) => { app._applyRung( rung ); app._lastScaleChange = - 1e9; app._winStart = 0; app._winMeds.length = 0; app._overRun = 0; app._underSince = 0; app._lastMoveT = - 1e9; };
		const out = { ladder: L.map( ( r ) => `${ r.dpr }x${ r.scale }${ r.cut ? 'c' : '' }` ).join( ' ' ) };
		// down: 80 ms
		reset( 0 );
		const start = app._rung, startPx = px( L[ start ] );
		let windows = 0, reached = - 1;
		for ( let i = 0; i < 40 && reached < 0; i ++ ) { t += 250; app._onGpuTime( 80 ); if ( i % 8 === 7 ) windows ++; if ( app._rung !== start ) reached = app._rung; }
		out.down = { start, reached, windows, startPx, endPx: px( L[ reached ] ), want: startPx * 0.85 * 16.5 / 80, last: L.length - 1, dpr: app.engine.renderScale, scale: app.renderScale, steps: app.quality.steps, steps2: app.trace.maxStepsMoving };
		// a mild overload ( 1.2 x ): three windows, one rung
		reset( 0 );
		let w2 = 0, r2 = 0;
		for ( let i = 0; i < 80 && ! r2; i ++ ) { t += 250; app._onGpuTime( 16.5 * 1.2 ); if ( i % 8 === 7 ) w2 ++; if ( app._rung !== 0 ) r2 = app._rung; }
		out.mild = { rung: r2, windows: w2 };
		// up: 5 ms, one rung at a time, 6 s apart
		reset( L.length - 1 );
		const steps = [];
		let last = app._rung, lastT = t;
		for ( let i = 0; i < 700; i ++ ) {

			t += 250;
			app._onGpuTime( 5 );
			if ( app._rung !== last ) { steps.push( [ last - app._rung, ( t - lastT ) / 1000 ] ); last = app._rung; lastT = t; }

		}

		out.up = { steps: steps.length, allOne: steps.every( ( s ) => s[ 0 ] === 1 ), minGap: Math.min( ...steps.map( ( s ) => s[ 1 ] ) ), final: app._rung, restSteps: app.trace.maxStepsRest, movSteps: app.trace.maxStepsMoving };
		performance.now = real;
		app._onGpuSample = onSample;
		delete app._moving;
		app._moving = false;
		app.adaptive = false;
		reset( 0 );
		return out;

	} );
	console.log( `ladder: ${ res.ladder }` );
	const d = res.down;
	check( 'controller: 80 ms jumps within 3 windows to a rung whose pixels fit', d.reached > 0 && d.windows <= 3 && ( d.endPx <= d.want || d.reached === d.last ), `rung ${ d.start } -> ${ d.reached }/${ d.last } in ${ d.windows } window(s); pixels ${ d.startPx.toFixed( 2 ) } -> ${ d.endPx.toFixed( 2 ) } (want <= ${ d.want.toFixed( 2 ) }); dpr ${ d.dpr }, scale ${ d.scale }, steps ${ d.steps }/${ d.steps2 }` );
	check( 'controller: 1.2 x target takes 3 windows for one rung', res.mild.rung === 1 && res.mild.windows === 3, JSON.stringify( res.mild ) );
	check( 'controller: 5 ms climbs one rung at a time, 6 s apart, and restores the step budget', res.up.allOne && res.up.minGap >= 6 && res.up.final === 0 && res.up.restSteps === 600 && res.up.movSteps === 300, JSON.stringify( res.up ) );
	await page.close();

	// ?scale pins exactly as before
	page = await open( hi, '?scale=0.7' );
	S = ( fn, arg ) => page.evaluate( fn, arg );
	check( 'pinned: ?scale=0.7 keeps scale 0.7, dpr 2, rung 0, adaptive off', await S( () => __app.renderScale === 0.7 && __app.engine.renderScale === 2 && ! __app.adaptive && __app.quality.rung === 0 ), JSON.stringify( await S( () => __app.quality ) ) );
	await page.close();
	page = await open( hi, '?dpr=1.5&debug=1' );
	S = ( fn, arg ) => page.evaluate( fn, arg );
	await wait( 1200 );
	check( 'pinned: ?dpr=1.5 sets the output dpr; debug readout shows rung dpr scale steps', await S( () => __app.engine.renderScale === 1.5 && __app._ladder.every( ( r ) => r.dpr === 1.5 ) && /rung \d+\/\d+\s+dpr 1\.50\s+scale \S+\s+steps \d+\/\d+/.test( __app.fpsEl.textContent ) ), await S( () => __app.fpsEl.textContent ) );
	await page.close();

} finally {

	await browser.close();
	await server.close();

}

console.log( failed ? `\n${ failed } failure(s)` : '\nall touch checks passed' );
process.exit( failed ? 1 : 0 );
