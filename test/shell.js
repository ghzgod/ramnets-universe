// Render shell test, run in headless Chrome by test/run.mjs (node test/run.mjs shell): boots the App,
// lets 60 frames run, then renders one more into a readable texture and checks the image.
import { App } from '../src/App.js';
import { Texture } from '../src/engine/gpu/Texture.js';
import { readTexture, readBuffer } from '../src/engine/gpu/Readback.js';
import { fromHalfFloat } from '../src/engine/math/DataUtils.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );

// half float RGBA texture -> { nan, max, mean luminance }
async function hdrStats( texture ) {

	const { data } = await readTexture( texture );
	const u = new Uint16Array( data );
	let nan = 0, max = 0, sum = 0, n = 0;
	for ( let i = 0; i < u.length; i += 4 ) {

		const r = fromHalfFloat( u[ i ] ), g = fromHalfFloat( u[ i + 1 ] ), b = fromHalfFloat( u[ i + 2 ] );
		if ( ! Number.isFinite( r + g + b ) ) {

			nan ++;
			continue;

		}

		max = Math.max( max, r, g, b );
		sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
		n ++;

	}

	return { nan, max, mean: sum / Math.max( n, 1 ) };

}

try {

	history.replaceState( null, '', '?mode=explore' ); // the app opens in the cockpit; these checks look at the free-fly view
	const app = new App( document.getElementById( 'app' ) );
	await app.init();
	const t0 = performance.now();
	const f0 = app.engine.frame;
	while ( app.engine.frame - f0 < 60 ) await new Promise( ( r ) => requestAnimationFrame( r ) );
	const intervalMs = ( performance.now() - t0 ) / 60;
	app.engine.stop();
	await new Promise( ( r ) => setTimeout( r, 100 ) );

	// one more frame into a texture we can read (the canvas texture can't be copied from)
	const w = app.engine.width, h = app.engine.height;
	const out = new Texture( { label: 'test output', width: w, height: h, format: app.post.outputFormat, usage: [ 'render', 'copySrc', 'sample' ] } );
	app.post.outputTexture = out;
	app._frame( 1 / 60 );
	const { data } = await readTexture( out );
	app.post.outputTexture = null;

	const px = new Uint8Array( data );
	const bgra = app.post.outputFormat.startsWith( 'bgra' );
	let black = 0, sum = 0, max = 0;
	const n = w * h;
	for ( let i = 0; i < n; i ++ ) {

		const r = px[ i * 4 + ( bgra ? 2 : 0 ) ], g = px[ i * 4 + 1 ], b = px[ i * 4 + ( bgra ? 0 : 2 ) ];
		const l = ( 0.2126 * r + 0.7152 * g + 0.0722 * b ) / 255;
		if ( r + g + b === 0 ) black ++;
		sum += l;
		if ( l > max ) max = l;

	}

	const mean = sum / n;
	const color = await hdrStats( app.color );
	const resolved = await hdrStats( app.post.taau.texture );

	check( 'canvas size', w === 1280 && h === 720, `${ w } x ${ h }` );
	check( 'not all black', black < n * 0.999 && max > 0.5, `${ ( 100 * black / n ).toFixed( 2 ) } % pure black, brightest ${ max.toFixed( 3 ) }` );
	// a night sky: dark on average (display-referred, sRGB encoded) but not empty
	check( 'mean luminance sane', mean > 0.01 && mean < 0.35, `${ mean.toFixed( 4 ) } (sRGB encoded)` );
	check( 'no NaN in traced color', color.nan === 0, `${ color.nan } non-finite texels, max ${ color.max.toFixed( 1 ) }, mean ${ color.mean.toFixed( 4 ) }` );
	check( 'no NaN in TAAU output', resolved.nan === 0, `${ resolved.nan } non-finite texels, max ${ resolved.max.toFixed( 1 ) }, mean ${ resolved.mean.toFixed( 4 ) }` );
	check( 'brightest star in range', color.max > 5 && color.max < 120, `${ color.max.toFixed( 1 ) } linear` );
	const ae = app.post.aeUniforms.fields;
	const exposure = new Float32Array( await readBuffer( app.post.exposure, 4 ) )[ 0 ];
	check( 'auto exposure in range', Number.isFinite( exposure ) && exposure >= ae.min.value - 1e-4 && exposure <= ae.max.value + 1e-4, `${ exposure.toFixed( 3 ) } (limits ${ ae.min.value } .. ${ ae.max.value }), internal ${ app.post._inW } x ${ app.post._inH }, scale ${ app.renderScale }` );
	check( 'frame time', true, `${ intervalMs.toFixed( 2 ) } ms per frame (rAF interval), GPU ${ ( app.gpuMs ?? 0 ).toFixed( 2 ) } ms` );
	window.__shell = { intervalMs, gpuMs: app.gpuMs, mean, black: black / n };
	window.__result = { checks };

} catch ( e ) {

	console.error( e );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
