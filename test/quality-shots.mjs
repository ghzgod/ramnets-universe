// Image quality shots, stats and frame timing through the running app (Vite + headless Chrome with WebGPU).
//   node test/quality-shots.mjs shots [name ...]   writes /tmp/ramnets_q_<name>.png and prints clip / hue stats
//   node test/quality-shots.mjs time [view ...]    GPU frame time at 1920x1080 output (median, p95) at scale 1 and 0.6
// views: default edge above planet wormhole ergo fast crossing chase
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { decodePNG, clipShare, whiteShare, hotTexture, patchBR } from './quality-png.mjs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const A = 0.9;
const rho = ( r ) => Math.sqrt( r * r + A * A );
const FLIGHT = {
	ergo: { mode: 'chase', pose: { world: [ rho( 1.8 ), 0.12, 0 ], beta: 0.0, dir: [ - 1, 0, 0 ] }, freeze: true },
	fast: { mode: 'cockpit', pose: { world: [ 0, 1.5, rho( 20 ) ], beta: 0.8, dir: [ 0, - 0.07, - 1 ] }, freeze: true },
	crossing: { mode: 'cockpit', pose: { world: [ 4.5, 0.4, 0 ], beta: 0.35, dir: [ - 1, - 0.05, 0 ] }, freeze: false, until: true },
};

async function setView( page, name ) {

	if ( FLIGHT[ name ] ) {

		const shot = FLIGHT[ name ];
		await page.evaluate( ( [ m ] ) => __app.setMode( m ), [ shot.mode ] );
		await page.evaluate( ( [ s ] ) => {

			const app = __app, f = __flight;
			f.setPose( s.pose );
			const p = s.pose.world, d = s.pose.dir;
			app.ship.position.set( ...p );
			app.ship.lookAt( new app.ship.position.constructor( p[ 0 ] + d[ 0 ], p[ 1 ] + d[ 1 ], p[ 2 ] + d[ 2 ] ) );
			app.shipCamera.snapNext = true;
			if ( s.freeze ) f.advanceProper = () => f;

		}, [ shot ] );
		return;

	}

	if ( name === 'chase' ) { await page.evaluate( () => __app.setMode( 'chase' ) ); return; }
	await page.evaluate( ( n ) => {

		const f = __app.fly, V = f.camera.position.constructor;
		const look = ( c, t ) => { const d = [ t[ 0 ] - c.x, t[ 1 ] - c.y, t[ 2 ] - c.z ], l = Math.hypot( ...d ); f.yaw = Math.atan2( - d[ 0 ], - d[ 2 ] ); f.pitch = Math.asin( d[ 1 ] / l ); };
		if ( n === 'edge' ) { f.camera.position.set( 0, 0.4, 40 ); look( f.camera.position, [ 0, 0, 0 ] ); }
		if ( n === 'above' ) { f.camera.position.set( 0, 40, 0.5 ); look( f.camera.position, [ 0, 0, 0 ] ); }
		if ( n === 'planet' || n === 'wormhole' ) {

			// the innermost planet outside the bright inner disk ( fast: about 3.5 units per second ), seen from the side
			const list = __app.world.bodies.filter( ( b ) => ( n === 'wormhole' ? b.kind === 'wormhole' : b.kind === 'planet' && b.position.length() > 9 ) );
			list.sort( ( a, b ) => a.position.length() - b.position.length() );
			const b = list[ 0 ], dist = n === 'wormhole' ? 12 : 7;
			const out = b.position.clone().normalize(), side = new V( out.z, 0, - out.x );
			if ( n === 'wormhole' ) f.camera.position.copy( b.position ).addScaledVector( out, dist * 0.55 ).addScaledVector( side, dist * 0.85 );
			else f.camera.position.copy( b.position ).addScaledVector( side, dist ).addScaledVector( out, - 1.5 ).add( new V( 0, 2, 0 ) );
			look( f.camera.position, b.position.toArray() );

		}

		f.velocity.set( 0, 0, 0 );
		f.apply();

	}, name );

}

async function open( browser, port, name, W, H, extra = '' ) {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ port }/?scale=1&dpr=1${ extra }` );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
	// the canvas alone: hide every element that is not on the canvas's own path
	await page.evaluate( () => {

		const c = document.querySelector( 'canvas' );
		for ( let el = c; el && el !== document.body; el = el.parentElement ) for ( const sib of el.parentElement.children ) if ( sib !== el && sib.tagName !== 'SCRIPT' ) sib.style.display = 'none';

	} );
	await page.evaluate( () => { if ( __app.hud ) __app.hud.hidden = true; } ); // no HUD tags in the quality shots
	await setView( page, name );
	// SET=name:value,... sets tracer parameters ( experiments )
	if ( process.env.SET ) await page.evaluate( ( kv ) => { for ( const e of kv.split( ',' ) ) { const [ k, v ] = e.split( ':' ); if ( k.startsWith( 'taau.' ) ) __app.post.taau.settings[ k.slice( 5 ) ].value = Number( v ); else __app.trace.params.set( k, Number( v ) ); } }, process.env.SET );
	return page;

}

const cmd = process.argv[ 2 ] || 'shots';
const ALL = [ 'default', 'edge', 'above', 'planet', 'wormhole', 'ergo', 'fast', 'crossing' ];
const names = process.argv.slice( 3 ).length ? process.argv.slice( 3 ) : ALL;
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: Number( process.env.TEST_PORT || 5247 ), strictPort: true } } );
await server.listen();
const port = server.config.server.port;
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	if ( cmd === 'shots' ) {

		for ( const name of names ) {

			const page = await open( browser, port, name, 1280, 720 );
			if ( FLIGHT[ name ]?.until ) await page.waitForFunction( () => __flight.state === 'crossing' && __flight.crossT > 0.2, null, { timeout: 60000, polling: 16 } );
			else await page.waitForTimeout( 3000 );
			const buf = await page.screenshot( { path: `/tmp/ramnets_q_${ name }.png` } );
			const img = decodePNG( buf );
			// hue of the two sides of the edge-on disk ( 1280 x 720: left of the shadow approaches, right recedes ), mean b / r after the tone map
			const extra = name === 'edge' ? { approachBR: +patchBR( img, 545, 300, 595, 345 ).toFixed( 3 ), recedeBR: +patchBR( img, 735, 300, 785, 345 ).toFixed( 3 ) } : {};
			const ex = await page.evaluate( async () => { const { readBuffer } = await import( '/src/engine/gpu/Readback.js' ); return new Float32Array( await readBuffer( __app.post.exposure, 4 ) )[ 0 ]; } );
			console.log( name, JSON.stringify( { clip255: +( clipShare( img ) * 100 ).toFixed( 3 ) + '%', white240: +( whiteShare( img ) * 100 ).toFixed( 2 ) + '%', exposure: +ex.toFixed( 4 ), hotGrad: +hotTexture( img ).grad.toFixed( 2 ), ...extra } ) );
			await page.close();

		}

	} else if ( cmd === 'raw' ) {

		// the tracer's own HDR output ( no TAA, no post ), Reinhard + gamma, to /tmp/ramnets_q_raw_<name>.png
		const { writeFileSync } = await import( 'node:fs' );
		for ( const name of names ) {

			const page = await open( browser, port, name, 1280, 720 );
			await page.waitForTimeout( 3000 );
			const b64 = await page.evaluate( async () => {

				const { readTexture } = await import( '/src/engine/gpu/Readback.js' );
				const { fromHalfFloat } = await import( '/src/engine/math/DataUtils.js' );
				const t = __app.trace.color;
				const { data } = await readTexture( t );
				const u = new Uint16Array( data ), w = t.width, h = t.height;
				const cv = document.createElement( 'canvas' ); cv.width = w; cv.height = h;
				const ctx = cv.getContext( '2d' ), im = ctx.createImageData( w, h );
				const ex = Number( new URLSearchParams( location.search ).get( 'rawexp' ) || 1 );
				for ( let i = 0; i < w * h; i ++ ) for ( let c = 0; c < 3; c ++ ) { const v = fromHalfFloat( u[ i * 4 + c ] ) * ex; im.data[ i * 4 + c ] = 255 * Math.pow( v / ( 1 + v ), 1 / 2.2 ); im.data[ i * 4 + 3 ] = 255; }
				ctx.putImageData( im, 0, 0 );
				return cv.toDataURL( 'image/png' ).split( ',' )[ 1 ];

			} );
			writeFileSync( `/tmp/ramnets_q_raw_${ name }.png`, Buffer.from( b64, 'base64' ) );
			console.log( 'raw', name );
			await page.close();

		}

	} else if ( cmd === 'hdr' ) {

		// luminance percentiles of the tracer's HDR output ( before the post chain ) for each view
		for ( const name of names ) {

			const page = await open( browser, port, name, 1280, 720 );
			await page.waitForTimeout( 3000 );
			const r = await page.evaluate( async () => {

				const { readTexture } = await import( '/src/engine/gpu/Readback.js' );
				const { fromHalfFloat } = await import( '/src/engine/math/DataUtils.js' );
				const { data } = await readTexture( __app.trace.color );
				const u = new Uint16Array( data ), l = [];
				for ( let i = 0; i < u.length; i += 4 ) l.push( 0.2126 * fromHalfFloat( u[ i ] ) + 0.7152 * fromHalfFloat( u[ i + 1 ] ) + 0.0722 * fromHalfFloat( u[ i + 2 ] ) );
				l.sort( ( a, b ) => a - b );
				const q = ( p ) => +l[ Math.floor( ( l.length - 1 ) * p ) ].toFixed( 3 );
				return { p10: q( 0.1 ), p50: q( 0.5 ), p90: q( 0.9 ), p99: q( 0.99 ), max: q( 1 ) };

			} );
			console.log( name, JSON.stringify( r ) );
			await page.close();

		}

	} else if ( cmd === 'passes' ) {

		// GPU time of each stage alone, at 1920x1080 output
		const name = names[ 0 ] === 'default' && process.argv.length < 4 ? 'default' : names[ 0 ];
		const page = await open( browser, port, name, 1920, 1080 );
		for ( const scale of [ 1, 0.6 ] ) {

			const r = await page.evaluate( async ( s ) => {

				const { GPU } = await import( '/src/engine/gpu/GPU.js' );
				const a = __app;
				a.engine.stop();
				await new Promise( ( r ) => setTimeout( r, 300 ) );
				a.setRenderScale( s );
				for ( let k = 0; k < 6; k ++ ) { a._frame( 1 / 60 ); await GPU.queue.onSubmittedWorkDone(); }
				const med = async ( fn ) => {

					const o = [];
					for ( let k = 0; k < 30; k ++ ) { GPU.beginFrame(); const t0 = performance.now(); fn(); GPU.submit(); await GPU.queue.onSubmittedWorkDone(); o.push( performance.now() - t0 ); }
					return +o.sort( ( x, y ) => x - y )[ 15 ].toFixed( 2 );

				};

				const out = { w: a.post._inW, h: a.post._inH };
				out.empty = await med( () => {} );
				out.trace = await med( () => a.trace.render( a.post._inW, a.post._inH ) );
				out.ship = await med( () => a.shipRenderer.render( a.camera, a.post._inW, a.post._inH ) );
				out.taau = await med( () => { a.post.taau.render(); } );
				out.postAll = await med( () => { a.post.render(); } );
				return out;

			}, scale );
			console.log( name, 'scale', scale, JSON.stringify( r ) );

		}

		await page.close();

	} else {

		for ( const name of ( process.argv.slice( 3 ).length ? process.argv.slice( 3 ) : [ 'default', 'chase' ] ) ) {

			const page = await open( browser, port, name, 1920, 1080 );
			for ( const scale of [ 1, 0.6 ] ) {

				const r = await page.evaluate( async ( s ) => {

					const a = __app;
					a.adaptive = false;
					a.setRenderScale( s );
					const { GPU } = await import( '/src/engine/gpu/GPU.js' );
					a.engine.stop();
					await new Promise( ( r ) => setTimeout( r, 300 ) );
					a.setRenderScale( s );
					const samples = [];
					for ( let k = 0; k < 140; k ++ ) {

						const t0 = performance.now();
						a._frame( 1 / 60 );
						await GPU.queue.onSubmittedWorkDone();
						samples.push( performance.now() - t0 );

					}

					const v = samples.slice( 20 ).sort( ( x, y ) => x - y );
					const ts = [];
					for ( let k = 0; k < 40; k ++ ) {

						GPU.beginFrame();
						const t0 = performance.now();
						a.trace.render( a.post._inW, a.post._inH );
						GPU.submit();
						await GPU.queue.onSubmittedWorkDone();
						ts.push( performance.now() - t0 );

					}

					ts.sort( ( x, y ) => x - y );
					return { n: v.length, median: v[ v.length >> 1 ], p95: v[ Math.floor( v.length * 0.95 ) ], trace: ts[ 20 ] };

				}, scale );
				console.log( name, 'scale', scale, JSON.stringify( { n: r.n, median: +r.median.toFixed( 2 ), p95: +r.p95.toFixed( 2 ), traceMedian: +r.trace.toFixed( 2 ) } ) );

			}

			await page.close();

		}

	}

} finally {

	await browser.close();
	await server.close();

}

function __app_ms( v ) { return v === undefined ? 0 : v.toFixed( 1 ); }
