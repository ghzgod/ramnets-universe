// Planet design shots through the running app (Vite + headless Chrome with WebGPU).
//   node test/planet-shots.mjs shots [outDir] [forks]   one png per home planet ( about 4 radii, lit side, interface hidden ),
//                                                        a wide shot from the start pose and a contact sheet ( forks too with `forks` )
//   node test/planet-shots.mjs gpu                       app gpuMs in the default explore view, 1280 x 720, dpr 1, scale 1
//   node test/planet-shots.mjs table                     repo, archetype, ring, hue of the home system
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const cmd = process.argv[ 2 ] || 'shots';
const outDir = process.argv[ 3 ] && process.argv[ 3 ] !== 'forks' ? process.argv[ 3 ] : resolve( import.meta.dirname, '.shots/planets_v4' );
const withForks = process.argv.includes( 'forks' );
const PORT = Number( process.env.TEST_PORT || 5261 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );

async function open( W, H ) {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[page exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ PORT }/?scale=1&dpr=1` );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
	return page;

}

async function hideUI( page ) {

	await page.evaluate( () => {

		const c = document.querySelector( 'canvas' );
		for ( let el = c; el && el !== document.body; el = el.parentElement ) for ( const sib of el.parentElement.children ) if ( sib !== el && sib.tagName !== 'SCRIPT' ) sib.style.display = 'none';
		if ( __app.hud ) __app.hud.hidden = true;

	} );

}

try {

	if ( cmd === 'gpu' ) {

		const page = await open( 1280, 720 );
		await page.evaluate( () => { __app.adaptive = false; } );
		await page.waitForTimeout( 6000 );
		const v = [];
		for ( let i = 0; i < 12; i ++ ) { v.push( await page.evaluate( () => __app.gpuMs ) ); await page.waitForTimeout( 1000 ); }
		const sorted = [ ...v ].sort( ( a, b ) => a - b ); console.log( "gpuMs median", sorted[ 6 ].toFixed( 2 ), JSON.stringify( v.map( ( x ) => +x.toFixed( 1 ) ) ), 'scale', await page.evaluate( () => __app.renderScale ) );

	} else if ( cmd === 'table' ) {

		const page = await open( 800, 450 );
		const rows = await page.evaluate( () => __app.world.bodies.filter( ( b ) => b.kind === 'planet' || b.kind === 'fork' ).map( ( b ) => [ b.kind, b.repo.name, b.params.archetype, b.params.ring ? 'ring' : '-', b.params.hue.toFixed( 3 ) ].join( '\t' ) ) );
		console.log( rows.join( '\n' ) );

	} else {

		mkdirSync( outDir, { recursive: true } );
		const page = await open( 1280, 720 );
		await hideUI( page );
		await page.evaluate( () => { const w = __app.world, u = w.update.bind( w ), t = __app.timeM; w.update = ( dt ) => u( dt, t ); } );
		const list = await page.evaluate( () => __app.world.bodies.map( ( b, i ) => ( { i, kind: b.kind, name: b.repo ? b.repo.name : b.login, arch: b.params.archetype } ) ).filter( ( b ) => b.kind === 'planet' || ( b.kind === 'fork' ) ) );
		const files = [];
		await page.waitForTimeout( 1500 );
		writeFileSync( join( outDir, 'system_wide.png' ), await page.screenshot() );
		const only = process.env.ONLY ? process.env.ONLY.split( ',' ) : null; // ONLY=city,gas limits the run to those archetypes
		for ( const b of list ) {

			if ( b.kind === 'fork' && ! withForks ) continue;
			if ( only && ! only.includes( b.arch ) ) continue;
			for ( const lit of b.arch === 'city' ? [ 0.8, - 0.8 ] : [ 0.8 ] ) {

				await page.evaluate( ( [ i, l, rad ] ) => {

					const f = __app.fly, w = __app.world, body = w.bodies[ i ], V = body.position.constructor;
					const out = body.position.clone().normalize(), side = new V( out.z, 0, - out.x );
					const dir = out.clone().multiplyScalar( - l ).addScaledVector( side, 0.5 ).add( new V( 0, 0.12, 0 ) ).normalize();
					f.camera.position.copy( body.position ).addScaledVector( dir, body.radius * ( rad ) );
					const d = body.position.clone().sub( f.camera.position ), len = d.length();
					f.yaw = Math.atan2( - d.x, - d.z ); f.pitch = Math.asin( d.y / len );
					f.velocity.set( 0, 0, 0 ); f.apply();
					__app._havePrevCam = false; // a teleport is not a plunge through the hole

				}, [ b.i, lit, Number( process.env.RADII ) || 4 ] );
				await page.waitForTimeout( 1400 );
				const name = `${ b.kind === 'fork' ? 'fork' : 'planet' }_${ String( b.i ).padStart( 2, '0' ) }_${ b.name.replace( /[^A-Za-z0-9_-]/g, '_' ) }_${ b.arch }${ lit < 0 ? '_night' : '' }.png`;
				writeFileSync( join( outDir, name ), await page.screenshot() );
				if ( lit > 0 ) files.push( { name, label: `${ b.name } ${ b.arch }`, data: ( await page.screenshot( { type: 'jpeg', quality: 80 } ) ).toString( 'base64' ) } );
				console.log( name );

			}

		}

		// contact sheet: 4 columns of 640 x 360 tiles
		const sheet = await browser.newPage( { viewport: { width: 800, height: 600 } } );
		const res = await sheet.evaluate( async ( items ) => {

			// uniqueness features: the planet's disc ( 100 x 100 at the image centre, 32 x 32 ) in Lab: mean, spread, texture energy, lightness histogram
			const small = document.createElement( 'canvas' ); small.width = 32; small.height = 32;
			const sctx = small.getContext( '2d', { willReadFrequently: true } );
			const lin = ( c ) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ); };
			const lab = ( r, g, b ) => {

				const R = lin( r ), G = lin( g ), B = lin( b );
				const f = ( t ) => t > 0.008856 ? Math.cbrt( t ) : 7.787 * t + 16 / 116;
				const x = f( ( 0.4124 * R + 0.3576 * G + 0.1805 * B ) / 0.95047 ), y = f( 0.2126 * R + 0.7152 * G + 0.0722 * B ), z = f( ( 0.0193 * R + 0.1192 * G + 0.9505 * B ) / 1.08883 );
				return [ 116 * y - 16, 500 * ( x - y ), 200 * ( y - z ) ];

			};

			const feats = [];
			const feature = ( img ) => {

				sctx.drawImage( img, 640 - 135, 360 - 135, 270, 270, 0, 0, 32, 32 );
				const d = sctx.getImageData( 0, 0, 32, 32 ).data, px = [];
				for ( let j = 0; j < 32; j ++ ) for ( let i = 0; i < 32; i ++ ) if ( Math.hypot( i - 15.5, j - 15.5 ) < 14 ) px.push( [ i, j, ...lab( d[ ( j * 32 + i ) * 4 ], d[ ( j * 32 + i ) * 4 + 1 ], d[ ( j * 32 + i ) * 4 + 2 ] ) ] );
				const n = px.length, mean = [ 0, 1, 2 ].map( ( c ) => px.reduce( ( a, p ) => a + p[ 2 + c ], 0 ) / n );
				const sd = [ 0, 1, 2 ].map( ( c ) => Math.sqrt( px.reduce( ( a, p ) => a + ( p[ 2 + c ] - mean[ c ] ) ** 2, 0 ) / n ) );
				let tex = 0, tc = 0;
				const at = ( i, j ) => lab( d[ ( j * 32 + i ) * 4 ], d[ ( j * 32 + i ) * 4 + 1 ], d[ ( j * 32 + i ) * 4 + 2 ] )[ 0 ];
				for ( const p of px ) if ( p[ 0 ] < 31 && p[ 1 ] < 31 ) { tex += Math.abs( at( p[ 0 ] + 1, p[ 1 ] ) - p[ 2 ] ) + Math.abs( at( p[ 0 ], p[ 1 ] + 1 ) - p[ 2 ] ); tc ++; }
				const hist = new Array( 6 ).fill( 0 );
				for ( const p of px ) hist[ Math.min( 5, Math.floor( p[ 2 ] / 16.7 ) ) ] += 1 / n;
				return { mean, sd, tex: tex / Math.max( tc, 1 ), hist };

			};

			const cols = 4, w = 480, h = 270, rows = Math.ceil( items.length / cols );
			const cv = document.createElement( 'canvas' ); cv.width = cols * w; cv.height = rows * h;
			const ctx = cv.getContext( '2d' ); ctx.fillStyle = '#000'; ctx.fillRect( 0, 0, cv.width, cv.height );
			for ( let k = 0; k < items.length; k ++ ) {

				const img = new Image(); img.src = 'data:image/jpeg;base64,' + items[ k ].data; await img.decode();
				const x = ( k % cols ) * w, y = Math.floor( k / cols ) * h;
				ctx.drawImage( img, x, y, w, h );
				feats.push( feature( img ) );
				ctx.font = '14px sans-serif'; ctx.fillStyle = '#fff'; ctx.fillText( items[ k ].label, x + 8, y + h - 8 );

			}

			const dist = ( a, b ) => Math.sqrt( a.mean.reduce( ( t, m, c ) => t + ( m - b.mean[ c ] ) ** 2, 0 ) + 0.5 * a.sd.reduce( ( t, m, c ) => t + ( m - b.sd[ c ] ) ** 2, 0 ) + 4 * ( a.tex - b.tex ) ** 2 + 60 * a.hist.reduce( ( t, m, c ) => t + ( m - b.hist[ c ] ) ** 2, 0 ) );
			const pairs = [];
			for ( let i = 0; i < items.length; i ++ ) for ( let j = i + 1; j < items.length; j ++ ) pairs.push( { a: items[ i ].label, b: items[ j ].label, d: +dist( feats[ i ], feats[ j ] ).toFixed( 1 ) } );
			pairs.sort( ( x, y ) => x.d - y.d );
			return { png: cv.toDataURL( 'image/png' ).split( ',' )[ 1 ], closest: pairs.slice( 0, 8 ) };

		}, files.map( ( f ) => ( { label: f.label, data: f.data } ) ) );
		writeFileSync( join( outDir, ( only ? 'partial_' : '' ) + ( withForks ? 'contact_sheet_all.png' : 'contact_sheet.png' ) ), Buffer.from( res.png, 'base64' ) );
		console.log( 'closest pairs ( Lab mean + spread + texture + histogram distance, higher = more different )' );
		for ( const c of res.closest ) console.log( ' ', c.d, c.a, '|', c.b );

	}

} finally {

	await browser.close();
	await server.close();

}
