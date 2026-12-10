// Review shots of the craft with a camera placed in the HULL frame (metres, +x starboard, +y up, forward -z).
//   node tools/ship/shots.mjs [view ...]       views come from tools/ship/views.mjs (default: all)
//   env: VW / VH viewport (1920 x 1080), OUT file prefix, PORT (5233), PROBE js evaluated in the page after the settle
// Run it through the CPU lock, one browser at a time.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '../..' );
const W = + ( process.env.VW || 1920 ), H = + ( process.env.VH || 1080 );
const PREFIX = process.env.OUT || '/tmp/ru_ship/shot_';
const { VIEWS } = await import( pathToFileURL( resolve( root, process.env.VIEWS || 'tools/ship/views.mjs' ) ).href );
const names = process.argv.slice( 2 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: + ( process.env.PORT || 5233 ), strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text().slice( 0, 300 ) }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ server.config.server.port }/?scale=1` );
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
			if ( v.eval ) ( new Function( 'a', 's', 'V', v.eval ) )( a, s, V );

		}, v );
		await page.waitForTimeout( v.wait ?? 2500 );
		if ( process.env.PROBE ) console.log( 'probe', name, JSON.stringify( await page.evaluate( process.env.PROBE ) ) );
		const out = `${ PREFIX }${ name }.png`;
		await page.screenshot( { path: out } );
		console.log( 'saved', out );

	}

} finally {

	await browser.close();
	await server.close();

}
