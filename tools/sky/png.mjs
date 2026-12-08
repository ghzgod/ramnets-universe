// Tiny 8-bit RGB PNG writer with adaptive row filtering (no dependencies beyond node:zlib).
import { deflateSync, crc32 } from 'node:zlib';

function chunk( type, data ) {

	const head = Buffer.alloc( 8 );
	head.writeUInt32BE( data.length, 0 );
	head.write( type, 4, 'latin1' );
	const tail = Buffer.alloc( 4 );
	tail.writeUInt32BE( crc32( Buffer.concat( [ head.subarray( 4 ), data ] ) ) >>> 0, 0 );
	return Buffer.concat( [ head, data, tail ] );

}

function paeth( a, b, c ) {

	const p = a + b - c, pa = Math.abs( p - a ), pb = Math.abs( p - b ), pc = Math.abs( p - c );
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;

}

export function encodePngRGB( width, height, rgb ) {

	const bpp = 3, stride = width * bpp;
	const raw = Buffer.alloc( ( stride + 1 ) * height );
	const cand = [ 0, 1, 2, 3, 4 ].map( () => Buffer.alloc( stride ) );
	for ( let y = 0; y < height; y ++ ) {

		let best = 0, bestScore = Infinity;
		for ( let f = 0; f < 5; f ++ ) {

			const out = cand[ f ];
			let score = 0;
			for ( let i = 0; i < stride; i ++ ) {

				const x = rgb[ y * stride + i ];
				const a = i >= bpp ? rgb[ y * stride + i - bpp ] : 0;
				const b = y ? rgb[ ( y - 1 ) * stride + i ] : 0;
				const c = y && i >= bpp ? rgb[ ( y - 1 ) * stride + i - bpp ] : 0;
				const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ( a + b ) >> 1 : paeth( a, b, c );
				const v = ( x - pred ) & 255;
				out[ i ] = v;
				score += v < 128 ? v : 256 - v;

			}

			if ( score < bestScore ) { bestScore = score; best = f; }

		}

		raw[ y * ( stride + 1 ) ] = best;
		cand[ best ].copy( raw, y * ( stride + 1 ) + 1 );

	}

	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 ); ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8; ihdr[ 9 ] = 2;
	return Buffer.concat( [
		Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ] ),
		chunk( 'IHDR', ihdr ), chunk( 'IDAT', deflateSync( raw, { level: 9 } ) ), chunk( 'IEND', Buffer.alloc( 0 ) ),
	] );

}
