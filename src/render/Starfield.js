import { GPU } from '../engine/gpu/GPU.js';
import { ShaderModule, UniformBlock } from '../engine/gpu/Shader.js';
import { ComputeKernel } from '../engine/gpu/Compute.js';
import { Texture, StorageBuffer } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Blackbody } from './Blackbody.js';

// The night sky from real data, baked once into a cube texture (rgba16float, `size` per face, full mip
// chain) and sampled by the tracer through the `stars` module: starsSample( dir, lod ) -> linear HDR.
//
// Data (built by tools/sky/build.mjs into public/sky/, see CREDITS.md):
//  - milkyway.png + milkyway.json: the star-free Milky Way of NASA SVS Deep Star Maps 2020, six cube
//    faces in one log encoded 8 bit atlas (3 x 2 cells, +X -X +Y / -Y +Z -Z, 1 texel gutter per face)
//  - stars.bin: the Yale Bright Star Catalog, 8 floats per star: direction x y z, V, B-V, 0, 0, 0
//
// Frame. Both files are stored in the world frame, which is the J2000 equatorial frame rotated by
// ( x, y, z ) = ( X, Z, -Y ): world y is the celestial north pole, world +x is RA 0h on the equator,
// world -z is RA 6h. The galactic plane is then tilted 62.87 degrees from the world XZ plane (the
// accretion disk plane), so the band and the disk never line up. Seed 0 is that sky unrotated; every
// other seed rotates the lookup direction in starsSample with a fixed random rotation (no re-bake),
// chosen so that the band stays at least 45 degrees from the disk plane.
//
// Bake, per cube face in one compute pass:
//  1. the Milky Way, decoded from the log atlas and scaled so the brightest band reads about 0.1
//  2. catalog stars, gathered from per-tile lists built on the CPU: a gaussian PSF (sigma 0.6 texel
//     at size 2048, flux conserving at other sizes) with peak 50 * 10^( -0.4 ( V + 1.46 ) ) at size
//     2048, so Sirius peaks near 50 and a V = 6 star near 0.05. Colour: B-V -> temperature
//     (Ballesteros 2012) -> blackbody chromaticity at unit luminance, 20 % toward white
//  3. unresolved stars from V 6.5 to 11: hashed 3D cells, N(<V) rising 0.45 dex per magnitude from the
//     catalog count, density following the Milky Way luminance, B-V roughly normal around 0.7
//
// Cube face convention is the hardware's (+X -X +Y -Y +Z -Z layers, texel y down), see starsFaceDir.

const FACES = 6;
const TILE = 32; // texels per tile side in the catalog star bins
const PEAK_2048 = 50; // linear peak of a V = -1.46 star at size 2048
const MW_SCALE = 0.12; // atlas 1.0 (brightest band) -> linear
const FAINT_SLOPE = 0.45; // log10 N(<V) per magnitude beyond the catalog
const FAINT_LAYERS = [ [ 6.5, 9.5 ], [ 9.5, 11 ] ]; // V ranges of the unresolved layers
const DENSITY_GAMMA = 0.6; // star density ~ band luminance ^ this
const DENSITY_MAX = 12;
// galactic north pole, J2000 RA 192.859508 deg, Dec +27.128336 deg, in world coordinates
const GAL_POLE = ( () => {

	const a = 192.859508 * Math.PI / 180, d = 27.128336 * Math.PI / 180;
	return [ Math.cos( d ) * Math.cos( a ), Math.sin( d ), - Math.cos( d ) * Math.sin( a ) ];

} )();

// small deterministic generator for the per-seed rotation (mulberry32)
function rng( seed ) {

	let a = seed >>> 0;
	return () => {

		a = ( a + 0x6d2b79f5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

// rows of the rotation applied to a world direction before the cube lookup; seed 0 is the identity
export function seedRotation( seed ) {

	if ( ! seed ) return [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
	const r = rng( Math.imul( seed | 0, 2654435761 ) + 12345 );
	let m = null;
	for ( let tries = 0; tries < 64; tries ++ ) {

		const u1 = r(), u2 = r() * 2 * Math.PI, u3 = r() * 2 * Math.PI;
		const x = Math.sqrt( 1 - u1 ) * Math.sin( u2 ), y = Math.sqrt( 1 - u1 ) * Math.cos( u2 );
		const z = Math.sqrt( u1 ) * Math.sin( u3 ), w = Math.sqrt( u1 ) * Math.cos( u3 );
		m = [
			[ 1 - 2 * ( y * y + z * z ), 2 * ( x * y - z * w ), 2 * ( x * z + y * w ) ],
			[ 2 * ( x * y + z * w ), 1 - 2 * ( x * x + z * z ), 2 * ( y * z - x * w ) ],
			[ 2 * ( x * z - y * w ), 2 * ( y * z + x * w ), 1 - 2 * ( x * x + y * y ) ],
		];
		// world y of the band normal, Rt * pole
		const ny = m[ 0 ][ 1 ] * GAL_POLE[ 0 ] + m[ 1 ][ 1 ] * GAL_POLE[ 1 ] + m[ 2 ][ 1 ] * GAL_POLE[ 2 ];
		if ( Math.abs( ny ) <= Math.SQRT1_2 ) break;

	}

	return m;

}

const WGSL_COMMON = /* wgsl */`
// texel of a cube face -> world direction (the hardware's cube convention; uv in -1..1, y down)
fn starsFaceDir( face: u32, uv: vec2f ) -> vec3f {
	var d: vec3f;
	switch face {
		case 0u: { d = vec3f( 1.0, -uv.y, -uv.x ); }
		case 1u: { d = vec3f( -1.0, -uv.y, uv.x ); }
		case 2u: { d = vec3f( uv.x, 1.0, uv.y ); }
		case 3u: { d = vec3f( uv.x, -1.0, -uv.y ); }
		case 4u: { d = vec3f( uv.x, -uv.y, 1.0 ); }
		default: { d = vec3f( -uv.x, -uv.y, -1.0 ); }
	}
	return normalize( d );
}

// direction -> ( face, u, v ), the inverse of starsFaceDir
fn starsFaceUV( d: vec3f ) -> vec3f {
	let a = abs( d );
	if ( a.x >= a.y && a.x >= a.z ) {
		if ( d.x > 0.0 ) { return vec3f( 0.0, -d.z / a.x, -d.y / a.x ); }
		return vec3f( 1.0, d.z / a.x, -d.y / a.x );
	}
	if ( a.y >= a.z ) {
		if ( d.y > 0.0 ) { return vec3f( 2.0, d.x / a.y, d.z / a.y ); }
		return vec3f( 3.0, d.x / a.y, -d.z / a.y );
	}
	if ( d.z > 0.0 ) { return vec3f( 4.0, d.x / a.z, -d.y / a.z ); }
	return vec3f( 5.0, -d.x / a.z, -d.y / a.z );
}

// the Milky Way atlas at ( face, u, v ), decoded from log2 to linear and scaled
fn starsMilkyWay( fuv: vec3f ) -> vec3f {
	let o = vec2f( ( fuv.x % 3.0 ) * ATLAS_CELL, floor( fuv.x / 3.0 ) * ATLAS_CELL );
	let px = o + ATLAS_GUTTER + ( fuv.yz * 0.5 + 0.5 ) * ATLAS_FACE;
	let e = textureSampleLevel( skyAtlas, smpLinearClamp, px / ATLAS_SIZE, 0.0 ).rgb;
	return exp2( ATLAS_LO + e * ( ATLAS_HI - ATLAS_LO ) ) * MW_SCALE;
}

fn starsPcg4( v0: vec4u ) -> vec4u {
	var v = v0 * 1664525u + 1013904223u;
	v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
	v ^= v >> vec4u( 16u );
	v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
	return v;
}

fn starsRand( v: vec4u ) -> vec4f { return vec4f( v >> vec4u( 8u ) ) / 16777216.0; }

// linear peak of a PSF for magnitude V
fn starsPeak( v: f32 ) -> f32 { return STAR_PEAK * pow( 10.0, -0.4 * ( v + 1.46 ) ); }

// B-V -> colour: Ballesteros temperature, blackbody chromaticity at unit luminance, 20 % toward white
fn starsTint( bv: f32 ) -> vec3f {
	let b = clamp( bv, -0.4, 2.2 );
	let t = 4600.0 * ( 1.0 / ( 0.92 * b + 1.7 ) + 1.0 / ( 0.92 * b + 0.62 ) );
	let c = blackbodyColor( t );
	return mix( c / dot( c, vec3f( 0.2126, 0.7152, 0.0722 ) ), vec3f( 1.0 ), 0.2 );
}

// unresolved stars between magnitudes va and vb: 3D cells of 1 / n radians, one candidate star per
// cell at a jittered point, kept when its normalised direction lies in the shell n -+ 1 (so the
// angular density is uniform: 2 n^2 per steradian per unit probability), then thinned by the band
fn starsFaint( d: vec3f, n: f32, rate: f32, va: f32, vb: f32, salt: u32 ) -> vec3f {
	let c0 = vec3i( floor( d * n ) );
	let pAvg = rate / ( 2.0 * n * n );
	let pMax = min( pAvg * DENSITY_MAX, 1.0 );
	let span = pow( 10.0, FAINT_SLOPE * ( vb - va ) );
	var acc = vec3f( 0.0 );
	for ( var k = 0; k < 27; k++ ) {
		let cell = c0 + vec3i( k % 3 - 1, ( k / 3 ) % 3 - 1, k / 9 - 1 );
		let cu = bitcast<vec3u>( cell );
		let r = starsRand( starsPcg4( vec4u( cu, salt ) ) );
		if ( r.x > pMax ) { continue; }
		let p = vec3f( cell ) + r.yzw;
		let len = length( p );
		if ( len < n - 1.0 || len > n + 1.0 ) { continue; }
		let s = p / len;
		let dd = d - s;
		let c2 = dot( dd, dd );
		if ( c2 > 25.0 * STAR_SIGMA2 ) { continue; }
		let lum = dot( starsMilkyWay( starsFaceUV( s ) ), vec3f( 0.2126, 0.7152, 0.0722 ) ) / MW_SCALE;
		let dens = min( pow( max( lum, 1e-5 ), DENSITY_GAMMA ) / DENSITY_MEAN, DENSITY_MAX );
		if ( r.x > pAvg * dens ) { continue; }
		let q = starsRand( starsPcg4( vec4u( cu, salt ^ 0x9e3779b9u ) ) );
		let v = va + log( 1.0 + q.x * ( span - 1.0 ) ) / ( FAINT_SLOPE * log( 10.0 ) );
		// roughly normal B-V: the sum of three uniforms has sigma 0.5
		let bv = 0.7 + 0.3 * ( q.y + q.z + q.w - 1.5 ) / 0.5;
		acc += starsTint( bv ) * starsPeak( v ) * exp( -0.5 * c2 / STAR_SIGMA2 );
	}
	return acc;
}
`;

export class Starfield {

	// base: where sky/milkyway.png, milkyway.json and stars.bin are served (relative to the page)
	constructor( { seed = 0, size = 2048, base = './sky/' } = {} ) {

		this.size = size;
		this.seed = seed;
		this.base = base;
		this.bakeMs = 0;
		this.texture = new Texture( { label: 'stars cube', dimension: 'cube', width: size, height: size, format: 'rgba16float', mips: true, usage: [ 'sample', 'storage', 'copySrc' ], sampler: 'linearClamp' } );
		this.view = new UniformBlock( 'StarsView', {
			row0: [ 'vec4f', [ 1, 0, 0, 0 ] ],
			row1: [ 'vec4f', [ 0, 1, 0, 0 ] ],
			row2: [ 'vec4f', [ 0, 0, 1, 0 ] ],
		}, { label: 'stars view' } );
		this.blackbody = new Blackbody();
		this.atlas = null;
		this._data = null;
		this._baked = null;
		this.setSeed( seed );

		// what the tracer sees: starsSample( worldDir, lod ) -> linear HDR
		this.module = new ShaderModule( {
			name: 'stars',
			deps: [ commonModule ],
			uniforms: this.view,
			bindings: { starsCube: { texture: () => this.texture } },
			code: /* wgsl */`
fn starsSample( dir: vec3f, lod: f32 ) -> vec3f {
	let d = vec3f( dot( starsView.row0.xyz, dir ), dot( starsView.row1.xyz, dir ), dot( starsView.row2.xyz, dir ) );
	return textureSampleLevel( starsCube, smpLinearClamp, d, lod ).rgb;
}
`,
		} );

		this.loaded = this._load().then( ( d ) => { this._data = d; } );

	}

	// another system's sky: the same real sky under a fixed rotation (no re-bake needed)
	setSeed( seed ) {

		this.seed = seed;
		const m = seedRotation( seed );
		const f = this.view.fields;
		f.row0.value = [ ...m[ 0 ], 0 ];
		f.row1.value = [ ...m[ 1 ], 0 ];
		f.row2.value = [ ...m[ 2 ], 0 ];

	}

	async _load() {

		const get = async ( name ) => {

			const res = await fetch( this.base + name );
			if ( ! res.ok ) throw new Error( `Starfield: ${ this.base + name } ${ res.status }` );
			return res;

		};

		const [ meta, png, bin ] = await Promise.all( [
			get( 'milkyway.json' ).then( ( r ) => r.json() ),
			get( 'milkyway.png' ).then( ( r ) => r.blob() ),
			get( 'stars.bin' ).then( ( r ) => r.arrayBuffer() ),
		] );
		const bmp = await createImageBitmap( png, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } );
		const cv = new OffscreenCanvas( bmp.width, bmp.height );
		const cx = cv.getContext( '2d', { willReadFrequently: true } );
		cx.drawImage( bmp, 0, 0 );
		const pixels = new Uint8Array( cx.getImageData( 0, 0, bmp.width, bmp.height ).data.buffer );
		bmp.close(); // the decoded bitmap and the scratch canvas are not needed once the pixels are read
		cv.width = cv.height = 0;
		return { meta, pixels, stars: new Float32Array( bin ) };

	}

	// star counts and the mean of ( band luminance ^ gamma ) over the sphere, for the density scale
	_statistics( { meta, pixels, stars } ) {

		let n65 = 0;
		for ( let i = 0; i < stars.length; i += 8 ) if ( stars[ i + 3 ] <= 6.5 ) n65 ++;
		const [ aw ] = meta.atlas;
		let sum = 0, wsum = 0;
		for ( let f = 0; f < FACES; f ++ ) {

			const ox = ( f % 3 ) * meta.cell + meta.gutter, oy = Math.floor( f / 3 ) * meta.cell + meta.gutter;
			for ( let j = 0; j < meta.face; j += 2 ) for ( let i = 0; i < meta.face; i += 2 ) {

				const o = ( ( oy + j ) * aw + ox + i ) * 4;
				const e = ( pixels[ o ] * 0.2126 + pixels[ o + 1 ] * 0.7152 + pixels[ o + 2 ] * 0.0722 ) / 255;
				const lum = Math.pow( 2, meta.lo + e * ( meta.hi - meta.lo ) );
				const u = ( i + 1 ) / meta.face * 2 - 1, v = ( j + 1 ) / meta.face * 2 - 1;
				const w = Math.pow( 1 + u * u + v * v, - 1.5 );
				sum += w * Math.pow( lum, DENSITY_GAMMA );
				wsum += w;

			}

		}

		return { n65, densityMean: sum / wsum };

	}

	// per face tile lists (CSR) of the catalog stars whose PSF can reach the tile
	_bin( stars ) {

		const size = this.size, tn = size / TILE, margin = 10 * 2 / size; // 10 texels of reach in face uv
		const lists = Array.from( { length: FACES * tn * tn }, () => [] );
		for ( let i = 0, s = 0; i < stars.length; i += 8, s ++ ) {

			const x = stars[ i ], y = stars[ i + 1 ], z = stars[ i + 2 ];
			const cand = [
				[ 0, x > 0, - z / x, - y / x ], [ 1, x < 0, z / - x, - y / - x ],
				[ 2, y > 0, x / y, z / y ], [ 3, y < 0, x / - y, - z / - y ],
				[ 4, z > 0, x / z, - y / z ], [ 5, z < 0, - x / - z, - y / - z ],
			];
			for ( const [ f, ok, u, v ] of cand ) {

				if ( ! ok || Math.abs( u ) > 1 + margin || Math.abs( v ) > 1 + margin ) continue;
				const tx0 = Math.max( 0, Math.floor( ( ( u - margin ) * 0.5 + 0.5 ) * size / TILE ) ), tx1 = Math.min( tn - 1, Math.floor( ( ( u + margin ) * 0.5 + 0.5 ) * size / TILE ) );
				const ty0 = Math.max( 0, Math.floor( ( ( v - margin ) * 0.5 + 0.5 ) * size / TILE ) ), ty1 = Math.min( tn - 1, Math.floor( ( ( v + margin ) * 0.5 + 0.5 ) * size / TILE ) );
				for ( let ty = ty0; ty <= ty1; ty ++ ) for ( let tx = tx0; tx <= tx1; tx ++ ) lists[ ( f * tn + ty ) * tn + tx ].push( s );

			}

		}

		const start = new Uint32Array( lists.length + 1 );
		let total = 0;
		for ( let t = 0; t < lists.length; t ++ ) { start[ t ] = total; total += lists[ t ].length; }
		start[ lists.length ] = total;
		const list = new Uint32Array( Math.max( total, 1 ) );
		let o = 0;
		for ( const l of lists ) for ( const s of l ) list[ o ++ ] = s;
		return { start, list };

	}

	_build() {

		const { meta, pixels, stars } = this._data;
		const size = this.size, tn = size / TILE;
		const { n65, densityMean } = this._statistics( this._data );
		const { start, list } = this._bin( stars );

		this.atlas = new Texture( { label: 'milky way atlas', width: meta.atlas[ 0 ], height: meta.atlas[ 1 ], format: 'rgba8unorm', usage: [ 'sample', 'copyDst' ], data: pixels, sampler: 'linearClamp' } );
		const starData = new StorageBuffer( { label: 'catalog stars', count: stars.length / 4, type: 'vec4f', data: stars } );
		const tileStart = new StorageBuffer( { label: 'catalog tile starts', count: start.length, type: 'u32', data: start } );
		const tileList = new StorageBuffer( { label: 'catalog tile lists', count: list.length, type: 'u32', data: list } );
		this._owned = [ this.atlas, starData, tileStart, tileList ];

		const f = ( x ) => x.toFixed( 8 );
		// unresolved layers: whole sky counts per steradian, N(<V) = N( 6.5 ) 10^( 0.45 ( V - 6.5 ) )
		const rate = ( [ va, vb ] ) => n65 * ( Math.pow( 10, FAINT_SLOPE * ( vb - 6.5 ) ) - Math.pow( 10, FAINT_SLOPE * ( va - 6.5 ) ) ) / ( 4 * Math.PI );
		const nCells = size / 4;
		const sigma = 0.6 * 2 / size;
		const consts = `
const ATLAS_CELL = ${ f( meta.cell ) };
const ATLAS_GUTTER = ${ f( meta.gutter ) };
const ATLAS_FACE = ${ f( meta.face ) };
const ATLAS_SIZE = vec2f( ${ f( meta.atlas[ 0 ] ) }, ${ f( meta.atlas[ 1 ] ) } );
const ATLAS_LO = ${ f( meta.lo ) };
const ATLAS_HI = ${ f( meta.hi ) };
const MW_SCALE = ${ f( MW_SCALE ) };
const STAR_PEAK = ${ f( PEAK_2048 * Math.pow( size / 2048, 2 ) ) };
const STAR_SIGMA2 = ${ ( sigma * sigma ).toExponential( 8 ) };
const FAINT_SLOPE = ${ f( FAINT_SLOPE ) };
const DENSITY_GAMMA = ${ f( DENSITY_GAMMA ) };
const DENSITY_MEAN = ${ f( densityMean ) };
const DENSITY_MAX = ${ f( DENSITY_MAX ) };
const TILE = ${ TILE }u;
const TILES = ${ tn }u;
const SIZE = ${ size }.0;
`;

		this._kernels = [];
		for ( let face = 0; face < FACES; face ++ ) {

			this._kernels.push( new ComputeKernel( {
				label: 'stars bake face ' + face,
				modules: [ commonModule, this.blackbody.module ],
				bindings: {
					skyAtlas: { texture: () => this.atlas },
					starData: { storage: starData, access: 'read' },
					tileStart: { storage: tileStart, access: 'read' },
					tileList: { storage: tileList, access: 'read' },
					starsOut: { storageTexture: this.texture, view: { dimension: '2d', baseArrayLayer: face, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 } },
				},
				workgroupSize: [ 8, 8, 1 ],
				code: /* wgsl */`
const FACE = ${ face }u;
${ consts }
${ WGSL_COMMON }
@compute @workgroup_size( WG_X, WG_Y, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	if ( gid.x >= ${ size }u || gid.y >= ${ size }u ) { return; }
	let uv = ( vec2f( gid.xy ) + 0.5 ) / SIZE * 2.0 - 1.0;
	let d = starsFaceDir( FACE, uv );
	var c = starsMilkyWay( vec3f( f32( FACE ), uv ) );
	let tile = ( FACE * TILES + gid.y / TILE ) * TILES + gid.x / TILE;
	for ( var k = tileStart[ tile ]; k < tileStart[ tile + 1u ]; k++ ) {
		let i = tileList[ k ];
		let a = starData[ 2u * i ];
		let b = starData[ 2u * i + 1u ];
		let dd = d - a.xyz;
		let c2 = dot( dd, dd );
		if ( c2 > 25.0 * STAR_SIGMA2 ) { continue; }
		c += starsTint( b.x ) * starsPeak( a.w ) * exp( -0.5 * c2 / STAR_SIGMA2 );
	}
${ FAINT_LAYERS.map( ( l, i ) => `	c += starsFaint( d, ${ f( nCells ) }, ${ f( rate( l ) ) }, ${ f( l[ 0 ] ) }, ${ f( l[ 1 ] ) }, ${ 0x51 + i }u );` ).join( '\n' ) }
	textureStore( starsOut, vec2i( gid.xy ), vec4f( clamp( c, vec3f( 0.0 ), vec3f( 60000.0 ) ), 1.0 ) );
}
`,
			} ) );

		}

	}

	_run() {

		const t0 = performance.now();
		this._build();
		this.texture.getGPU();
		for ( const k of this._kernels ) {

			k.dispatch( k.groups( this.size, this.size ) );
			GPU.submit();

		}

		generateMipmaps( this.texture );
		GPU.submit();
		return GPU.device.queue.onSubmittedWorkDone().then( () => {

			this.bakeMs = performance.now() - t0;
			// the sky is baked: drop the CPU-side catalog, atlas pixels and the upload copies the GPU objects still point at
			for ( const o of this._owned || [] ) o.pendingData = null;
			this._owned = null;
			this._data = null;
			return this;

		} );

	}

	// Fill the cube and its mips (one dispatch per face, each submitted on its own so a slow GPU
	// never sits on one long command buffer). Loads the data first if it is still arriving, so it
	// is safe to call right after the constructor; the sky stays black until it finishes. The
	// returned promise resolves when the GPU has finished.
	bake() {

		if ( this._baked ) return this._baked;
		this._baked = this.loaded.then( () => this._run() );
		return this._baked;

	}

}
