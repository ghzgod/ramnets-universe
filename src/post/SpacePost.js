// Derived from Tidewater's PostFX.js (MIT): the same internal-resolution handling, TAA + upscale,
// Jimenez bloom, GPU auto exposure and ACES final pass, with the water / AO / haze / lens / flare
// stages removed. Camera motion blur is back (post/MotionBlur.js, from Tidewater), plus a soft veiling
// glare and faint 4-point diffraction streaks, all in HDR before the tonemap.
import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { ComputeKernel } from '../engine/gpu/Compute.js';
import { RenderTarget, StorageBuffer, Texture } from '../engine/gpu/Texture.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { FrameUniforms, setFrameCamera } from '../engine/render/Frame.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Matrix4, Vector2, Vector3, MathUtils } from '../engine/math/index.js';
import { TemporalUpscale } from './TemporalUpscale.js';
import { MotionBlur } from './MotionBlur.js';

// shutter of the camera motion blur, as a time (a 1/48 s exposure: the film look at 24 fps with a 180 degree shutter)
const SHUTTER_S = 1 / 48;

// full-screen passes overwrite every pixel: clear instead of load (no tile load of the old contents on
// tile-based GPUs)
const CLR = [ 0, 0, 0, 0 ];

// Post chain (internal resolution = drawing buffer * scale up to the TAAU resolve):
//   scene (HDR color + depth + velocity, written by the tracer)
//   -> TAAU (anti-aliasing + upscale to the output resolution)
//   -> bloom (13-tap downsample / tent upsample chain from half res)
//   -> sharpen + grading (saturation, contrast, warmth) + vignette + grain -> ACES -> sRGB
//
// Per frame (App): beginFrame() (internal size, TAAU jitter, the frame camera: setFrameCamera), the
// tracer writing color / depth / velocity, render() (records the chain, the last pass draws into the
// canvas texture, or `outputTexture` when set: headless tests), endFrame().
// Inputs (Textures made by the app, sized here to the internal resolution):
//   color     rgba16float HDR
//   depth     depth32float, reversed-Z (sky = 0)
//   velocity  rgba16float, xy = uv-space motion (current - previous, uv y down)

// three's ACES fitted curve (sRGB => XYZ => D65_2_D60 => AP1 => RRT_SAT, RRT + ODT fit,
// ODT_SAT => XYZ => D60_2_D65 => sRGB), clamped
const ACES = /* wgsl */`
fn RRTAndODTFit( v: vec3f ) -> vec3f {
	let a = v * ( v + 0.0245786 ) - 0.000090537;
	let b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081;
	return a / b;
}
fn acesFilmicToneMapping( colorIn: vec3f, exposure: f32 ) -> vec3f {
	let ACESInputMat = transpose( mat3x3f(
		0.59719, 0.35458, 0.04823,
		0.07600, 0.90834, 0.01566,
		0.02840, 0.13383, 0.83777 ) );
	let ACESOutputMat = transpose( mat3x3f(
		1.60475, -0.53108, -0.07367,
		-0.10208, 1.10813, -0.00605,
		-0.00327, -0.07276, 1.07602 ) );
	var color = colorIn * exposure / 0.6;
	color = ACESInputMat * color;
	color = RRTAndODTFit( color );
	color = ACESOutputMat * color;
	return clamp( color, vec3f( 0.0 ), vec3f( 1.0 ) );
}
`;

export class SpacePost {

	constructor( { camera, color, depth, velocity } ) {

		this.camera = camera;
		this.color = color;
		this.depth = depth;
		this.velocity = velocity;
		this.scale = 1;
		// headless / tests: a Texture to draw into instead of the canvas, and its size
		this.outputTexture = null;
		this.outputSize = null;
		this.outputFormat = GPU.context ? GPU.format : 'rgba8unorm';

		this.uniforms = new UniformBlock( 'PostParams', {
			exposure: [ 'f32', 1.0 ], // manual exposure, on top of the auto exposure (copied to frame.exposure)
			bloom: [ 'f32', 0.08 ],
			vignette: [ 'f32', 0.22 ],
			saturation: [ 'f32', 1.04 ],
			contrast: [ 'f32', 1.04 ],
			warmth: [ 'f32', 0.0 ],
			grain: [ 'f32', 0.012 ],
			sharpen: [ 'f32', 0.3 ], // RCAS strength (0 = off, 1 = strong)
			veil: [ 'f32', 0 ], // soft veiling glare from the two widest bloom levels
			streak: [ 'f32', 0 ], // 4-point diffraction streaks from the brightest sources (0 = off)
		}, { label: 'post' } );
		this.params = this.uniforms.fields;

		// ---- auto exposure (eye adaptation), metered on the GPU from the 1/16 bloom level.
		// refLum is the scene average luminance (log average, centre weighted) that needs no
		// correction. Space is dark with a few very bright things (the disk, stars): a low reference
		// keeps the sky readable and lets a bright disk pull the exposure down instead of clipping
		this.aeUniforms = new UniformBlock( 'AutoExposureParams', {
			enabled: [ 'f32', 1 ],
			refLum: [ 'f32', 0.012 ],
			min: [ 'f32', 0.0004 ], // wide enough for g^4 ( about 120x ) blueshift brightening on top of a bright disk
			max: [ 'f32', 2.0 ],
			peak: [ 'f32', 1.5 ], // exposed value ( before the filmic curve ) the bright parts of the picture may reach
			up: [ 'f32', 1.6 ], // adaptation rates (1/s): brightening, darkening; a jump of n stops adapts ( 1 + 2 n ) times faster
			down: [ 'f32', 1.8 ],
		}, { label: 'autoExposure' } );
		// (`ref` is a WGSL keyword: the field is refLum, aliased as autoExposure.ref)
		this.autoExposure = { ...this.aeUniforms.fields, ref: this.aeUniforms.fields.refLum };
		this.exposure = new StorageBuffer( { label: 'autoExposure', count: 1, type: 'f32', data: new Float32Array( [ 1 ] ) } );

		// ---- temporal anti-aliasing + upscale. No water: a constant zero mask
		this.waterMask = new Texture( { label: 'waterMask (zero)', width: 1, height: 1, format: 'r8unorm', data: new Uint8Array( [ 0 ] ), usage: [ 'sample', 'copyDst' ] } );
		this.taau = new TemporalUpscale( () => this.color, this.depth, this.velocity, camera, this.waterMask, this.exposure );
		// the disk gas keeps evolving with no motion vector: 'still pixels keep their history' froze patches of it ( ladders, hard
		// edged tiles ), so it is off
		this.taau.settings.staticKeep.value = 0;
		// the resolved image without the HUD ( App composites the HUD into taau.texture / output ): the motion blur and the sharpen
		// read it, so the ink is never blurred, then the HUD's own contribution is added back crisp
		const resolvedGet = Object.getOwnPropertyDescriptor( Object.getPrototypeOf( this.taau ), 'texture' ).get;
		this._plain = () => ( this.taau.debugView > 0 ? this.taau.output : resolvedGet.call( this.taau ) );
		// the craft layer ( ShipRenderer, set by the App ): drawn at output resolution right after the temporal upscale, so it never goes
		// through the history or the upscale. While it exists taau.texture / output answer with scene + craft ( bloom and the meter see
		// the craft ), and the final pass keeps the craft's pixels out of the sharpen ( postShip )
		this.shipLayer = null;
		this._shipTex = null;
		const outGet = Object.getOwnPropertyDescriptor( Object.getPrototypeOf( this.taau ), 'output' ).get;
		const renderTaau = this.taau.render.bind( this.taau );
		this.taau.render = () => {

			renderTaau();
			this._shipTex = this.shipLayer && this.taau.debugView === 0 ? this.shipLayer.layer( resolvedGet.call( this.taau ) ) : null;

		};

		Object.defineProperty( this.taau, 'texture', { get: () => this._shipTex || resolvedGet.call( this.taau ), configurable: true } );
		Object.defineProperty( this.taau, 'output', { get: () => ( this.taau.debugView > 0 ? outGet.call( this.taau ) : this._shipTex || resolvedGet.call( this.taau ) ), configurable: true } );
		this._plainOrShip = () => this._shipTex || this._plain();
		this.motionBlur = new MotionBlur( { velocityTexture: this.velocity, depthTexture: this.depth, color: this._plain } );

		this._outW = 0;
		this._outH = 0;
		this._inW = 0;
		this._inH = 0;
		this._prevVP = new Matrix4();
		this._prevCamPos = new Vector3();
		this._hasPrev = false;
		this._size = new Vector2();

		this._buildBloom();
		this._buildMeter();
		this._buildFinal();

	}

	// Physically-motivated bloom (Jimenez 2014): 13-tap downsamples (Karis average on the first
	// one so single bright glints can't flicker), then 3x3 tent upsamples accumulating each level.
	_buildBloom() {

		const mk = ( name ) => new RenderTarget( 1, 1, { colors: [ 'rgba16float' ], label: name } );
		this.bloomScales = [ 0.5, 0.25, 0.125, 0.0625, 0.03125 ];
		this.bloomDown = this.bloomScales.map( ( s, i ) => mk( 'bloomDown' + ( i + 1 ) ) );
		this.bloomUp = this.bloomScales.slice( 0, 4 ).map( ( s, i ) => mk( 'bloomUp' + ( i + 1 ) ) );

		const TAPS = /* wgsl */`
fn bTap( uv: vec2f, texel: vec2f, x: f32, y: f32 ) -> vec3f { return textureSampleLevel( bSrc, smpLinearClamp, uv + texel * vec2f( x, y ), 0.0 ).rgb; }
fn karis( c: vec3f ) -> vec3f { return c / ( luminance( c ) + 1.0 ); }
`;
		const down = ( src, first ) => new FullscreenPass( {
			label: 'bloom down', colorFormats: [ 'rgba16float' ], bindings: first ? { bSrc: { texture: src }, bExp: { storage: this.exposure, access: 'read' } } : { bSrc: { texture: src } },
			code: TAPS + ( first ? /* wgsl */`
// soft threshold in exposed units: a low, wide knee, so the dim body of the disk feeds the wider bloom levels a little and the
// hot streaks still dominate ( a hard cut at a quarter of white washed the disk haze to white, no knee left the disk flat )
fn bTapT( uv: vec2f, texel: vec2f, x: f32, y: f32 ) -> vec3f {
	let c = bTap( uv, texel, x, y );
	return c * smoothstep( 0.12, 1.0, luminance( c ) * bExp[ 0 ] );
}
` : '' ) + /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let uv = in.uv;
	let texel = 1.0 / vec2f( textureDimensions( bSrc ) );
${ [ 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm' ].map( ( n, q ) => { const o = [ [ -2, -2 ], [ 0, -2 ], [ 2, -2 ], [ -2, 0 ], [ 0, 0 ], [ 2, 0 ], [ -2, 2 ], [ 0, 2 ], [ 2, 2 ], [ -1, -1 ], [ 1, -1 ], [ -1, 1 ], [ 1, 1 ] ][ q ]; return `	let ${ n } = ${ first ? 'bTapT' : 'bTap' }( uv, texel, ${ o[ 0 ].toFixed( 1 ) }, ${ o[ 1 ].toFixed( 1 ) } );`; } ).join( '\n' ) }
${ first ? /* wgsl */`
	// weighted groups of four (Karis average) suppress fireflies
	let g0 = karis( ( j + k + l + m ) * 0.25 ) * 0.5;
	let g1 = karis( ( a + b + d + e ) * 0.25 ) * 0.125;
	let g2 = karis( ( b + c + e + f ) * 0.25 ) * 0.125;
	let g3 = karis( ( d + e + g + h ) * 0.25 ) * 0.125;
	let g4 = karis( ( e + f + h + i ) * 0.25 ) * 0.125;
	let s = g0 + g1 + g2 + g3 + g4;
	// undo the Karis tonemap on the result
	return vec4f( s / max( 1.0 - luminance( s ), 0.02 ), 1.0 );` : /* wgsl */`
	let s = e * 0.125 + ( a + c + g + i ) * 0.03125 + ( b + d + f + h ) * 0.0625 + ( j + k + l + m ) * 0.125;
	return vec4f( s, 1.0 );` }
}
`,
		} );

		const up = ( small, base ) => new FullscreenPass( {
			label: 'bloom up', colorFormats: [ 'rgba16float' ], bindings: { bSrc: { texture: small }, bBase: { texture: base } },
			code: TAPS + /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let uv = in.uv;
	let texel = 1.0 / vec2f( textureDimensions( bSrc ) );
	let s = ( bTap( uv, texel, 0.0, 0.0 ) * 4.0
		+ ( bTap( uv, texel, -1.0, 0.0 ) + bTap( uv, texel, 1.0, 0.0 ) + bTap( uv, texel, 0.0, -1.0 ) + bTap( uv, texel, 0.0, 1.0 ) ) * 2.0
		+ ( bTap( uv, texel, -1.0, -1.0 ) + bTap( uv, texel, 1.0, -1.0 ) + bTap( uv, texel, -1.0, 1.0 ) + bTap( uv, texel, 1.0, 1.0 ) ) ) / 16.0;
	return vec4f( textureSampleLevel( bBase, smpLinearClamp, uv, 0.0 ).rgb + s, 1.0 );
}
`,
		} );

		const D = this.bloomDown, U = this.bloomUp;
		this._bloomPasses = [
			[ down( () => this.taau.texture, true ), D[ 0 ] ],
			[ down( () => D[ 0 ].texture, false ), D[ 1 ] ],
			[ down( () => D[ 1 ].texture, false ), D[ 2 ] ],
			[ down( () => D[ 2 ].texture, false ), D[ 3 ] ],
			[ down( () => D[ 3 ].texture, false ), D[ 4 ] ],
			[ up( () => D[ 4 ].texture, () => D[ 3 ].texture ), U[ 3 ] ],
			[ up( () => U[ 3 ].texture, () => D[ 2 ].texture ), U[ 2 ] ],
			[ up( () => U[ 2 ].texture, () => D[ 1 ].texture ), U[ 1 ] ],
			[ up( () => U[ 1 ].texture, () => D[ 0 ].texture ), U[ 0 ] ],
		];
		this.bloomTex = U[ 0 ];
		this.half = D[ 0 ];
		// the meter has its own unthresholded chain ( the bloom's first level is thresholded by the exposure it would meter ):
		// full -> 1/4 -> 1/16
		this.meterA = mk( 'meterDown1' );
		this.meterRT = mk( 'meterDown2' );
		this._bloomPasses.unshift( [ down( () => this.meterA.texture, false ), this.meterRT ] );
		this._bloomPasses.unshift( [ down( () => this.taau.texture, false ), this.meterA ] );

	}

	// Average log luminance (centre weighted) of a small copy of the frame, one workgroup; the
	// adapted exposure multiplier lives in a storage buffer read by the grading pass next frame.
	_buildMeter() {

		const W = 256;
		let reduce = '';
		for ( let s = W / 2; s > 0; s >>= 1 ) reduce += /* wgsl */`
	if ( t < ${ s }u ) {
		sumL[ t ] += sumL[ t + ${ s }u ];
		sumW[ t ] += sumW[ t + ${ s }u ];
		sumP[ t ] += sumP[ t + ${ s }u ];
	}
	workgroupBarrier();`;

		this.meterKernel = new ComputeKernel( {
			label: 'Auto Exposure',
			modules: [ commonModule ],
			bindings: {
				ae: { uniform: this.aeUniforms },
				aeTex: { texture: () => this.meterRT.texture },
				aeExposure: { storage: this.exposure, access: 'read_write' },
			},
			workgroupSize: [ W, 1, 1 ],
			code: /* wgsl */`
var<workgroup> sumL: array<f32, ${ W }>;
var<workgroup> sumW: array<f32, ${ W }>;
var<workgroup> sumP: array<f32, ${ W }>;
@compute @workgroup_size( WG_X, 1, 1 )
fn main( @builtin( local_invocation_id ) lid: vec3u ) {
	let t = lid.x;
	let size = textureDimensions( aeTex );
	let n = size.x * size.y;
	var accL = 0.0; var accW = 0.0; var accP = 0.0;
	for ( var i = 0u; i < 160u; i++ ) {
		let idx = t + i * ${ W }u;
		if ( idx < n ) {
			let x = idx % size.x; let y = idx / size.x;
			let c = textureLoad( aeTex, vec2i( i32( x ), i32( y ) ), 0 ).rgb;
			let l = log2( max( luminance( c ), 1e-4 ) );
			let uvc = vec2f( ( f32( x ) + 0.5 ) / f32( size.x ), ( f32( y ) + 0.5 ) / f32( size.y ) ) - 0.5;
			let w = max( 1.0 - length( uvc * vec2f( 1.0, 1.4 ) ) * 1.2, 0.15 );
			accL += l * w;
			accW += w;
			// bright-area meter: the 4th-power mean of the luminance ( area weighted ) follows the bright parts, not the dark sky
			let lin = min( luminance( c ), 400.0 );
			accP += lin * lin * lin * lin * w;
		}
	}
	sumL[ t ] = accL;
	sumW[ t ] = accW;
	sumP[ t ] = accP;
	workgroupBarrier();
${ reduce }
	if ( t == 0u ) {
		let avg = exp2( sumL[ 0 ] / max( sumW[ 0 ], 1e-4 ) );
		// the eye only partly compensates: dark scenes stay darker
		let ratio = ae.refLum / avg;
		let partial = select( ratio, pow( ratio, 0.8 ), ratio > 1.0 );
		// highlight protection: never expose so that the bright area passes ae.peak
		let peakLum = sqrt( sqrt( sumP[ 0 ] / max( sumW[ 0 ], 1e-4 ) ) );
		let tgt = clamp( min( partial, ae.peak / max( peakLum, 1e-4 ) ), ae.min, ae.max );
		let cur = aeExposure[ 0 ];
		let stops = abs( log2( max( tgt, 1e-5 ) / max( cur, 1e-5 ) ) );
		let rate = select( ae.down, ae.up, tgt > cur ) * ( 1.0 + 2.0 * stops );
		let k = 1.0 - exp( - frame.dt * rate );
		let next = exp2( mix( log2( max( cur, 1e-3 ) ), log2( tgt ), k ) );
		aeExposure[ 0 ] = select( 1.0, next, ae.enabled > 0.5 );
	}
}
`,
		} );

	}

	_buildFinal() {

		this._finalPass = new FullscreenPass( {
			label: 'final (grade + tonemap)',
			colorFormats: [ this.outputFormat ],
			modules: [ commonModule, this.motionBlur.module ],
			bindings: {
				post: { uniform: this.uniforms },
				postResolved: { texture: () => this.taau.output },
				postPlain: { texture: this._plain },
				postShip: { texture: this._plainOrShip },
				postStreakSrc: { texture: () => this.bloomDown[ 1 ].texture },
				postVeilA: { texture: () => this.bloomDown[ 3 ].texture },
				postVeilB: { texture: () => this.bloomDown[ 4 ].texture },
				postBloom: { texture: () => this.bloomTex.texture },
				postExposure: { storage: this.exposure, access: 'read' },
			},
			code: ACES + /* wgsl */`
fn tm( c: vec3f ) -> vec3f { return c / ( max( c.r, max( c.g, c.b ) ) + 1.0 ); }
fn loadResolved( p: vec2i ) -> vec3f { return textureLoad( postPlain, p, 0 ).rgb; }

// RCAS (AMD FSR1 robust contrast-adaptive sharpening) on the resolved image: TAA converges to a
// slightly soft image, RCAS restores the detail without halos (the lobe is limited by local
// contrast). Done on a tonemapped proxy of the HDR values and inverted afterwards.
fn rcas( uvIn: vec2f ) -> vec3f {
	let size = vec2i( textureDimensions( postPlain ) );
	let pc = clamp( vec2i( uvIn * vec2f( size ) ), vec2i( 1 ), size - 2 );
	let e = tm( loadResolved( pc ) );
	let b = tm( loadResolved( pc + vec2i( 0, -1 ) ) ); let d = tm( loadResolved( pc + vec2i( -1, 0 ) ) );
	let f = tm( loadResolved( pc + vec2i( 1, 0 ) ) ); let h = tm( loadResolved( pc + vec2i( 0, 1 ) ) );
	let mn4 = min( min( b, d ), min( f, h ) );
	let mx4 = max( max( b, d ), max( f, h ) );
	let hitMin = min( mn4, e ) / ( mx4 * 4.0 + 1e-5 );
	let hitMax = ( vec3f( 1.0 ) - max( mx4, e ) ) / ( mn4 * 4.0 - 4.0 );
	let lobeRGB = max( - hitMin, hitMax );
	// the sky ( depth 0 ) is only sharpened lightly: the lensed star field is soft by nature and the lobe turns its sampling noise into grain
	let ds = vec2i( textureDimensions( mbDepth ) );
	let dS = textureLoad( mbDepth, clamp( vec2i( uvIn * vec2f( ds ) ), vec2i( 0 ), ds - 1 ), 0 );
	let skyK = select( 1.0, 0.3, dS < 1e-7 );
	let lobe = max( ${ - ( 0.25 - 1.0 / 16.0 ) }, min( max( lobeRGB.r, max( lobeRGB.g, lobeRGB.b ) ), 0.0 ) ) * post.sharpen * skyK;
	let r = max( ( ( b + d + f + h ) * lobe + e ) / ( lobe * 4.0 + 1.0 ), vec3f( 0.0 ) );
	// back to HDR (inverse of the max-channel Reinhard)
	return r / max( 1.0 - max( r.r, max( r.g, r.b ) ), 1e-3 );
}

// integer hash (per pixel and frame) -> [0, 1)
fn postHash( p: vec2u, f: u32 ) -> f32 {
	var x = p.x * 1664525u + p.y * 1013904223u + f * 2654435761u;
	x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
	return f32( x >> 8u ) / 16777216.0;
}

fn bloomAt( uv: vec2f ) -> vec3f { return textureSampleLevel( postBloom, smpLinearClamp, uv, 0.0 ).rgb * post.bloom; }

// Lens glare, in HDR before the tonemap. A veil: the two widest thresholded bloom levels, faintly. Streaks: the four arms of a
// diffraction cross ( up, down, left, right ) gathered from the quarter resolution bloom level, only from sources the picture
// shows well over white, falling off fast. Low intensity, no ghosts.
fn glareAt( uv: vec2f ) -> vec3f {
	let veil = ( textureSampleLevel( postVeilA, smpLinearClamp, uv, 0.0 ).rgb + textureSampleLevel( postVeilB, smpLinearClamp, uv, 0.0 ).rgb ) * 0.5 * post.veil;
	var arms = vec3f( 0.0 );
	if ( post.streak > 0.0 ) {
		let texel = 1.0 / vec2f( textureDimensions( postStreakSrc ) );
		let e = postExposure[ 0 ];
		var offs = array<f32, 6>( 1.5, 3.0, 5.0, 8.0, 12.0, 18.0 );
		for ( var i = 0; i < 6; i++ ) {
			let o = offs[ i ];
			let w = exp( - o * 0.2 );
			let a = textureSampleLevel( postStreakSrc, smpLinearClamp, uv + vec2f( o, 0.0 ) * texel, 0.0 ).rgb;
			let b = textureSampleLevel( postStreakSrc, smpLinearClamp, uv - vec2f( o, 0.0 ) * texel, 0.0 ).rgb;
			let c = textureSampleLevel( postStreakSrc, smpLinearClamp, uv + vec2f( 0.0, o ) * texel, 0.0 ).rgb;
			let d = textureSampleLevel( postStreakSrc, smpLinearClamp, uv - vec2f( 0.0, o ) * texel, 0.0 ).rgb;
			arms += ( a * smoothstep( 1.0, 4.0, luminance( a ) * e ) + b * smoothstep( 1.0, 4.0, luminance( b ) * e )
				+ c * smoothstep( 1.0, 4.0, luminance( c ) * e ) + d * smoothstep( 1.0, 4.0, luminance( d ) * e ) ) * w;
		}
		arms *= post.streak * 0.25;
	}
	return veil + arms;
}

// Filmic tone map with a hue-keeping highlight shoulder. Per channel ACES alone drives every channel of a very bright
// colour to 1, so a blue-white 15 000 K disk and an orange 4500 K one both end as flat white. Here the ACES curve is also
// applied to the largest channel only and the colour is scaled to match ( the hue survives ), the two are blended by how
// bright the pixel is, and the last stretch toward white is a gentle desaturation instead of a clip: a very bright blue-white
// keeps a blue tint, and the streaks in the hot region stay in the shoulder of the curve.
fn filmicTone( c: vec3f, exposure: f32 ) -> vec3f {
	let ch = acesFilmicToneMapping( c, exposure );
	let n = max( max( c.r, c.g ), c.b );
	let tn = acesFilmicToneMapping( vec3f( n ), exposure ).x;
	let hp = c * ( tn / max( n, 1e-6 ) );
	let k = smoothstep( 0.15, 1.5, n * exposure / 0.6 ) * 0.85;
	var o = mix( ch, hp, k );
	let l = luminance( o );
	o = mix( o, vec3f( l ), 0.22 * smoothstep( 0.7, 1.0, tn ) );
	return clamp( o, vec3f( 0.0 ), vec3f( 1.0 ) );
}

fn fragment( in: FSIn ) -> vec4f {
	let uv = in.uv;
	// motion blur on the resolved image without the HUD, the HUD's own contribution added back crisp
	let ipx = clamp( vec2i( uv * vec2f( textureDimensions( postResolved ) ) ), vec2i( 0 ), vec2i( textureDimensions( postResolved ) ) - 1 );
	// the craft layer ( scene + craft, output resolution ): where it differs from the plain scene the craft is drawn, and those pixels
	// skip the sharpen and the motion blur ( the layer was resolved by MSAA: its edges are already clean )
	let plainC = textureLoad( postPlain, ipx, 0 ).rgb;
	let shipC = textureLoad( postShip, ipx, 0 ).rgb;
	let hudDelta = textureLoad( postResolved, ipx, 0 ).rgb - shipC;
	var base = mbApply( rcas( uv ), uv );
	if ( any( shipC != plainC ) ) { base = shipC; }
	var c = ( base + hudDelta + bloomAt( uv ) + glareAt( uv ) ) * postExposure[ 0 ];
	// white balance nudge + saturation + contrast around mid grey (in linear HDR)
	c = c * vec3f( 1.0 + post.warmth, 1.0, 1.0 - post.warmth );
	let l = luminance( c );
	c = mix( vec3f( l ), c, post.saturation );
	c = pow( max( c, vec3f( 0.0 ) ) / 0.18, vec3f( post.contrast ) ) * 0.18;
	// vignette (elliptical, soft)
	let dv = ( uv - 0.5 ) * vec2f( 1.0, 0.8 );
	let v = 1.0 - smoothstep( 0.25, 0.75, length( dv ) ) * post.vignette;
	c = c * v;
	// fine film grain (luminance-weighted): triangular white noise on the real pixel grid, new every
	// frame (a fixed pattern on a fixed grid showed as diagonal hatching in dark gradients)
	let px = vec2u( in.pos.xy );
	let fi = frame.frameIndex;
	let n = ( postHash( px, fi ) + postHash( px + vec2u( 7919u, 104729u ), fi ) - 1.0 ) * 0.5;
	c = c + c * ( n * post.grain );
	// ACES filmic tone mapping with the exposure, sRGB transfer
	let t = filmicTone( c, frame.exposure );
	// +-1 LSB triangular dither before the 8-bit output: no banding in the sky gradients
	let dq = ( postHash( px + vec2u( 31337u, 271u ), fi ) + postHash( px + vec2u( 1013u, 65537u ), fi ) - 1.0 ) / 255.0;
	return vec4f( linearToSrgb( t ) + vec3f( dq ), 1.0 );
}
`,
		} );

	}

	// ---------------------------------------------------------------- sizes

	_outputSize() {

		if ( this.outputSize ) return this.outputSize;
		if ( GPU.canvas ) return { width: GPU.canvas.width, height: GPU.canvas.height };
		return { width: 1, height: 1 };

	}

	_resize() {

		const { width: ow, height: oh } = this._outputSize();
		const iw = Math.max( 1, Math.round( ow * this.scale ) ), ih = Math.max( 1, Math.round( oh * this.scale ) );
		if ( ow === this._outW && oh === this._outH && iw === this._inW && ih === this._inH ) return;
		this._outW = ow; this._outH = oh; this._inW = iw; this._inH = ih;
		this.color.resize( iw, ih );
		this.velocity.resize( iw, ih );
		this.depth.resize( iw, ih );
		this.taau.setSize( ow, oh );
		this.bloomScales.forEach( ( s, i ) => this.bloomDown[ i ].setSize( Math.round( ow * s ), Math.round( oh * s ) ) );
		this.bloomScales.slice( 0, 4 ).forEach( ( s, i ) => this.bloomUp[ i ].setSize( Math.round( ow * s ), Math.round( oh * s ) ) );
		this.meterA.setSize( Math.round( ow * 0.25 ), Math.round( oh * 0.25 ) );
		this.meterRT.setSize( Math.round( ow * 0.0625 ), Math.round( oh * 0.0625 ) );

	}

	// internal render resolution (0.5 .. 1) for dynamic resolution
	setScale( s ) {

		this.scale = s;

	}

	setBloom( v ) {

		this.params.bloom.value = v;

	}

	// the internal (scene) size of this frame
	internalSize( target = new Vector2() ) {

		return target.set( this._inW, this._inH );

	}

	// size the targets, jitter the camera for this frame and write it into the frame uniforms (call
	// before tracing)
	beginFrame() {

		this._resize();
		const cam = this.camera;
		cam.updateMatrixWorld();
		if ( cam.matrixWorldInverse ) cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		this.motionBlur.updateCamera( cam ); // the unjittered camera: the jitter never blurs
		this.taau.advance();
		const [ jx, jy ] = this.taau.jitter();
		// three's setViewOffset( w, h, jx, jy, w, h ) moves the view window by +jx px right / +jy px down,
		// i.e. a clip-space translation of ( -2 jx / w, +2 jy / h )
		setFrameCamera( cam, this._inW, this._inH, {
			jitterX: - jx, jitterY: jy,
			prevViewProj: this._hasPrev ? this._prevVP : null,
			prevCameraPos: this._hasPrev ? this._prevCamPos : null,
		} );
		const F = FrameUniforms.fields;
		F.outputResolution.value.set( this._outW, this._outH );
		F.exposure.value = this.params.exposure.value;
		this._prevVP.copy( F.viewProjNoJitter.value );
		this._prevCamPos.copy( F.cameraPos.value );
		this._hasPrev = true;

	}

	render() {

		if ( ! this._inW ) this.beginFrame();
		this.taau.render();
		// the shutter is a time, the velocity target is motion per frame: scale by shutter / frame time ( the smoothed dt, capped )
		this.motionBlur.shutter.value = MathUtils.clamp( SHUTTER_S / Math.max( FrameUniforms.fields.dt.value, 1e-4 ), 0.08, 0.6 );
		this.motionBlur.compute( this._outW, this._outH );
		for ( const [ pass, rt ] of this._bloomPasses ) pass.render( { colorViews: [ rt.texture ], clear: CLR } );
		const out = this.outputTexture ? this.outputTexture.view( { dimension: '2d', mipLevelCount: 1 } ) : GPU.context.getCurrentTexture().createView();
		this._finalPass.render( { colorViews: [ out ], clear: CLR } );
		// meter this frame's image; the result is used from the next frame on
		this.meterKernel.dispatch( [ 1, 1, 1 ] );

	}

	endFrame() {

		this.taau.clearViewOffset();
		this.taau.endFrame();

	}

	// every pass with its GPU object, for a profiler: [ name, pass ]
	passes() {

		const list = [ [ 'TAAU', this.taau._resolve[ 0 ] ], [ 'TAAU ', this.taau._resolve[ 1 ] ] ];
		this._bloomPasses.forEach( ( [ p ], i ) => list.push( [ 'bloom ' + i, p ] ) );
		list.push( [ 'motion blur tiles', this.motionBlur.tileKernel ], [ 'motion blur neighbours', this.motionBlur.neighborKernel ] );
		list.push( [ 'final', this._finalPass ], [ 'auto exposure', this.meterKernel ] );
		return list;

	}

}
