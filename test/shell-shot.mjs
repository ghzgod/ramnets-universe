// Screenshot of the running app (Vite dev server + headless Chrome with WebGPU).
//   node test/shell-shot.mjs [out.png] [width] [height] [query]     env POSE=yaw,pitch or x,y,z,yaw,pitch (radians) places the camera,
//   INNER=1 with WORLD views the body from the hole side (the lit side)
//   FREEZE=1 stops simulation time
//   LOOK=x,y,z aims it at a world point (after POSE's position); WORLD=index puts it DIST (default 8) units away from body `index` (outside and to the side), looking at it
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = process.argv[ 2 ] || '/tmp/ramnets_shell.png';
const W = Number( process.argv[ 3 ] || 1280 ), H = Number( process.argv[ 4 ] || 720 );
const query = process.argv[ 5 ] || '';
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: 5196, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:5196/${ query }` );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
	if ( process.env.FREEZE ) {

		await page.evaluate( () => {

			const w = __app.world, update = w.update.bind( w ), t = __app.timeM;
			w.update = ( dt ) => update( dt, t );

		} );

	}

	if ( process.env.POSE || process.env.LOOK || process.env.WORLD ) {

		await page.evaluate( ( [ pose, look, world, dist, inner ] ) => {

			const f = __app.fly;
			const v = pose ? pose.split( ',' ).map( Number ) : [];
			if ( v.length === 2 ) [ f.yaw, f.pitch ] = v;
			if ( v.length === 5 ) {

				f.camera.position.set( v[ 0 ], v[ 1 ], v[ 2 ] );
				[ f.yaw, f.pitch ] = [ v[ 3 ], v[ 4 ] ];

			}

			if ( world !== '' ) {

				// stand outside the body and off to the side along its orbit
				const b = __app.world.bodies[ Number( world ) ];
				const out = b.position.clone().normalize();
				const side = new b.position.constructor( out.z, 0, - out.x ); // along the orbit: the terminator shows, the hole is off to one side
				f.camera.position.copy( b.position ).addScaledVector( out, dist * ( inner ? - 0.7 : 0.55 ) ).addScaledVector( side, dist * ( inner ? 0.5 : 0.85 ) );
				look = b.position.toArray().join( ',' );

			}

			if ( look ) {

				const t = look.split( ',' ).map( Number ), c = f.camera.position;
				const d = [ t[ 0 ] - c.x, t[ 1 ] - c.y, t[ 2 ] - c.z ], l = Math.hypot( ...d );
				f.yaw = Math.atan2( - d[ 0 ], - d[ 2 ] );
				f.pitch = Math.asin( d[ 1 ] / l );

			}

			f.velocity.set( 0, 0, 0 );
			f.apply();

		}, [ process.env.POSE || '', process.env.LOOK || '', process.env.WORLD ?? '', Number( process.env.DIST || 8 ), !! process.env.INNER ] );

	}

	// ship / camera mode (src/ship): MODE=explore|chase|cockpit, THROTTLE=0..1 (forces the plume; the craft does not
	// accelerate), RCS=x,y,z torque command, SHIP=x,y,z[,yawDeg,pitchDeg,rollDeg], SHIPVEL=x,y,z, WAIT=ms
	const env = process.env;
	if ( env.SHIP ) {

		await page.evaluate( ( a ) => {

			const s = __app.ship, E = __app.fly.camera.rotation.constructor, V = s.position.constructor;
			s.position.set( a[ 0 ], a[ 1 ], a[ 2 ] );
			if ( a.length > 3 ) s.quaternion.setFromEuler( new E( ( a[ 4 ] || 0 ) * Math.PI / 180, a[ 3 ] * Math.PI / 180, ( a[ 5 ] || 0 ) * Math.PI / 180, 'YXZ' ) );
			else s.lookAt( new V( 0, 0, 0 ) );

		}, env.SHIP.split( ',' ).map( Number ) );

	}

	if ( env.SHIPVEL ) await page.evaluate( ( v ) => __app.ship.velocity.set( ...v ), env.SHIPVEL.split( ',' ).map( Number ) );
	if ( env.MODE ) await page.evaluate( ( m ) => __app.setMode( m ), env.MODE );
	if ( env.THROTTLE !== undefined || env.RCS ) await page.evaluate( ( [ t, r ] ) => { __app.shipControl.forced = { throttle: t, rcs: r }; }, [ Number( env.THROTTLE || 0 ), env.RCS ? env.RCS.split( ',' ).map( Number ) : null ] );

	await page.waitForTimeout( 1500 + Number( env.WAIT || 0 ) );
	await page.screenshot( { path: out } );
	console.log( await page.evaluate( () => JSON.stringify( { frame: __app.engine.frame, gpuMs: __app.gpuMs, scale: __app.renderScale, fps: __app.ui.frameMeter.fps } ) ) );
	console.log( 'exposure', await page.evaluate( async () => { const { readBuffer } = await import( '/src/engine/gpu/Readback.js' ); return new Float32Array( await readBuffer( __app.post.exposure, 4 ) )[ 0 ]; } ) );
	console.log( 'saved', out );

} finally {

	await browser.close();
	await server.close();

}
