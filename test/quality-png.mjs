import { inflateSync } from 'node:zlib';
// PNG decode and image statistics for the quality shots
// minimal PNG decoder (8-bit RGBA / RGB, non-interlaced): { w, h, px } with 4 bytes per pixel
export function decodePNG( buf ) {

	let p = 8, w = 0, h = 0, ct = 6;
	const idat = [];
	while ( p < buf.length ) {

		const len = buf.readUInt32BE( p ), type = buf.toString( 'latin1', p + 4, p + 8 );
		if ( type === 'IHDR' ) { w = buf.readUInt32BE( p + 8 ); h = buf.readUInt32BE( p + 12 ); ct = buf[ p + 17 ]; }
		if ( type === 'IDAT' ) idat.push( buf.subarray( p + 8, p + 8 + len ) );
		p += 12 + len;

	}

	const bpp = ct === 6 ? 4 : 3, raw = inflateSync( Buffer.concat( idat ) ), stride = w * bpp;
	const out = Buffer.alloc( w * h * 4 ), cur = Buffer.alloc( stride ), prev = Buffer.alloc( stride );
	for ( let y = 0; y < h; y ++ ) {

		const f = raw[ y * ( stride + 1 ) ];
		for ( let x = 0; x < stride; x ++ ) {

			const v = raw[ y * ( stride + 1 ) + 1 + x ], a = x >= bpp ? cur[ x - bpp ] : 0, b = prev[ x ], c = x >= bpp ? prev[ x - bpp ] : 0;
			let r = v;
			if ( f === 1 ) r = v + a; else if ( f === 2 ) r = v + b; else if ( f === 3 ) r = v + ( ( a + b ) >> 1 );
			else if ( f === 4 ) { const pp = a + b - c, pa = Math.abs( pp - a ), pb = Math.abs( pp - b ), pc = Math.abs( pp - c ); r = v + ( pa <= pb && pa <= pc ? a : pb <= pc ? b : c ); }
			cur[ x ] = r & 255;

		}

		for ( let x = 0; x < w; x ++ ) { out[ ( y * w + x ) * 4 ] = cur[ x * bpp ]; out[ ( y * w + x ) * 4 + 1 ] = cur[ x * bpp + 1 ]; out[ ( y * w + x ) * 4 + 2 ] = cur[ x * bpp + 2 ]; out[ ( y * w + x ) * 4 + 3 ] = 255; }
		cur.copy( prev );

	}

	return { w, h, px: out };

}

// share of pixels at 255 in any channel (the HUD text strip is skipped), mean b / r of a patch
export function clipShare( img ) {

	let n = 0, c = 0;
	for ( let y = 30; y < img.h; y ++ ) for ( let x = 0; x < img.w; x ++ ) { const i = ( y * img.w + x ) * 4; n ++; if ( img.px[ i ] === 255 || img.px[ i + 1 ] === 255 || img.px[ i + 2 ] === 255 ) c ++; }
	return c / n;

}

export function patchBR( img, x0, y0, x1, y1 ) {

	let r = 0, b = 0;
	for ( let y = y0; y < y1; y ++ ) for ( let x = x0; x < x1; x ++ ) { const i = ( y * img.w + x ) * 4; r += img.px[ i ]; b += img.px[ i + 2 ]; }
	return b / Math.max( r, 1 );

}


// share of pixels with every channel >= 240 (washed to white; the HUD strip is skipped)
export function whiteShare( img ) {

	let n = 0, c = 0;
	for ( let y = 30; y < img.h; y ++ ) for ( let x = 0; x < img.w; x ++ ) { const i = ( y * img.w + x ) * 4; n ++; if ( img.px[ i ] >= 240 && img.px[ i + 1 ] >= 240 && img.px[ i + 2 ] >= 240 ) c ++; }
	return c / n;

}

// local texture: mean absolute luma difference to the right neighbour over the pixels whose luma is >= lo (structure in the hot region)
export function hotTexture( img, lo = 180 ) {

	let s = 0, n = 0;
	for ( let y = 30; y < img.h; y ++ ) for ( let x = 0; x < img.w - 1; x ++ ) {

		const i = ( y * img.w + x ) * 4, j = i + 4;
		const l0 = 0.2126 * img.px[ i ] + 0.7152 * img.px[ i + 1 ] + 0.0722 * img.px[ i + 2 ];
		const l1 = 0.2126 * img.px[ j ] + 0.7152 * img.px[ j + 1 ] + 0.0722 * img.px[ j + 2 ];
		if ( l0 >= lo ) { s += Math.abs( l1 - l0 ); n ++; }

	}

	return { n, grad: n ? s / n : 0 };

}
