// Sky data build: node tools/sky/build.mjs
// Reads the downloaded raw data in tools/.cache/sky/ (fetch it with tools/sky/fetch.sh) and writes
//   public/sky/milkyway.png   6 cube faces of the star-free Milky Way, log encoded, 8 bit RGB atlas
//   public/sky/milkyway.json  atlas layout and the log encoding constants
//   public/sky/stars.bin      Float32Array, 8 floats per catalog star
//
// Frames. Source data is in J2000 equatorial coordinates (NASA SVS Deep Star Maps 2020, "celestial"
// variant: plate carree, centred on 0h right ascension, right ascension increasing to the LEFT, north
// (+90 deg) at the top row, pixel values are linear, relative, peak 1.0). The app's world is y up, so the
// equatorial frame ( X toward RA 0h Dec 0, Y toward RA 6h, Z toward the celestial north pole ) maps to
// world by ( x, y, z ) = ( X, Z, -Y ), a proper rotation. The celestial equator is then the world XZ
// plane, and the galactic plane (62.87 degrees from the equator) is tilted that much from the accretion
// disk plane. The atlas and stars.bin are both stored already in world coordinates, so the runtime
// samples them with plain world directions.
//
// Atlas layout: 3 x 2 cells, order +X -X +Y / -Y +Z -Z (the hardware cube order), each cell
// (FACE + 2 * GUTTER) square: a FACE x FACE face with a 1 texel gutter of true neighbouring-face data
// so bilinear filtering at face edges has no seam. Texel y runs down, face directions as faceDir below.
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readExr } from './exr.mjs';
import { encodePngRGB } from './png.mjs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '../..' );
const cache = resolve( root, 'tools/.cache/sky' );
const outDir = resolve( root, 'public/sky' );
mkdirSync( outDir, { recursive: true } );

const FACE = 512, GUTTER = 1, CELL = FACE + 2 * GUTTER, SS = 4;

// hardware cube convention (matches Starfield.js starsFaceDir), uv in -1..1, y down
function faceDir( face, u, v ) {

	let d;
	switch ( face ) {

		case 0: d = [ 1, - v, - u ]; break;
		case 1: d = [ - 1, - v, u ]; break;
		case 2: d = [ u, 1, v ]; break;
		case 3: d = [ u, - 1, - v ]; break;
		case 4: d = [ u, - v, 1 ]; break;
		default: d = [ - u, - v, - 1 ];

	}

	const l = Math.hypot( ...d );
	return [ d[ 0 ] / l, d[ 1 ] / l, d[ 2 ] / l ];

}

// ---------------------------------------------------------------- Milky Way
const exr = readExr( readFileSync( resolve( cache, 'milkyway_2020_4k.exr' ) ) );
const W = exr.width, H = exr.height;
const ch = [ exr.channels.R, exr.channels.G, exr.channels.B ];
console.log( `EXR ${ W } x ${ H }` );

// world direction -> equirect pixel, bilinear
function sampleEquirect( d, out ) {

	const X = d[ 0 ], Y = - d[ 2 ], Z = d[ 1 ];
	const ra = Math.atan2( Y, X ), dec = Math.asin( Math.max( - 1, Math.min( 1, Z ) ) );
	const fx = ( 0.5 - ra / ( 2 * Math.PI ) ) * W - 0.5, fy = ( 0.5 - dec / Math.PI ) * H - 0.5;
	const ix = Math.floor( fx ), iy = Math.floor( fy ), tx = fx - ix, ty = fy - iy;
	const xa = ( ( ix % W ) + W ) % W, xb = ( xa + 1 ) % W;
	const ya = Math.max( 0, Math.min( H - 1, iy ) ), yb = Math.max( 0, Math.min( H - 1, iy + 1 ) );
	for ( let c = 0; c < 3; c ++ ) {

		const a = ch[ c ];
		out[ c ] = ( a[ ya * W + xa ] * ( 1 - tx ) + a[ ya * W + xb ] * tx ) * ( 1 - ty ) + ( a[ yb * W + xa ] * ( 1 - tx ) + a[ yb * W + xb ] * tx ) * ty;

	}

}

const lin = new Float32Array( ( 3 * CELL ) * ( 2 * CELL ) * 3 );
const AW = 3 * CELL, AH = 2 * CELL;
const tmp = [ 0, 0, 0 ];
for ( let face = 0; face < 6; face ++ ) {

	const ox = ( face % 3 ) * CELL, oy = Math.floor( face / 3 ) * CELL;
	for ( let j = 0; j < CELL; j ++ ) for ( let i = 0; i < CELL; i ++ ) {

		let r = 0, g = 0, b = 0;
		for ( let sy = 0; sy < SS; sy ++ ) for ( let sx = 0; sx < SS; sx ++ ) {

			const u = ( ( i - GUTTER ) + ( sx + 0.5 ) / SS ) / FACE * 2 - 1, v = ( ( j - GUTTER ) + ( sy + 0.5 ) / SS ) / FACE * 2 - 1;
			sampleEquirect( faceDir( face, u, v ), tmp );
			r += tmp[ 0 ]; g += tmp[ 1 ]; b += tmp[ 2 ];

		}

		const o = ( ( oy + j ) * AW + ox + i ) * 3;
		lin[ o ] = r / ( SS * SS ); lin[ o + 1 ] = g / ( SS * SS ); lin[ o + 2 ] = b / ( SS * SS );

	}

}

// log encoding: shared lo / hi over all channels (keeps hue), 0.1 and 99.99 percentiles of log2
const EPS = 1e-6;
const logs = new Float32Array( lin.length );
for ( let i = 0; i < lin.length; i ++ ) logs[ i ] = Math.log2( Math.max( lin[ i ], EPS ) );
const sorted = Float32Array.from( logs ).sort();
const lo = sorted[ Math.floor( sorted.length * 0.001 ) ], hi = sorted[ Math.floor( sorted.length * 0.9999 ) ];
const rgb8 = Buffer.alloc( lin.length );
// Chroma (channel minus mean of the three, in encoded units) is quantised in steps of CHROMA_STEP: the eye
// cannot see it and it keeps the PNG under 3 MB; luma keeps the full 8 bits.
const CHROMA_STEP = 4;
const q8 = ( v ) => Math.max( 0, Math.min( 1, ( v - lo ) / ( hi - lo ) ) ) * 255;
for ( let i = 0; i < lin.length; i += 3 ) {

	const e = [ q8( logs[ i ] ), q8( logs[ i + 1 ] ), q8( logs[ i + 2 ] ) ];
	const y = Math.round( ( e[ 0 ] + e[ 1 ] + e[ 2 ] ) / 3 );
	for ( let c = 0; c < 3; c ++ ) rgb8[ i + c ] = Math.max( 0, Math.min( 255, Math.round( y + Math.round( ( e[ c ] - y ) / CHROMA_STEP ) * CHROMA_STEP ) ) );

}

writeFileSync( resolve( outDir, 'milkyway.png' ), encodePngRGB( AW, AH, rgb8 ) );
const meta = {
	face: FACE, gutter: GUTTER, cell: CELL, atlas: [ AW, AH ], layout: '3x2, +X -X +Y / -Y +Z -Z',
	frame: 'world, y up; equatorial J2000 ( X, Z, -Y )', encoding: 'v = clamp( ( log2( L ) - lo ) / ( hi - lo ), 0, 1 )', lo, hi,
};
writeFileSync( resolve( outDir, 'milkyway.json' ), JSON.stringify( meta, null, '\t' ) + '\n' );
console.log( `Milky Way log2 encoding: lo = ${ lo.toFixed( 4 ) } ( ${ Math.pow( 2, lo ).toExponential( 3 ) } ), hi = ${ hi.toFixed( 4 ) } ( ${ Math.pow( 2, hi ).toFixed( 4 ) } ), atlas ${ AW } x ${ AH }` );

// ---------------------------------------------------------------- Yale Bright Star Catalog
// fixed width ASCII ( ybsc5.readme ): RAh 76-77, RAm 78-79, RAs 80-83, DE sign 84, DEd 85-86, DEm 87-88, DEs 89-90, Vmag 103-107, B-V 110-114
const lines = readFileSync( resolve( cache, 'ybsc5.txt' ), 'latin1' ).split( '\n' ).filter( ( l ) => l.length >= 107 );
const stars = [];
let noMag = 0, noColour = 0, noPos = 0;
const DEFAULT_BV = 0.65;
for ( const l of lines ) {

	const vs = l.slice( 102, 107 ).trim();
	if ( ! vs ) { noMag ++; continue; }
	const h = l.slice( 75, 77 ).trim(), m = l.slice( 77, 79 ).trim(), s = l.slice( 79, 83 ).trim();
	const dd = l.slice( 84, 86 ).trim(), dm = l.slice( 86, 88 ).trim(), ds = l.slice( 88, 90 ).trim();
	if ( ! h || ! dd ) { noPos ++; continue; }
	const ra = ( Number( h ) + Number( m ) / 60 + Number( s ) / 3600 ) * 15 * Math.PI / 180;
	const dec = ( l[ 83 ] === '-' ? - 1 : 1 ) * ( Number( dd ) + Number( dm ) / 60 + Number( ds ) / 3600 ) * Math.PI / 180;
	const X = Math.cos( dec ) * Math.cos( ra ), Y = Math.cos( dec ) * Math.sin( ra ), Z = Math.sin( dec );
	const bvs = l.slice( 109, 114 ).trim();
	if ( ! bvs ) noColour ++;
	stars.push( X, Z, - Y, Number( vs ), bvs ? Number( bvs ) : DEFAULT_BV, 0, 0, 0 );

}

writeFileSync( resolve( outDir, 'stars.bin' ), Buffer.from( new Float32Array( stars ).buffer ) );
console.log( `stars: ${ stars.length / 8 } written, ${ noMag } without magnitude dropped, ${ noPos } without position dropped, ${ noColour } without B-V set to ${ DEFAULT_BV }` );
for ( const f of [ 'milkyway.png', 'milkyway.json', 'stars.bin' ] ) console.log( `${ f }: ${ statSync( resolve( outDir, f ) ).size } bytes` );
