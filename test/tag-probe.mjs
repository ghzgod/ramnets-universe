// Label glue probe: explore view, labels on, the fly camera yawing at a steady rate for N frames.
// Per tag and frame: the distance (CSS px) from the DRAWN position to the body's current unlensed projection, and whether the drawn
// position changed since the last frame. Also the median app.gpuMs. Usage: PROBE_PORT=5237 node test/tag-probe.mjs [label] [yawPerFrame]
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.PROBE_PORT || 5237 );
const label = process.argv[ 2 ] || 'run';
const YAW = Number( process.argv[ 3 ] || 0.02 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: 1440, height: 900 } } );
	page.on( 'pageerror', ( e ) => console.error( `[page exception] ${ e.message }` ) );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) console.error( `[page error] ${ m.text() }` ); } );
	await page.goto( `http://127.0.0.1:${ PORT }/?mode=explore&scale=1` );
	await page.waitForFunction( () => window.__app && window.__app.engine && window.__app.engine.frame > 5, null, { timeout: 60000 } );
	await page.evaluate( () => { __app.setLabels( true ); } );
	await page.waitForTimeout( 3000 );
	const res = await page.evaluate( ( yaw ) => new Promise( ( done ) => {

		const app = __app, cam = app.camera;
		const rec = new Map(); // name -> { err: [], changed: 0, n: 0, last: null, far: bool }
		const gpu = [];
		const comp = { sum: 0, n: 0 };
		let n = 0;
		const proj = ( b ) => {

			cam.updateMatrixWorld();
			const inv = new cam.matrixWorld.constructor().copy( cam.matrixWorld ).invert();
			const v = new cam.position.constructor().copy( b.position ).applyMatrix4( inv );
			if ( v.z > - 1e-4 ) return null;
			const lens = app.lens || [ 0, 0 ], W = innerWidth, H = innerHeight;
			const fy = ( H / 2 ) / Math.tan( cam.fov * Math.PI / 360 );
			return [ W / 2 * ( 1 + lens[ 0 ] ) + v.x / - v.z * fy, H / 2 * ( 1 - lens[ 1 ] ) - v.y / - v.z * fy ];

		};

		const drawn = () => {

			const tl = app.hud.tagLayer;
			if ( tl && tl.items ) return tl.items.map( ( t ) => ( { name: t.name, x: t.x, y: t.y, index: t.index } ) );
			return ( app.hud._lt || [] ).slice( 0, app.hud._ltN ).map( ( q ) => ( { name: q.name, x: q.x, y: q.y } ) );

		};

		const stat = new Map(); // name -> { sx, sy, n }: the static lensing offset of each tag, measured with the camera still
		const hole = proj( { position: new cam.position.constructor( 0, 0, 0 ) } );
		const tick = () => {

			n ++;
			if ( n <= 60 ) {

				if ( n > 30 ) for ( const t of app.tags ) {

					const p = proj( app.world.bodies[ t.index ] );
					if ( ! p ) continue;
					const q = stat.get( t.name ) || { sx: 0, sy: 0, n: 0 };
					q.sx += t.x - p[ 0 ]; q.sy += t.y - p[ 1 ]; q.n ++; stat.set( t.name, q );

				}

				requestAnimationFrame( tick );
				return;

			}

			if ( n > 63 ) {

				gpu.push( app.gpuMs ?? 0 );
				for ( const t of app.tags ) {

					const p = proj( app.world.bodies[ t.index ] );
					if ( ! p || p[ 0 ] < 0 || p[ 0 ] > innerWidth || p[ 1 ] < 0 || p[ 1 ] > innerHeight ) continue;
					const hd = hole ? Math.hypot( p[ 0 ] - hole[ 0 ], p[ 1 ] - hole[ 1 ] ) : 1e9;
					const q = stat.get( t.name );
					if ( hd > 250 && q ) { comp.sum += Math.hypot( t.x - p[ 0 ] - q.sx / q.n, t.y - p[ 1 ] - q.sy / q.n ); comp.n ++; }

				}

				for ( const d of drawn() ) {

					const idx = app.tags.find( ( t ) => t.name === d.name );
					if ( ! idx ) continue;
					const b = app.world.bodies[ idx.index ], p = proj( b );
					if ( ! p || p[ 0 ] < 0 || p[ 0 ] > innerWidth || p[ 1 ] < 0 || p[ 1 ] > innerHeight ) continue; // judged on screen only
					let r = rec.get( d.name );
					if ( ! r ) rec.set( d.name, r = { err: [], changed: 0, n: 0, last: null, hole: [], farErr: [] } );
					const q = stat.get( d.name );
					if ( ! q ) continue;
					r.err.push( Math.hypot( d.x - p[ 0 ] - q.sx / q.n, d.y - p[ 1 ] - q.sy / q.n ) ); // error against the projection plus the static lensing offset
					const hd = hole ? Math.hypot( p[ 0 ] - hole[ 0 ], p[ 1 ] - hole[ 1 ] ) : 1e9;
					r.hole.push( hd );
					if ( hd > 250 ) r.farErr.push( r.err[ r.err.length - 1 ] );
					if ( r.last ) { r.n ++; if ( d.x !== r.last[ 0 ] || d.y !== r.last[ 1 ] ) r.changed ++; }
					r.last = [ d.x, d.y ];

				}

			}

			if ( n < 183 ) { app.fly.yaw += yaw; requestAnimationFrame( tick ); return; }
			const rows = [];
			for ( const [ name, r ] of rec ) if ( r.n > 10 ) rows.push( { name, mean: r.err.reduce( ( a, b ) => a + b, 0 ) / r.err.length, max: Math.max( ...r.err ), far: r.farErr.length ? r.farErr.reduce( ( a, b ) => a + b, 0 ) / r.farErr.length : null, farMax: r.farErr.length ? Math.max( ...r.farErr ) : null, changedPct: 100 * r.changed / r.n, holeMin: Math.min( ...r.hole ), samples: r.err.length } );
			gpu.sort( ( a, b ) => a - b );
			done( { computed: comp.n ? comp.sum / comp.n : NaN, rows, gpuMedian: gpu[ gpu.length >> 1 ], tagLayer: !! app.hud.tagLayer } );

		};

		requestAnimationFrame( tick );

	} ), YAW );
	console.log( `== ${ label } (tagLayer ${ res.tagLayer }) yaw ${ YAW }/frame` );
	for ( const r of res.rows ) console.log( `${ r.name.padEnd( 20 ) } mean ${ r.mean.toFixed( 2 ) }px max ${ r.max.toFixed( 2 ) } changed ${ r.changedPct.toFixed( 0 ) }% farMean ${ r.far === null ? '-' : r.far.toFixed( 2 ) } farMax ${ r.farMax === null ? '-' : r.farMax.toFixed( 1 ) } n ${ r.samples }` );
	const far = res.rows.filter( ( r ) => r.far !== null );
	const m = ( a, k ) => a.length ? a.reduce( ( s, r ) => s + r[ k ], 0 ) / a.length : NaN;
	console.log( `away from the hole (>250 px): ${ far.length } tags, mean err ${ m( far, 'far' ).toFixed( 2 ) } px, mean changed ${ m( far, 'changedPct' ).toFixed( 0 ) }%; all: mean err ${ m( res.rows, 'mean' ).toFixed( 2 ) }, changed ${ m( res.rows, 'changedPct' ).toFixed( 0 ) }%` );
	console.log( `computed tags (app.tags) vs projection, away from the hole: mean err ${ res.computed.toFixed( 2 ) } px` );
	console.log( `gpuMs median ${ res.gpuMedian?.toFixed( 2 ) }` );

} finally {

	await browser.close();
	await server.close();

}
