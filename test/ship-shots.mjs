// Ship review shots: one browser session, several views of the craft (src/ship) saved as /tmp/ramnets_ship_*.png.
//   node test/ship-shots.mjs [name ...]     names from VIEWS below (default: all)
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
// env: VW / VH viewport (default 1280 x 720), OUT = file prefix (default /tmp/ramnets_ship_), PERF=1 for GPU ms
const W = +( process.env.VW || 1280 ), H = +( process.env.VH || 720 );
const PREFIX = process.env.OUT || '/tmp/ramnets_ship_';
// mode, ship = [ x, y, z, yawDeg, pitchDeg, rollDeg ], cam = [ x, y, z ] looking at the craft (explore), throttle, rcs, vel
const S = [ 0, 4, 40 ];
const at = ( dx, dy, dz ) => [ S[ 0 ] + dx, S[ 1 ] + dy, S[ 2 ] + dz ];
const VIEWS = {
	chase_idle: { mode: 'chase', throttle: 0 },
	chase_full: { mode: 'chase', throttle: 1 },
	cockpit: { mode: 'cockpit', throttle: 0.3 },
	// the same framings with the craft turned away from the hole: the trace is cheap there, so the ship pass stands out in PERF runs
	chase_idle_away: { mode: 'chase', ship: [ ...S, 180, 0, 0 ], throttle: 0 },
	chase_full_away: { mode: 'chase', ship: [ ...S, 180, 0, 0 ], throttle: 1 },
	cockpit_away: { mode: 'cockpit', ship: [ ...S, 180, 0, 0 ], throttle: 0.3 },
	orbit_side: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( - 0.03, 0.025, - 0.035 ), throttle: 0.5 },
	orbit_lit_front: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( - 0.06, 0.03, - 0.06 ), throttle: 0 },
	orbit_dark_side: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( 0.03, 0.03, 0.05 ), throttle: 0 },
	shadow_test: { mode: 'explore', ship: [ 0, 26, 30, 90, 0, 0 ], cam: [ 0.0, 26.04, 29.93 ], throttle: 0 },
	// close-ups: the craft is shifted along its own axis (yaw 90: local z maps to world -x, 1 m = 1/300 units) so the camera aims at the part
	canopy_close: { mode: 'explore', ship: [ S[ 0 ] + 5 / 300, S[ 1 ], S[ 2 ], 90, 0, 0 ], cam: at( - 0.008, 0.008, - 0.011 ), throttle: 0 },
	tile_close: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( - 0.006, - 0.012, - 0.01 ), throttle: 0 },
	tail_close: { mode: 'explore', ship: [ S[ 0 ] - 6 / 300, S[ 1 ], S[ 2 ], 90, 0, 0 ], cam: at( 0.012, 0.008, - 0.012 ), throttle: 0.4 },
	nose_close: { mode: 'explore', ship: [ S[ 0 ] + 7 / 300, S[ 1 ], S[ 2 ], 90, 0, 0 ], cam: at( - 0.01, 0.006, - 0.01 ), throttle: 0 },
	orbit_belly: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( - 0.03, - 0.045, - 0.05 ), throttle: 0 },
	aft_full: { mode: 'explore', ship: [ ...S, 0, 0, 0 ], cam: at( 0.02, 0.012, 0.06 ), throttle: 1 },
	rcs_yaw: { mode: 'explore', ship: [ ...S, 90, 0, 0 ], cam: at( - 0.025, 0.02, - 0.03 ), throttle: 0, rcs: [ 0, 1, 0 ] },
	motion: { mode: 'explore', ship: [ S[ 0 ] + 0.04, S[ 1 ], S[ 2 ], 90, 0, 0 ], cam: at( - 0.0, 0.02, - 0.1 ), throttle: 1, vel: [ - 0.03, 0, 0 ] },
	// a plunge into the hole, then Return: the respawned hull must be sharp (no stale tide motion vectors); keep this view last
	plunge_return: { plunge: true },
};

const names = process.argv.slice( 2 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: 5211, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
	page.on( 'response', ( r ) => { if ( r.status() >= 400 ) console.log( `[http ${ r.status() }] ${ r.url() }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( 'http://127.0.0.1:5211/?scale=1' );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
	for ( const [ name, v ] of Object.entries( VIEWS ) ) {

		if ( names.length && ! names.includes( name ) ) continue;
		if ( v.plunge ) {

			await page.evaluate( () => { const a = __app; a.shipControl.forced = null; a.flight.update = a.flight.__update ?? a.flight.update; a.setMode( 'chase' ); a.flight.setPose( { world: [ 0, 0, 2.2 ], beta: 0.2, dir: [ 0, 0, - 1 ] } ); } );
			await page.waitForFunction( () => __app.ui.mode === 'lost', null, { timeout: 90000 } );
			await page.evaluate( () => document.querySelector( '[data-a=return]' ).click() );
			await page.waitForTimeout( 2000 );
			const out = `${ PREFIX }${ name }.png`;
			await page.screenshot( { path: out } );
			console.log( 'saved', out, await page.evaluate( () => JSON.stringify( { mode: __app.ui.mode, state: __app.flight.state } ) ) );
			continue;

		}

		await page.evaluate( ( v ) => {

			const a = __app, s = a.ship, E = a.fly.camera.rotation.constructor, V = s.position.constructor;
			s.velocity.set( 0, 0, 0 );
			s.position.set( ...( v.ship || [ 0, 4, 40 ] ).slice( 0, 3 ) );
			if ( v.ship ) s.quaternion.setFromEuler( new E( v.ship[ 4 ] * Math.PI / 180, v.ship[ 3 ] * Math.PI / 180, v.ship[ 5 ] * Math.PI / 180, 'YXZ' ) );
			else s.lookAt( new V( 0, 0, 0 ) );
			a.setMode( v.mode );
			if ( v.cam ) {

				const c = a.fly.camera.position;
				c.set( ...v.cam );
				const d = [ s.position.x - c.x, s.position.y - c.y, s.position.z - c.z ], l = Math.hypot( ...d );
				a.fly.yaw = Math.atan2( - d[ 0 ], - d[ 2 ] );
				a.fly.pitch = Math.asin( d[ 1 ] / l );
				a.fly.velocity.set( 0, 0, 0 );
				a.fly.apply();

			}

			a.shipControl.forced = { throttle: v.throttle, rcs: v.rcs || null };
			if ( v.vel ) s.velocity.set( ...v.vel );
			// ship modes run the flight model (the craft falls and thrusts): restart it at the start point, then freeze it so the shot is
			// taken where the view says. The explore views keep the pinned pose.
			const F = a.flight;
			F.update = F.__update ??= F.update;
			if ( v.mode !== 'explore' ) { F.respawn(); F.update = () => {}; a.ship.position.set( F.positionOut[ 0 ], F.positionOut[ 1 ], F.positionOut[ 2 ] ); }
			clearInterval( window.__pin );
			if ( v.mode === 'explore' && ! v.vel ) { const P = s.position.clone(); window.__pin = setInterval( () => { s.position.copy( P ); s.velocity.set( 0, 0, 0 ); }, 4 ); }

		}, v );
		await page.waitForTimeout( 1800 );
		if ( process.env.PERF ) {

			// The ship's GPU cost by amplification: the ship renderer ( shadow cascades, opaque, plumes ) runs `reps` times in each frame and the
			// median interval between frame completions ( onSubmittedWorkDone ) is fitted against reps. The slope is the cost of one ship
			// render in ms, far above the noise of a shared GPU ( timestamp queries on this machine read 7 ms for an empty pass set ).
			const amp = await page.evaluate( async () => {

				const { GPU } = await import( '/src/engine/gpu/GPU.js' );
				const r = __app.shipRenderer, orig = r.render.bind( r );
				let reps = 1, done = [];
				r.render = ( cam, w, h ) => {

					for ( let i = 0; i < reps; i ++ ) orig( cam, w, h );
					GPU.onSubmit( null, () => GPU.queue.onSubmittedWorkDone().then( () => done.push( performance.now() ) ) );

				};

				const med = ( a ) => a.slice().sort( ( x, y ) => x - y )[ a.length >> 1 ];
				const out = {};
				const pts = [];
				for ( const k of [ 1, 8, 16, 24 ] ) {

					reps = k; done = [];
					while ( done.length < 70 ) await new Promise( ( res ) => setTimeout( res, 100 ) );
					const d = []; for ( let i = 11; i < done.length; i ++ ) d.push( done[ i ] - done[ i - 1 ] );
					out[ 'ms_x' + k ] = +med( d ).toFixed( 2 );
					pts.push( [ k, med( d ) ] );

				}

				r.render = orig;
				// least squares slope over the GPU-bound points ( those above the 16.7 ms frame period ), else over all
				const use = pts.filter( ( p ) => p[ 1 ] > 18 ).length >= 2 ? pts.filter( ( p ) => p[ 1 ] > 18 ) : pts;
				const n = use.length, sx = use.reduce( ( a, p ) => a + p[ 0 ], 0 ), sy = use.reduce( ( a, p ) => a + p[ 1 ], 0 );
				const sxx = use.reduce( ( a, p ) => a + p[ 0 ] * p[ 0 ], 0 ), sxy = use.reduce( ( a, p ) => a + p[ 0 ] * p[ 1 ], 0 );
				out.shipMsPerRender = +( ( n * sxy - sx * sy ) / ( n * sxx - sx * sx ) ).toFixed( 3 );
				return out;

			} );
			console.log( 'perf-amp', name, JSON.stringify( amp ) );


			// GPU ms of the whole frame (smoothed): the ship pass as is, without shadows, without plumes, without the ship.
			// Use the *_away views for the ship's own cost (no hole in view, cheap trace).
			const gpu = async ( setup ) => { await page.evaluate( setup ); await page.waitForTimeout( 3500 ); return page.evaluate( () => +__app.gpuMs.toFixed( 2 ) ); };
			await page.evaluate( () => { const r = __app.shipRenderer; window.__pf = { shadow: r.shadows.render.bind( r.shadows ) }; } );
			await page.evaluate( () => { window.__pf.reset = () => { const r = __app.shipRenderer; r.enabled = true; r.shadows.render = window.__pf.shadow; for ( const m of __app.ship.plumes ) m.userData.hidden = __app.ship.view === 'cockpit'; }; } );
			const res = {};
			res.all = await gpu( () => __pf.reset() );
			res.noShadow = await gpu( () => { __pf.reset(); __app.shipRenderer.shadows.render = () => {}; } );
			res.noPlumes = await gpu( () => { __pf.reset(); for ( const m of __app.ship.plumes ) m.userData.hidden = true; } );
			res.noShip = await gpu( () => { __pf.reset(); __app.shipRenderer.enabled = false; } );
			await page.evaluate( () => __pf.reset() );
			res.shipCost = +( res.all - res.noShip ).toFixed( 2 );
			console.log( 'perf', name, JSON.stringify( res ) );

		}

		const out = `${ PREFIX }${ name }.png`;
		await page.screenshot( { path: out } );
		console.log( 'saved', out, await page.evaluate( () => JSON.stringify( { frame: __app.engine.frame, scale: __app.renderScale, pos: __app.ship.position.toArray().map( ( x ) => +x.toFixed( 3 ) ) } ) ) );

	}

} finally {

	await browser.close();
	await server.close();

}
