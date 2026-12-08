import { ShaderModule } from '../engine/gpu/Shader.js';
import { Texture } from '../engine/gpu/Texture.js';
import { toHalfFloat } from '../engine/math/DataUtils.js';

// Blackbody colour lookup: Planck's law integrated against the CIE 1931 2-degree colour matching
// functions, then XYZ -> linear sRGB (D65). Baked on the CPU into a 256 x 1 rgba16float texture, the
// index being log-spaced temperature from T_MIN to T_MAX. Each entry is a chromaticity (max channel 1):
// the emitter's brightness is the caller's business (disk intensity, T^4, Doppler boost, ...).
//
// The colour matching functions use the multi-lobe piecewise Gaussian fit of Wyman, Sloan and Shirley,
// "Simple Analytic Approximations to the CIE XYZ Color Matching Functions", Journal of Computer
// Graphics Techniques 2(2), 2013 (Eq. 1, three-lobe x, two-lobe y and z).

export const BLACKBODY_T_MIN = 1000;
export const BLACKBODY_T_MAX = 40000;
const SIZE = 256;

// g( lambda; mu, s1, s2 ): Gaussian with its own width left and right of the peak
function g( l, mu, s1, s2 ) {

	const t = ( l - mu ) / ( l < mu ? s1 : s2 );
	return Math.exp( - 0.5 * t * t );

}

function cmf( l ) {

	return [
		1.056 * g( l, 599.8, 37.9, 31.0 ) + 0.362 * g( l, 442.0, 16.0, 26.7 ) - 0.065 * g( l, 501.1, 20.4, 26.2 ),
		0.821 * g( l, 568.8, 46.9, 40.5 ) + 0.286 * g( l, 530.9, 16.3, 31.1 ),
		1.217 * g( l, 437.0, 11.8, 36.0 ) + 0.681 * g( l, 459.0, 26.0, 13.8 ),
	];

}

// linear sRGB (max channel 1) of a blackbody at tempK
export function blackbodyRGB( tempK ) {

	// c2 = h c / k_B in nm K; Planck's law up to a constant factor that the normalisation removes
	const c2 = 1.4388e7;
	let X = 0, Y = 0, Z = 0;
	for ( let l = 360; l <= 830; l += 1 ) {

		const B = 1 / ( Math.pow( l, 5 ) * ( Math.exp( c2 / ( l * tempK ) ) - 1 ) );
		const [ x, y, z ] = cmf( l );
		X += B * x; Y += B * y; Z += B * z;

	}

	let r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
	let gg = - 0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
	let b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
	r = Math.max( r, 0 ); gg = Math.max( gg, 0 ); b = Math.max( b, 0 );
	const m = Math.max( r, gg, b ) || 1;
	return [ r / m, gg / m, b / m ];

}

export class Blackbody {

	constructor() {

		const data = new Uint16Array( SIZE * 4 );
		for ( let i = 0; i < SIZE; i ++ ) {

			const T = BLACKBODY_T_MIN * Math.pow( BLACKBODY_T_MAX / BLACKBODY_T_MIN, i / ( SIZE - 1 ) );
			const [ r, gg, b ] = blackbodyRGB( T );
			data[ i * 4 ] = toHalfFloat( r );
			data[ i * 4 + 1 ] = toHalfFloat( gg );
			data[ i * 4 + 2 ] = toHalfFloat( b );
			data[ i * 4 + 3 ] = toHalfFloat( 1 );

		}

		this.texture = new Texture( { label: 'blackbody LUT', width: SIZE, height: 1, format: 'rgba16float', data, usage: [ 'sample', 'copyDst' ], sampler: 'linearClamp' } );
		const lnRange = Math.log( BLACKBODY_T_MAX / BLACKBODY_T_MIN );
		this.module = new ShaderModule( {
			name: 'blackbody',
			bindings: { blackbodyLut: { texture: () => this.texture } },
			code: /* wgsl */`
// linear sRGB chromaticity (max channel 1) of a blackbody, 1000 K .. 40000 K (clamped)
fn blackbodyColor( tempK: f32 ) -> vec3f {
	let t = clamp( log( max( tempK, 1.0 ) / ${ BLACKBODY_T_MIN.toFixed( 1 ) } ) / ${ lnRange.toFixed( 6 ) }, 0.0, 1.0 );
	// texel centres: index 0 at 0.5 / 256, index 255 at 255.5 / 256
	let u = ( t * ${ ( SIZE - 1 ).toFixed( 1 ) } + 0.5 ) / ${ SIZE.toFixed( 1 ) };
	return textureSampleLevel( blackbodyLut, smpLinearClamp, vec2f( u, 0.5 ), 0.0 ).rgb;
}
`,
		} );

	}

}
