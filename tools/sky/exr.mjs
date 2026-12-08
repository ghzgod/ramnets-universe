// Minimal OpenEXR scanline reader for the file the sky build uses: HALF or FLOAT channels, compression
// NONE, ZIPS or ZIP (NASA SVS milkyway_2020_4k.exr is ZIP, 16 scanlines per block). Returns
// { width, height, channels: { R: Float32Array, ... } }. Anything else throws.
import { inflateSync } from 'node:zlib';

function halfToFloat( h ) {

	const s = ( h & 0x8000 ) ? - 1 : 1, e = ( h >> 10 ) & 0x1f, m = h & 0x3ff;
	if ( e === 0 ) return s * Math.pow( 2, - 14 ) * ( m / 1024 );
	if ( e === 31 ) return m ? NaN : s * Infinity;
	return s * Math.pow( 2, e - 15 ) * ( 1 + m / 1024 );

}

export function readExr( buf ) {

	if ( buf.readUInt32LE( 0 ) !== 0x01312f76 ) throw new Error( 'not an EXR file' );
	const version = buf.readUInt32LE( 4 );
	if ( version & 0x1800 ) throw new Error( 'tiled or multipart EXR not supported' );
	let p = 8;
	const attrs = {};
	while ( buf[ p ] ) {

		let e = p; while ( buf[ e ] ) e ++;
		const name = buf.toString( 'latin1', p, e ); p = e + 1;
		e = p; while ( buf[ e ] ) e ++;
		const type = buf.toString( 'latin1', p, e ); p = e + 1;
		const size = buf.readUInt32LE( p ); p += 4;
		attrs[ name ] = { type, data: buf.subarray( p, p + size ) };
		p += size;

	}

	p ++;
	const win = attrs.dataWindow.data;
	const x0 = win.readInt32LE( 0 ), y0 = win.readInt32LE( 4 ), x1 = win.readInt32LE( 8 ), y1 = win.readInt32LE( 12 );
	const width = x1 - x0 + 1, height = y1 - y0 + 1;
	const compression = attrs.compression.data[ 0 ];
	if ( compression > 3 ) throw new Error( 'EXR compression ' + compression + ' not supported' );
	const linesPerBlock = compression === 3 ? 16 : 1;

	const chans = [];
	const cl = attrs.channels.data;
	for ( let q = 0; cl[ q ]; ) {

		let e = q; while ( cl[ e ] ) e ++;
		const name = cl.toString( 'latin1', q, e ); q = e + 1;
		const pixelType = cl.readInt32LE( q ); q += 16;
		chans.push( { name, pixelType, bytes: pixelType === 1 ? 2 : 4 } );

	}

	const blocks = Math.ceil( height / linesPerBlock );
	const offsets = [];
	for ( let i = 0; i < blocks; i ++ ) offsets.push( Number( buf.readBigUInt64LE( p + i * 8 ) ) );
	const out = {};
	for ( const c of chans ) out[ c.name ] = new Float32Array( width * height );
	const rowBytes = chans.reduce( ( a, c ) => a + c.bytes * width, 0 );

	for ( const off of offsets ) {

		const y = buf.readInt32LE( off ) - y0, size = buf.readUInt32LE( off + 4 );
		const lines = Math.min( linesPerBlock, height - y );
		const raw = buf.subarray( off + 8, off + 8 + size );
		let data;
		if ( compression === 0 || size === lines * rowBytes ) data = raw;
		else {

			const t = inflateSync( raw );
			for ( let i = 1; i < t.length; i ++ ) t[ i ] = ( t[ i - 1 ] + t[ i ] - 128 ) & 255;
			data = Buffer.alloc( t.length );
			const half = ( t.length + 1 ) >> 1;
			for ( let i = 0, a = 0, b = half; i < t.length; i += 2, a ++, b ++ ) {

				data[ i ] = t[ a ];
				if ( i + 1 < t.length ) data[ i + 1 ] = t[ b ];

			}

		}

		let q = 0;
		for ( let l = 0; l < lines; l ++ ) {

			for ( const c of chans ) {

				const dst = out[ c.name ], base = ( y + l ) * width;
				for ( let x = 0; x < width; x ++, q += c.bytes ) dst[ base + x ] = c.bytes === 2 ? halfToFloat( data.readUInt16LE( q ) ) : data.readFloatLE( q );

			}

		}

	}

	return { width, height, channels: out };

}
