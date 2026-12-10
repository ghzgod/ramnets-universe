// Review shots of the craft with a camera placed in the HULL frame (metres, +x starboard, +y up, forward -z).
//   node tools/ranger/shots.mjs [view ...]       views come from tools/ranger/views.mjs (default: all)
//   env: VW / VH viewport (1920 x 1080), OUT file prefix, PORT (5233), PROBE js evaluated in the page after the settle
// Run it through the CPU lock, one browser at a time.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '../..' );
const W = + ( process.env.VW || 1920 ), H = + ( process.env.VH || 1080 );
const PREFIX = process.env.OUT || '/tmp/ru_ranger/shot_';
const { VIEWS } = await import( pathToFileURL( resolve( root, process.env.VIEWS || 'tools/ranger/views.mjs' ) ).href );
const SEAT = await import( pathToFileURL( resolve( root, 'src/ship/seat.js' ) ).href );
const names = process.argv.slice( 2 );
const WORKER = !! process.env.WORKER; // on the job worker: software-GPU launch flags, and the WebGPU canvas is copied into a 2D canvas ( page.screenshot comes back blank )
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: + ( process.env.PORT || 5233 ), strictPort: true, hmr: ! WORKER } } );
await server.listen();
const browser = await chromium.launch( WORKER ? { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist' ] } : { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const DPR = + ( process.env.DPR || 1 );
	const page = await browser.newPage( { viewport: { width: W, height: H }, deviceScaleFactor: DPR } );
	await page.addInitScript( () => { try { localStorage.setItem( 'ru.keys', '0' ); } catch { /* the key legend stays hidden, as K does */ } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text().slice( 0, 300 ) }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ server.config.server.port }/?scale=1${ DPR > 1 ? '&dpr=' + DPR : '' }` );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 90000 } );
	for ( const [ name, v ] of Object.entries( VIEWS ) ) {

		if ( names.length && ! names.includes( name ) ) continue;
		await page.evaluate( ( v ) => {

			const a = __app, s = a.ship, F = a.flight;
			const E = a.fly.camera.rotation.constructor, V = s.position.constructor;
			a.shipControl.forced = { throttle: v.throttle ?? 0, rcs: v.rcs || null };
			a.setMode( v.mode || 'chase' );
			F.update = F.__update ??= F.update;
			F.respawn(); F.update = () => {};
			s.position.set( ...( v.pos || [ F.positionOut[ 0 ], F.positionOut[ 1 ], F.positionOut[ 2 ] ] ) );
			s.velocity.set( 0, 0, 0 );
			if ( v.quat ) s.quaternion.setFromEuler( new E( v.quat[ 1 ] * Math.PI / 180, v.quat[ 0 ] * Math.PI / 180, v.quat[ 2 ] * Math.PI / 180, 'YXZ' ) );
			// the camera: a hull-frame point looking at a hull-frame point
			clearInterval( window.__pin );
			if ( ! window.__camPatched ) {

				window.__camPatched = true;
				const orig = a._cameraFrame.bind( a );
				a._cameraFrame = ( shipMode, dt ) => {

					orig( shipMode, dt );
					const c = window.__camSpec;
					if ( ! c ) return;
					s.group.updateMatrixWorld( true );
					const cam = a.camera, p = s.hull.localToWorld( new V( ...c.p ) ), t = s.hull.localToWorld( new V( ...c.look ) );
					const up = new V( ...( c.up || [ 0, 1, 0 ] ) ).applyQuaternion( s.quaternion );
					cam.position.copy( p );
					const m = new cam.matrix.constructor().lookAt( p, t, up );
					cam.quaternion.setFromRotationMatrix( m );
					if ( c.fov ) cam.fov = c.fov;
					cam.near = c.near ?? cam.near;
					if ( c.exposure ) a.post.params.exposure.value = c.exposure;
					cam.updateProjectionMatrix();
					cam.updateMatrixWorld( true );

				};

			}

			window.__camSpec = v.cam || null;
			// on foot: feet in the hull frame, yaw / pitch in degrees ( yaw 0 faces the nose ); zoom: a screen name
			if ( v.walk && a.cockpit ) {

				const c = a.cockpit;
				c.setWalking( true );
				c.feet.set( v.walk.feet[ 0 ] - v._seat[ 0 ], v.walk.feet[ 1 ] - v._seat[ 1 ], v.walk.feet[ 2 ] - v._seat[ 2 ] );
				c.walkYaw = ( v.walk.yaw || 0 ) * Math.PI / 180; c.walkPitch = ( v.walk.pitch || 0 ) * Math.PI / 180;

			}

			if ( v.zoom && a.cockpit ) a.cockpit.zoomTo( v.zoom );
			if ( v.eval ) ( new Function( 'a', 's', 'V', v.eval ) )( a, s, V );

		}, { ...v, _seat: [ SEAT.SEAT_X, SEAT.SEAT_Y, SEAT.SEAT_Z ] } );
		await page.waitForTimeout( v.wait ?? 2500 );
		if ( process.env.PROBE ) console.log( 'probe', name, JSON.stringify( await page.evaluate( process.env.PROBE ) ) );
		const out = `${ PREFIX }${ name }.png`;
		if ( WORKER ) {

			const b64 = await page.evaluate( () => new Promise( ( res ) => { const c = __app.engine.canvas; requestAnimationFrame( () => requestAnimationFrame( () => { const o = document.createElement( 'canvas' ); o.width = c.width; o.height = c.height; o.getContext( '2d' ).drawImage( c, 0, 0 ); res( o.toDataURL( 'image/png' ).split( ',' )[ 1 ] ); } ) ); } ) );
			( await import( 'node:fs' ) ).writeFileSync( out, Buffer.from( b64, 'base64' ) );

		} else await page.screenshot( { path: out } );
		console.log( 'saved', out );

	}

} finally {

	await browser.close();
	await server.close();

}
