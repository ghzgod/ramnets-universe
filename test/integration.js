// Integration checks of the real boot path ( src/main.js ): a first visit opens in the free-fly view; ?mode=cockpit opens in the first-person
// cockpit with the interface hidden behind the Controls button, the cockpit screens work, and nothing uploads textures at rest.
// Run: node test/run.mjs integration
import { Vector3 } from '../src/engine/math/index.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const until = async ( fn, ms = 8000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { if ( await fn() ) return true; await wait( 30 ); } return false; };

// texture uploads, counted before any app code runs
let uploads = 0;
for ( const k of [ 'writeTexture', 'copyExternalImageToTexture' ] ) {

	const proto = window.GPUQueue && GPUQueue.prototype;
	if ( ! proto || ! proto[ k ] ) continue;
	const orig = proto[ k ];
	proto[ k ] = function ( ...a ) { uploads ++; return orig.apply( this, a ); };

}

// a click on a point of a cockpit screen ( u, v from the top left ): projected through the real camera
function screenPx( app, name, uv ) {

	const q = app.cockpit.quads[ name ];
	const local = new Vector3().copy( q.center ).addScaledVector( q.right, ( uv.u - 0.5 ) * q.w ).addScaledVector( q.up, ( 0.5 - uv.v ) * q.h );
	const w = app.cockpit.meshes[ name ].localToWorld( local );
	const n = w.project( app.camera );
	return [ ( n.x * 0.5 + 0.5 ) * innerWidth, ( 0.5 - n.y * 0.5 ) * innerHeight ];

}

function click( app, x, y ) {

	const c = app.engine.canvas;
	const init = { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true, pointerId: 1 };
	c.dispatchEvent( new PointerEvent( 'pointermove', { ...init, buttons: 0 } ) );
	c.dispatchEvent( new PointerEvent( 'pointerdown', init ) );
	c.dispatchEvent( new PointerEvent( 'pointerup', { ...init, buttons: 0 } ) );

}

async function run() {

	try {

		history.replaceState( null, '', '?mode=cockpit' ); // the default is explore; these checks need the cockpit
		await import( '../src/main.js' );
		await until( () => window.__app && window.__app.engine.frame > 20, 90000 );
		const t0 = performance.now(); // the feed starts during init: 5 s from the first frames
		const app = window.__app;
		const ui = app.ui, ck = app.cockpit, sc = ck.screens;

		// boot in the cockpit ( ?mode=cockpit )
		check( 'boot: ?mode=cockpit opens the cockpit', app.mode === 'cockpit' && ck.active && app.shipCamera.mode === 'cockpit' && app.shipControl.mouseSteer === false && ui.mode === 'ship', `mode ${ app.mode }, active ${ ck.active }, ui ${ ui.mode }, mouseSteer ${ app.shipControl.mouseSteer }` );
		const G = window.__gpu;
		check( 'boot: no WebGPU validation errors', G.errors.length === 0, G.errors.length ? G.errors.slice( 0, 3 ).join( ' | ' ) : `${ G.devices } device` );
		check( 'boot: no uncaught page errors', G.page.length === 0, G.page.length ? G.page.slice( 0, 3 ).join( ' | ' ) : 'none' );

		// free look ( F in the chase view ), on the second app: no steering or thrust reaches the craft, the camera orbits, F or Esc hands control back
		{

			const ff = document.createElement( 'iframe' );
			ff.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:400px;border:0;opacity:0;pointer-events:none';
			ff.src = '/?scale=0.5';
			document.body.appendChild( ff );
			const fup = await until( () => ff.contentWindow && ff.contentWindow.__app && ff.contentWindow.__app.engine.frame > 10, 90000 );
			const dm = fup ? ff.contentWindow.__app : null, fr = ff;
			check( 'free look: the test app booted', !! dm, fup ? 'ok' : 'the frame did not start' );
			if ( dm ) {

				const fw = fr.contentWindow, fkey = ( type, code ) => fw.dispatchEvent( new fw.KeyboardEvent( type, { code, key: code, bubbles: true } ) );
				const tap = async ( code ) => { fkey( 'keydown', code ); await wait( 120 ); fkey( 'keyup', code ); await wait( 120 ); };
				dm.setMode( 'chase' );
				await wait( 600 );
				const sc = dm.shipCamera, sh = dm.ship, ctl = dm.shipControl;
				check( 'free look: starts off in the chase view', ! sc.free.on && ! dm.ui._free, `on ${ sc.free.on }` );
				await tap( 'KeyF' );
				check( 'free look: F in chase turns it on, the pill shows', sc.free.on && dm.ui.el.querySelector( '[data-freelook]' ).dataset.show === 'on', `on ${ sc.free.on }` );
				await wait( 800 );
				const q0 = sh.quaternion.clone(), e0 = ctl.engine;
				for ( const c of [ 'ArrowUp', 'ArrowLeft', 'KeyW', 'KeyA', 'ShiftLeft' ] ) fkey( 'keydown', c );
				await wait( 2000 );
				const dq = q0.angleTo( sh.quaternion ), eng = ctl.engine, om = ctl.omega.length();
				for ( const c of [ 'ArrowUp', 'ArrowLeft', 'KeyW', 'KeyA', 'ShiftLeft' ] ) fkey( 'keyup', c );
				check( 'free look: arrows, W, A and Shift held 2 s change neither attitude nor thrust', dq < 1e-4 && Math.abs( eng - e0 ) < 1e-6 && om < 1e-6, `attitude ${ dq.toExponential( 2 ) } rad, engine ${ eng }, omega ${ om }` );
				const p0 = dm.camera.position.clone().sub( sh.position );
				const yaw0 = sc.free.yaw, r0 = sc.free.r;
				sc.orbit( 120, - 40, 0, 0 );
				await wait( 700 );
				const moved = dm.camera.position.clone().sub( sh.position ).angleTo( p0 );
				check( 'free look: a drag orbits the camera', moved > 0.3 && Math.abs( sc.free.yaw - yaw0 ) > 0.3, `${ ( moved * 180 / Math.PI ).toFixed( 1 ) } deg` );
				const fw2 = fr.contentWindow;
				fw2.document.querySelector( 'canvas' ).dispatchEvent( new fw2.WheelEvent( 'wheel', { deltaY: 100, bubbles: true, cancelable: true } ) );
				await wait( 300 );
				check( 'free look: the wheel zooms out', sc.free.r > r0 * 1.05, `${ r0.toFixed( 4 ) } to ${ sc.free.r.toFixed( 4 ) }` );
				sc.orbit( 0, 0, - 200, 0 );
				sc.orbit( 0, 2000, 0, 0 );
				await wait( 900 );
				const hb = sc.freeMinRadius( Math.sin( sc.free.cyaw ) * Math.cos( sc.free.cpitch ), Math.sin( sc.free.cpitch ), Math.cos( sc.free.cyaw ) * Math.cos( sc.free.cpitch ) );
				check( 'free look: zoom in stops outside the hull box, the pitch stops short of the pole', sc.free.cr >= hb - 1e-9 && Math.abs( sc.free.pitch ) < 1.51, `radius ${ sc.free.cr.toFixed( 4 ) } >= ${ hb.toFixed( 4 ) }, pitch ${ sc.free.pitch.toFixed( 3 ) }` );
				await tap( 'KeyF' );
				await wait( 1500 );
				check( 'free look: F again hands control back and the camera returns to the chase seat', ! sc.free.on && sc.free.blend === 0, `blend ${ sc.free.blend }` );
				fkey( 'keydown', 'KeyW' );
				await wait( 1200 );
				const eng2 = ctl.engine;
				fkey( 'keyup', 'KeyW' );
				check( 'free look: W thrusts again after it', eng2 > 0.2, `engine ${ eng2.toFixed( 2 ) }` );
				await tap( 'KeyF' );
				await tap( 'Escape' );
				check( 'free look: Esc also returns', ! sc.free.on, `on ${ sc.free.on }` );
				dm.setMode( 'cockpit' );
				await wait( 800 );
				await tap( 'KeyF' );
				const walked = !! dm.cockpit && dm.cockpit.walking;
				await tap( 'KeyF' );
				check( 'free look: F in the cockpit still toggles walking and never free look', walked && ! dm.cockpit.walking && ! sc.free.on, `walking after F ${ walked }, after F again ${ dm.cockpit && dm.cockpit.walking }, free ${ sc.free.on }` );

			}

			ff.remove();

		}

		// black-screen guard: the canvas is revealed only after the compile
		const shown = await until( () => app.revealed, 15000 );
		await wait( 600 );
		const cv = app.engine.canvas;
		check( 'boot: the canvas is revealed after the pipelines compiled', shown && getComputedStyle( cv ).opacity === '1' && ! document.body.textContent.includes( 'Starting the engines' ), `revealed ${ app.revealed }, opacity ${ getComputedStyle( cv ).opacity }` );

		// sound: the first press starts the audio and the music plays through an audio element; the Sound button flips muted
		const au = app.audio;
		check( 'audio: created at boot, not started before a gesture', !! au && au.started === false, `started ${ au && au.started }` );
		window.dispatchEvent( new PointerEvent( 'pointerdown', { clientX: 5, clientY: 5, bubbles: true, pointerId: 1 } ) );
		await wait( 600 );
		check( 'audio: the first pointerdown starts it and music is an audio element, no iframe', au.started === true && ! ui.$.sndhost.querySelector( 'iframe' ) && ( ! au._el || au._el.tagName === 'AUDIO' ), `started ${ au.started }, playing ${ au.musicPlaying }` );
		const snd = ui.el.querySelector( '[data-a=soundmute]' );
		const m0 = au.muted;
		snd.click();
		const m1 = au.muted, p1 = snd.getAttribute( 'aria-pressed' );
		snd.click();
		check( 'audio: the mute switch flips muted and aria-pressed', m0 === false && m1 === true && p1 === 'false' && au.muted === false && snd.getAttribute( 'aria-pressed' ) === 'true', `muted ${ m0 } -> ${ m1 } -> ${ au.muted }, pressed ${ p1 }` );

		// Tars: real lines from the feed, within 5 s of boot
		const lines = await until( () => sc.tars.lines.length >= 3, Math.max( 500, 5000 - ( performance.now() - t0 ) ) );
		check( 'tars: at least 3 feed lines within 5 s', lines && sc.tars.lines.every( ( l ) => l.text && l.text.length > 3 ), `${ sc.tars.lines.length } lines, first: ${ sc.tars.lines[ 0 ] && sc.tars.lines[ 0 ].text }` );

		// interface hidden on load, by computed style
		const lay = ui.el.querySelector( '.layer' );
		const list = ui.el.querySelector( '.list' );
		const ctl = ui.el.querySelector( '[data-a=controls]' );
		const hiddenNow = () => { const l = getComputedStyle( list ), y = getComputedStyle( lay ); return y.visibility === 'hidden' && y.opacity === '0' && l.visibility === 'hidden'; };
		check( 'hidden: panels not rendered on load (computed visibility and opacity)', ui.hidden && hiddenNow() && app.hud.hidden === true, `ui.hidden ${ ui.hidden }, layer visibility ${ getComputedStyle( lay ).visibility }, opacity ${ getComputedStyle( lay ).opacity }, list ${ getComputedStyle( list ).visibility }, hud.hidden ${ app.hud.hidden }` );
		const cs = getComputedStyle( ctl ), r = ctl.getBoundingClientRect();
		check( 'hidden: the Controls button stays visible', cs.display !== 'none' && cs.visibility === 'visible' && r.width > 20 && r.height > 20 && r.right <= innerWidth && r.bottom <= innerHeight && ctl.textContent.includes( 'Controls' ), `${ r.width.toFixed( 0 ) } x ${ r.height.toFixed( 0 ) } at ${ r.left.toFixed( 0 ) }, ${ r.top.toFixed( 0 ) }` );

		// the Controls button toggles it
		ctl.click();
		// the .25 s fade can start late behind a long main-thread task, so wait for it to finish, up to 2 s
		await until( () => getComputedStyle( lay ).opacity === '1', 2000 );
		check( 'Controls: click shows the interface and the in-frame HUD', ! ui.hidden && getComputedStyle( lay ).visibility === 'visible' && getComputedStyle( lay ).opacity === '1' && app.hud.hidden === false && ctl.getAttribute( 'aria-pressed' ) === 'true', `visibility ${ getComputedStyle( lay ).visibility }, opacity ${ getComputedStyle( lay ).opacity }, hud.hidden ${ app.hud.hidden }` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'h', bubbles: true } ) );
		await wait( 500 );
		check( 'Controls: H still toggles (hides)', ui.hidden && hiddenNow() && ctl.getAttribute( 'aria-pressed' ) === 'false', `hidden ${ ui.hidden }` );

		// uploads at rest: the craft holds its pose ( as test/tide.js does ), the clock is paused, nothing zoomed, no input.
		// Tars's cursor blink ( 2 / s ) and its seconds-since-poll counter ( 1 / s ) are the cockpit's own baseline: 3 / s
		const fl = app.flight;
		fl.advanceProper = () => fl;
		app.clockPaused = true;
		await wait( 1500 );
		await until( () => sc.tars.queue.length === 0 && ! sc.tars.speaking, 90000 ); // at rest: the feed has finished arriving and the cue light is steady
		const byScreen = {};
		const wrap = ( k ) => { const s0 = sc[ k ].draw.bind( sc[ k ] ); sc[ k ].draw = () => { const d = s0(); if ( d ) byScreen[ k ] = ( byScreen[ k ] || 0 ) + 1; return d; }; return () => { sc[ k ].draw = s0; }; };
		const unwrap = [ 'worlds', 'nav', 'flight', 'galaxy', 'clocks', 'tars' ].map( wrap );
		const u0 = uploads, tU = performance.now();
		await wait( 6000 );
		const secs = ( performance.now() - tU ) / 1000, rate = ( uploads - u0 ) / secs;
		unwrap.forEach( ( f ) => f() );
		const other = Object.entries( byScreen ).filter( ( [ k ] ) => k !== 'tars' && k !== 'clocks' ).reduce( ( a, [ , n ] ) => a + n, 0 );
		check( 'uploads: at rest only Tars and the two wall clocks ( at most two ticks a second between them ) repaint, under 5.5 uploads per second in total', other === 0 && ( byScreen.clocks || 0 ) <= 2 * Math.ceil( secs ) + 2 && rate < 5.5, `${ uploads - u0 } in ${ secs.toFixed( 1 ) } s = ${ rate.toFixed( 2 ) } /s, repaints ${ JSON.stringify( byScreen ) }` );
		delete fl.advanceProper;
		app.clockPaused = false;

		// zoom to Worlds, click a row
		ck.zoomTo( 'worlds' );
		await until( () => ck.zoomK >= 1, 5000 );
		await wait( 400 );
		const worlds = sc.worlds;
		const names = worlds.worlds.filter( ( w ) => ! w.fork && w.url ).map( ( w ) => w.name ); // a body of no repository ( data/special.js ) has no page to open
		const target = names.find( ( n ) => n !== worlds.sel ) || names[ 0 ];
		check( 'worlds: the screen holds the real repositories', worlds.worlds.length === app.home.repos.length && worlds.worlds.every( ( w ) => ( w.url || ( app.home.repos.find( ( r ) => r.name === w.name ) || {} ).special ) && w.orbitM > 0 ), `${ worlds.worlds.length } worlds, repos ${ app.home.repos.length }` );
		const rc = worlds.rowCenter( target );
		const [ rx, ry ] = screenPx( app, 'worlds', rc );
		click( app, rx, ry );
		await wait( 200 );
		const idx = app._bodyIndex( target );
		check( 'worlds: a click on a row selects that repo', worlds.sel === target && app.selected === idx && ui.selected === target, `row ${ target } at ${ rx.toFixed( 0 ) }, ${ ry.toFixed( 0 ) }; sel ${ worlds.sel }, app ${ app.selected }/${ idx }, ui ${ ui.selected }` );

		// Fly there sets the course
		const [ fx, fy ] = screenPx( app, 'worlds', worlds.buttonCenter( 'fly' ) );
		click( app, fx, fy );
		await wait( 300 );
		check( 'fly: the Fly there action sets the course, the nav screen and the HUD cue', app.course === target && sc.nav.course === target && app._courseIdx === idx, `course ${ app.course }, nav ${ sc.nav.course }` );
		check( 'fly: Tars says the course is laid in', sc.tars.lines.some( ( l ) => l.text === `Course laid in for ${ target }.` ), sc.tars.lines.at( - 1 ) && sc.tars.lines.at( - 1 ).text );
		const hs = app._shipState( 1 / 60 );
		check( 'fly: the ship HUD state carries a bearing to the course body', hs.course && hs.course.name === target && Number.isFinite( hs.course.bearingDeg ), JSON.stringify( hs.course ) );

		// open: window.open with noopener
		const opened = [];
		const wo = window.open;
		window.open = ( ...a ) => { opened.push( a ); return null; };
		const [ ox, oy ] = screenPx( app, 'worlds', worlds.buttonCenter( 'open' ) );
		click( app, ox, oy );
		await wait( 200 );
		window.open = wo;
		check( 'open: opens the repo url in a new tab with noopener', opened.length === 1 && opened[ 0 ][ 1 ] === '_blank' && opened[ 0 ][ 2 ] === 'noopener' && opened[ 0 ][ 0 ].startsWith( 'https:' ), JSON.stringify( opened ) );

		// the galaxy screen opens the chart, closing it hides the interface again
		ck.zoomTo( 'galaxy' );
		await until( () => ck.zoomK >= 1 && ck.zoomName === 'galaxy', 5000 );
		await wait( 300 );
		const [ gx, gy ] = screenPx( app, 'galaxy', { u: 0.5, v: 0.5 } );
		click( app, gx, gy );
		await wait( 600 );
		check( 'chart: the galaxy screen opens the chart', ui.mode === 'galaxy' && getComputedStyle( lay ).visibility === 'visible' && app.clockPaused, `ui ${ ui.mode }, layer ${ getComputedStyle( lay ).visibility }` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Escape', bubbles: true } ) );
		await wait( 600 );
		check( 'chart: Esc closes it, back to the ship interface and hidden again', ui.mode === 'ship' && ui.hidden && ! app.clockPaused, `ui ${ ui.mode }, hidden ${ ui.hidden }` );
		ck.escape();
		await wait( 1500 );

		// the data screens are fed: flight, clocks, nav
		check( 'screens: flight, clocks and nav carry live values', sc.flight.f.radiusM > 10 && sc.flight.f.spin > 0 && sc.nav.bodies.length >= 5 && sc.clocks.ship.length >= 8 && sc.galaxy.g.systems > 100, `r ${ sc.flight.f.radiusM.toFixed( 1 ) }, spin ${ sc.flight.f.spin }, ${ sc.nav.bodies.length } bodies, ship ${ sc.clocks.ship }, ${ sc.galaxy.g.systems } systems` );

		// explore and chase stay reachable
		app.setMode( 'explore' );
		await wait( 300 );
		check( 'modes: explore is reachable and the cockpit goes inactive', app.mode === 'explore' && ! ck.active && app.shipControl.mouseSteer === true && ui.mode === 'explore', `mode ${ app.mode }, active ${ ck.active }` );
		app.setMode( 'chase' );
		await wait( 200 );
		check( 'modes: chase is reachable', app.mode === 'chase' && ! ck.active, `mode ${ app.mode }` );
		app.setMode( 'cockpit' );
		await wait( 300 );
		check( 'modes: back to the cockpit', app.mode === 'cockpit' && ck.active && app.shipControl.mouseSteer === false, `mode ${ app.mode }` );

		// a forced plunge: chase view while the hull stretches, the tide readout, then Return restores the view used before
		app.setMode( 'cockpit' );
		await wait( 300 );
		app.flight.setPose( { world: [ 0, 0, 2.2 ], beta: 0.2, dir: [ 0, 0, - 1 ] } );
		const stretching = await until( () => app.flight.state === 'stretching', 20000 );
		await wait( 300 );
		const tideS = app._shipS.tide;
		check( 'tide: stretching switches to chase, the HUD state carries the readouts, Tars speaks', stretching && app.mode === 'chase' && !! tideS && tideS.phase === 'stretching' && sc.tars.lines.some( ( l ) => l.text.startsWith( 'Horizon crossed. It is gentle here.' ) ), `state ${ app.flight.state }, mode ${ app.mode }, tide ${ tideS && tideS.phase }` );
		const lostUp = await until( () => ui.mode === 'lost', 20000 );
		check( 'tide: the lost screen opens only at the end, and shows although the interface was hidden', lostUp && app.flight.state === 'lost' && getComputedStyle( lay ).visibility === 'visible', `ui ${ ui.mode }, flight ${ app.flight.state }, layer ${ getComputedStyle( lay ).visibility }` );
		ui.el.querySelector( '[data-a=return]' ).click();
		await wait( 600 );
		check( 'tide: Return goes back to the view used before ( the cockpit ), intact ship, interface hidden again', app.mode === 'cockpit' && ck.active && app.flight.state === 'flying' && ui.mode === 'ship' && ui.hidden, `mode ${ app.mode }, flight ${ app.flight.state }, ui ${ ui.mode }, hidden ${ ui.hidden }` );

		check( 'end: no validation errors, no page errors', G.errors.length === 0 && G.page.length === 0, ( G.errors.concat( G.page ) ).slice( 0, 3 ).join( ' | ' ) || 'none' );

		// Return from the lost screen goes back to explore when explore was the view before: a fresh app in the free-fly view plunges, is lost, returns
		app.setMode( 'explore' );
		await wait( 200 );
		app.onReturn();
		check( 'tide: Return from explore stays in explore ( no jump to the cockpit )', app.mode === 'explore' && ui.mode === 'explore', `mode ${ app.mode }, ui ${ ui.mode }` );

		// a first visit with no ?mode opens in explore: a second page of the app in a frame
		const fr = document.createElement( 'iframe' );
		fr.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:400px;border:0;opacity:0;pointer-events:none';
		fr.src = '/?scale=0.5';
		document.body.appendChild( fr );
		const up = await until( () => fr.contentWindow && fr.contentWindow.__app && fr.contentWindow.__app.engine.frame > 10, 90000 );
		const dm = up ? fr.contentWindow.__app : null;
		check( 'boot: a first visit with no ?mode opens in explore', !! dm && dm.mode === 'explore' && dm.ui.mode === 'explore' && dm.fly.enabled === true, dm ? `mode ${ dm.mode }, ui ${ dm.ui.mode }` : 'the frame did not start' );

		fr.remove();

	} catch ( e ) {

		window.__result = { checks, error: String( e && e.stack || e ) };
		return;

	}

	window.__result = { checks };

}

run();
