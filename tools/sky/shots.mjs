// Screenshots of the real sky: node tools/sky/shots.mjs [size]   (size = cube face size, default what the app uses)
// Saves /tmp/ramnets_sky_<name>.png for the galactic centre, the north galactic pole and Orion.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '../..' );
const eq = ( raDeg, decDeg ) => {

	const a = raDeg * Math.PI / 180, d = decDeg * Math.PI / 180;
	return [ Math.cos( d ) * Math.cos( a ), Math.sin( d ), - Math.cos( d ) * Math.sin( a ) ];

};

// camera yaw / pitch (FlyCamera: forward = ( -sin yaw cos pitch, sin pitch, -cos yaw cos pitch )) looking at a world direction
const pose = ( [ x, y, z ] ) => [ Math.atan2( - x, - z ), Math.asin( y ) ];
const shots = [
	{ name: 'galactic_centre', look: eq( 266.4, - 28.94 ) },
	{ name: 'high_latitude', look: eq( 192.86, 27.13 ) },
	// cube edge and corner directions inside the band (face seams must not show)
	{ name: 'seam_edge', look: [ 0, - 0.7071, 0.7071 ] },
	{ name: 'seam_corner', look: [ - 0.57735, - 0.57735, 0.57735 ] },
	// the camera looks toward Orion through the hole; turn the sky half a turn about y so Orion sits behind the camera's forward axis
	{ name: 'orion', look: [ - 1, 1, - 1 ].map( ( s, i ) => s * eq( 83.8, - 5 )[ i ] ), rot: [ [ - 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, - 1 ] ] },
];

const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: 5197, strictPort: true } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [ '--enable-unsafe-webgpu' ] } );
try {

	const page = await browser.newPage( { viewport: { width: 1280, height: 720 } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[page ${ m.type() }] ${ m.text() }` ); } );
	await page.goto( 'http://127.0.0.1:5197/?seed=0' );
	await page.waitForFunction( () => window.__app && window.__app.engine.frame > 90, null, { timeout: 60000 } );
	for ( const s of shots ) {

		const [ yaw, pitch ] = pose( s.look );
		await page.evaluate( ( [ y, p, rot ] ) => {

			const f = __app.starfield.view.fields;
			const m = rot || [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
			f.row0.value = [ ...m[ 0 ], 0 ]; f.row1.value = [ ...m[ 1 ], 0 ]; f.row2.value = [ ...m[ 2 ], 0 ];
			__app.fly.yaw = y; __app.fly.pitch = p; __app.fly.apply();

		}, [ yaw, pitch, s.rot || null ] );
		await page.waitForTimeout( 2500 );
		await page.screenshot( { path: `/tmp/ramnets_sky_${ s.name }.png` } );
		console.log( 'saved', s.name, yaw.toFixed( 3 ), pitch.toFixed( 3 ) );

	}

} finally {

	await browser.close();
	await server.close();

}
