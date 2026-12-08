// Sky bake test, run in headless Chrome by test/run.mjs (node test/run.mjs sky): bakes the real sky into a
// 2048 cube and checks the bright star statistics, Sirius's position and NaNs.
import { GPU } from '../src/engine/gpu/GPU.js';
import { readTexture } from '../src/engine/gpu/Readback.js';
import { fromHalfFloat } from '../src/engine/math/DataUtils.js';
import '../src/engine/render/Frame.js'; // registers the frame uniform block that group 0 of every shader declares
import { Starfield } from '../src/render/Starfield.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );

// J2000 RA / Dec -> world direction, ( x, y, z ) = ( X, Z, -Y ) of the equatorial frame
function worldDir( raDeg, decDeg ) {

	const a = raDeg * Math.PI / 180, d = decDeg * Math.PI / 180;
	return [ Math.cos( d ) * Math.cos( a ), Math.sin( d ), - Math.cos( d ) * Math.sin( a ) ];

}

// direction -> [ face, texel x, texel y ] (continuous), the hardware cube convention
function project( d, size ) {

	const a = d.map( Math.abs );
	let f, u, v;
	if ( a[ 0 ] >= a[ 1 ] && a[ 0 ] >= a[ 2 ] ) { f = d[ 0 ] > 0 ? 0 : 1; u = d[ 0 ] > 0 ? - d[ 2 ] / a[ 0 ] : d[ 2 ] / a[ 0 ]; v = - d[ 1 ] / a[ 0 ]; }
	else if ( a[ 1 ] >= a[ 2 ] ) { f = d[ 1 ] > 0 ? 2 : 3; u = d[ 0 ] / a[ 1 ]; v = d[ 1 ] > 0 ? d[ 2 ] / a[ 1 ] : - d[ 2 ] / a[ 1 ]; }
	else { f = d[ 2 ] > 0 ? 4 : 5; u = d[ 2 ] > 0 ? d[ 0 ] / a[ 2 ] : - d[ 0 ] / a[ 2 ]; v = - d[ 1 ] / a[ 2 ]; }
	return [ f, ( u * 0.5 + 0.5 ) * size, ( v * 0.5 + 0.5 ) * size ];

}

try {

	await GPU.init();
	const errors = [];
	GPU.device.addEventListener( 'uncapturederror', ( e ) => errors.push( e.error.message ) );
	GPU.device.pushErrorScope( 'validation' );
	const sky = new Starfield( { seed: 0, size: 2048, base: '/sky/' } );
	await sky.bake();
	const scopeError = await GPU.device.popErrorScope();
	check( 'bake completes without WebGPU errors', ! scopeError && ! errors.length, `${ scopeError ? scopeError.message : errors.join( '; ' ) || 'none' }, ${ sky.bakeMs.toFixed( 0 ) } ms ( CPU prep + GPU, size ${ sky.size } )` );

	const size = sky.size;
	const faces = [];
	let nan = 0, above1 = 0, max = 0;
	for ( let f = 0; f < 6; f ++ ) {

		const { data } = await readTexture( sky.texture, { layer: f } );
		const u = new Uint16Array( data );
		const px = new Float32Array( size * size * 3 );
		for ( let i = 0, o = 0; i < u.length; i += 4, o += 3 ) {

			const r = fromHalfFloat( u[ i ] ), g = fromHalfFloat( u[ i + 1 ] ), b = fromHalfFloat( u[ i + 2 ] );
			if ( ! Number.isFinite( r + g + b ) ) { nan ++; continue; }
			px[ o ] = r; px[ o + 1 ] = g; px[ o + 2 ] = b;
			const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			if ( l > 1 ) above1 ++;
			if ( l > max ) max = l;

		}

		faces.push( px );

	}

	check( 'no NaN', nan === 0, `${ nan } non-finite texels` );
	check( 'texels above 1.0 linear: low hundreds or below', above1 <= 400, `${ above1 } of ${ 6 * size * size }, max luminance ${ max.toFixed( 1 ) }` );

	// Sirius, RA 6h45m08.9s, Dec -16d42m58s
	const ra = ( 6 + 45 / 60 + 8.9 / 3600 ) * 15, dec = - ( 16 + 42 / 60 + 58 / 3600 );
	const [ f, tx, ty ] = project( worldDir( ra, dec ), size );
	const px = faces[ f ];
	let best = - 1, bx = 0, by = 0;
	const R = 6;
	for ( let y = Math.max( 0, Math.floor( ty ) - R ); y <= Math.min( size - 1, Math.floor( ty ) + R ); y ++ ) for ( let x = Math.max( 0, Math.floor( tx ) - R ); x <= Math.min( size - 1, Math.floor( tx ) + R ); x ++ ) {

		const o = ( y * size + x ) * 3, l = 0.2126 * px[ o ] + 0.7152 * px[ o + 1 ] + 0.0722 * px[ o + 2 ];
		if ( l > best ) { best = l; bx = x; by = y; }

	}

	const off = Math.hypot( bx + 0.5 - tx, by + 0.5 - ty );
	check( 'Sirius is the brightest texel of its neighbourhood', off <= 1.0 && best > 15 && best < 80, `face ${ f }, expected texel ( ${ tx.toFixed( 1 ) }, ${ ty.toFixed( 1 ) } ), brightest ( ${ bx }, ${ by } ) = ${ best.toFixed( 1 ) } linear, ${ off.toFixed( 2 ) } texel away` );

	// a V = 6 star level: texels above 0.05 outside the band are the catalog stars; count must be a few thousand at most
	let bright = 0;
	for ( const p of faces ) for ( let i = 0; i < p.length; i += 3 ) if ( 0.2126 * p[ i ] + 0.7152 * p[ i + 1 ] + 0.0722 * p[ i + 2 ] > 0.5 ) bright ++;
	check( 'bright star texels ( > 0.5 linear ) are few', bright < 30000, `${ bright } texels` );

	// the home sky is unrotated, another seed rotates the lookup
	check( 'seed 0 is the identity rotation', sky.view.fields.row0.value[ 0 ] === 1 && sky.view.fields.row1.value[ 1 ] === 1 && sky.view.fields.row2.value[ 2 ] === 1, 'rows 1 0 0 / 0 1 0 / 0 0 1' );
	sky.setSeed( 7 );
	const r = sky.view.fields;
	const det = ( a, b, c ) => a[ 0 ] * ( b[ 1 ] * c[ 2 ] - b[ 2 ] * c[ 1 ] ) - a[ 1 ] * ( b[ 0 ] * c[ 2 ] - b[ 2 ] * c[ 0 ] ) + a[ 2 ] * ( b[ 0 ] * c[ 1 ] - b[ 1 ] * c[ 0 ] );
	check( 'seed 7 is a proper rotation', Math.abs( det( r.row0.value, r.row1.value, r.row2.value ) - 1 ) < 1e-5, `det ${ det( r.row0.value, r.row1.value, r.row2.value ).toFixed( 6 ) }` );
	window.__result = { checks };

} catch ( e ) {

	console.error( e );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
