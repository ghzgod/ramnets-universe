import { Texture } from '../engine/gpu/Texture.js';
import { GPU } from '../engine/gpu/GPU.js';
import { group0ForBlock } from '../engine/gpu/Shader.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { G, createViewUniforms, setFrameCamera } from '../engine/render/Frame.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import { SunShadows } from '../engine/render/Shadows.js';
import { ShadowUniforms } from '../engine/render/wgsl/lighting.js';
import { Scene, Vector3, PerspectiveCamera } from '../engine/index.js';
import { blackbodyRGB } from '../render/Blackbody.js';

const SAMPLES = 4; // MSAA samples of the ship layer
const COLOR_FORMAT = 'rgba16float';
const DEPTH_FORMAT = 'depth32float';

// The engine's mesh pipelines have no sample count: while one is created for the ship layer ( pass.defines.SHIP_MSAA ), the
// pipeline descriptor gets a 4x multisample state. Nothing else is touched.
function withMsaa( fn ) {

	const orig = GPU.renderPipeline;
	GPU.renderPipeline = ( desc ) => orig.call( GPU, { ...desc, multisample: { count: SAMPLES } } );
	try {

		return fn();

	} finally {

		GPU.renderPipeline = orig;

	}

}

// Disk light intensity: 11 is Tidewater's clear-day sun (scene units); the disk delivers that at d = 20
// and falls as 1 / max( d^2, 4 ) (the clamp keeps the light finite next to the hole)
const DISK_K = 11 * 400;
const DISK_K_TEMP = 5500;
// Physical ceiling of the irradiance: the disk's surface brightness peaks near 45 ( linear, Trace's diskBrightness x flux x g^4 )
// and the craft sees at most the half sky of it, so E can never pass about 60 ( the 1 / d^2 law alone reaches 1100 at the
// d = 2 clamp, which burned the hull white while the rest of the frame faded )
const DISK_I_MAX = 60;

// Light of the accretion disk on the craft: the key light is the direction toward the hole, tilted a
// quarter of the way toward the disk plane, warm white (blackbody 5500 K) with 1 / max( d^2, 4 )
// falloff; starlight is the only other term (see installSpaceLighting for the fill).
export function applyDiskLight( position, out = {} ) {

	const d2 = position.lengthSq();
	const I = Math.min( DISK_K / Math.max( d2, 4 ), DISK_I_MAX );
	const dir = new Vector3().copy( position ).negate().normalize();
	dir.y *= 0.75;
	dir.normalize();
	const bb = blackbodyRGB( DISK_K_TEMP );
	G.sunDir.value.copy( dir );
	G.sunColor.value.setRGB( bb[ 0 ] * I, bb[ 1 ] * I, bb[ 2 ] * I );
	G.skyIrradiance.value.setRGB( 0.0017, 0.002, 0.0026 );
	G.horizonColor.value.setRGB( 0.0007, 0.0008, 0.001 );
	G.night.value = 0;
	G.envIntensity.value = 1;
	out.intensity = I;
	out.distance = Math.sqrt( d2 );
	return out;

}

// Draws the craft at OUTPUT resolution with 4x MSAA, after the temporal upscale: the layer is the resolved scene image with the
// craft drawn over it, so the craft never goes through the temporal history, the upscale or the sharpen ( SpacePost's final pass
// skips both where the layer differs from the plain scene ). Occlusion: the layer's depth buffer starts as the tracer's depth
// ( internal resolution, reversed-Z, 0 = sky ) sampled per output pixel, the craft is drawn with 'greater-equal' on top of it, so it
// occludes exactly what is behind it and always wins over the sky. The pass has one colour target ( the scene image copied into every
// sample first, so blended plumes land on the real background ) and resolves it into `out`.
export class ShipRenderer {

	constructor( { engine, ship, depth } ) {

		this.mr = engine.meshRenderer;
		this.ship = ship;
		this.depth = depth; // the tracer's depth ( internal resolution )
		this.scene = new Scene();
		this.scene.add( ship.group );
		// Cascade splits are view distances in world units: the engine's defaults ( 10 / 60 / 400 m ) are
		// terrain scale, here the craft is 0.06 units long, so the three maps cover 0 .. 0.3 / 1.2 / 6.
		this.shadows = new SunShadows( {
			size: 2048, splits: [ 0.3, 1.2, 6 ], lightMargin: 0.15, normalBias: [ 0.00022, 0.001, 0.005 ], bias: 0.00002,
		} );
		this.shadows.layerMask = 1 << LAYERS.OPAQUE;
		this.enabled = true;
		this.active = false; // the layer was drawn this frame
		// Camera-relative drawing: the craft sits at ~40 world units while the cockpit detail is millimetres at 1 / 300, so
		// the f32 view-projection of world positions rounds a different way every frame. The pass draws with a private camera
		// at the origin and the craft shifted by minus the camera position ( exact in f64 on the CPU ).
		this.rel = new PerspectiveCamera();
		this.view = createViewUniforms( 'ship view' );
		this._camPos = new Vector3();
		this._keep = new Vector3();
		this._camera = null;

		this.msaaColor = new Texture( { label: 'ship msaa colour', width: 1, height: 1, format: COLOR_FORMAT, sampleCount: SAMPLES, usage: [ 'render' ] } );
		this.msaaDepth = new Texture( { label: 'ship msaa depth', width: 1, height: 1, format: DEPTH_FORMAT, sampleCount: SAMPLES, usage: [ 'render' ] } );
		this.out = new Texture( { label: 'ship layer', width: 1, height: 1, format: COLOR_FORMAT, usage: [ 'sample', 'render', 'copySrc' ] } );
		this._scene = this.out; // the scene image of this frame ( set by layer() )
		// the tag pass's scene depth ( internal resolution ): the tracer's depth, 1 ( nearest ) where the craft is drawn
		this.tagTex = new Texture( { label: 'ship tag depth', width: 1, height: 1, format: 'r32float', usage: [ 'sample', 'render' ] } );

		const mk = this.mr._createPipeline.bind( this.mr );
		this.mr._createPipeline = ( material, vl, pass, key ) => ( pass.defines && pass.defines.SHIP_MSAA ? withMsaa( () => mk( material, vl, pass, key ) ) : mk( material, vl, pass, key ) );

		this.init = withMsaa( () => new FullscreenPass( {
			label: 'ship layer init', colorFormats: [ COLOR_FORMAT ], depthFormat: DEPTH_FORMAT, depthCompare: 'always', depthWrite: true,
			bindings: { shScene: { texture: () => this._scene }, shDepth: { texture: () => this.depth } },
			code: /* wgsl */`
struct ShOut { @location( 0 ) color: vec4f, @builtin( frag_depth ) depth: f32 };
@fragment fn fs( in: FSIn ) -> ShOut {
	let os = vec2f( textureDimensions( shScene ) );
	let ds = vec2f( textureDimensions( shDepth ) );
	let d = min( vec2i( in.pos.xy * ds / os ), vec2i( ds ) - 1 );
	var o: ShOut;
	o.color = textureLoad( shScene, vec2i( in.pos.xy ), 0 );
	o.depth = textureLoad( shDepth, d, 0 );
	return o;
}
`,
		} ) );

		this.tagPass = new FullscreenPass( {
			label: 'ship tag depth', colorFormats: [ 'r32float' ],
			bindings: { tgScene: { texture: () => this._scene }, tgShip: { texture: () => this.out }, tgDepth: { texture: () => this.depth } },
			code: /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let ds = vec2f( textureDimensions( tgDepth ) );
	let os = vec2f( textureDimensions( tgScene ) );
	let ip = vec2i( in.pos.xy );
	let op = min( vec2i( in.pos.xy * os / ds ), vec2i( os ) - 1 );
	let drawn = any( textureLoad( tgShip, op, 0 ) != textureLoad( tgScene, op, 0 ) );
	return vec4f( select( textureLoad( tgDepth, ip, 0 ), 1.0, drawn ), 0.0, 0.0, 1.0 );
}
`,
		} );

		const common = { kind: 'color', colorFormats: [ COLOR_FORMAT ], depthFormat: DEPTH_FORMAT, depthCompare: 'greater-equal', defines: { SHIP_MSAA: 1 } };
		const key = ( late ) => `color.${ late ? 1 : 0 }.${ COLOR_FORMAT }.${ DEPTH_FORMAT }.greater-equal..${ JSON.stringify( common.defines ) }`;
		this._passOpaque = { ...common, late: false, passKey: key( false ), frameBlock: this.view, layerMask: 1 << LAYERS.OPAQUE };
		this._passLate = { ...common, late: true, passKey: key( true ), frameBlock: this.view, layerMask: 1 << LAYERS.TRANSPARENT };

	}

	// the scene depth the tag pass compares with the tracer's: the craft counts as nearer than everything it covers
	tagSceneDepth() {

		return this.active ? this.tagTex : this.depth;

	}

	// frame step ( before the post chain ): the craft is drawn by layer(), once the upscaled image exists
	render( camera ) {

		this._camera = this.enabled ? camera : null;
		if ( this._camera ) this.ship.build();

	}

	// Draws the craft over `sceneTex` ( the resolved image, output resolution ) and returns the layer texture ( scene + craft ),
	// or null when there is no craft to draw.
	layer( sceneTex ) {

		const camera = this._camera;
		this.active = false;
		if ( ! this.enabled || ! camera ) return null;
		const { mr, scene } = this;
		const width = sceneTex.width, height = sceneTex.height;
		this._scene = sceneTex;
		this.msaaColor.resize( width, height );
		this.msaaDepth.resize( width, height );
		this.out.resize( width, height );
		this.tagTex.resize( this.depth.width, this.depth.height );

		// the private camera: the app camera's rotation, lens and depth range, placed at the origin
		const rel = this.rel;
		camera.updateMatrixWorld();
		this._camPos.setFromMatrixPosition( camera.matrixWorld );
		rel.quaternion.copy( camera.quaternion );
		rel.position.set( 0, 0, 0 );
		rel.near = camera.near;
		rel.far = camera.far;
		rel.reversedDepth = camera.reversedDepth;
		rel.projectionMatrix.copy( camera.projectionMatrix );
		rel.projectionMatrixInverse.copy( camera.projectionMatrixInverse );
		rel.updateMatrixWorld( true );

		// the craft, camera-relative, for both the shadow and the colour passes
		const pos = this.ship.group.position;
		this._keep.copy( pos );
		pos.sub( this._camPos );
		this.scene.updateMatrixWorld();

		// no jitter: the layer is not temporal, MSAA resolves the edges
		setFrameCamera( rel, width, height, { jitterX: 0, jitterY: 0, prevViewProj: null, prevCameraPos: this._zero ??= new Vector3(), block: this.view } );

		// cascades are fitted in camera-relative space: refit them all whenever the craft moved or the view turned
		this._lastRel ??= new Vector3(); this._lastQ ??= rel.quaternion.clone();
		if ( this._lastRel.distanceToSquared( pos ) > 4e-8 || this._lastQ.angleTo( rel.quaternion ) > 2e-3 ) {

			for ( const c of this.shadows.cascades ) c.dirty = true;
			this._lastRel.copy( pos ); this._lastQ.copy( rel.quaternion );

		}

		const idx = this.shadows.update( rel, G.sunDir.value );
		ShadowUniforms.fields.enabled.value = 1; // the engine switches shadows off for a sun below the horizon; here "down" is meaningless
		this.shadows.render( scene, mr, idx );

		mr._beginFrame();
		const a = mr.collect( scene, { camera: rel, layerMask: this._passOpaque.layerMask, kind: 'color' } );
		const b = mr.collect( scene, { camera: rel, layerMask: this._passLate.layerMask, kind: 'color' } );
		const rp = GPU.getEncoder().beginRenderPass( {
			label: 'ship layer',
			colorAttachments: [ { view: this.msaaColor.view(), resolveTarget: this.out.view( { dimension: '2d', mipLevelCount: 1 } ), loadOp: 'clear', clearValue: [ 0, 0, 0, 0 ], storeOp: 'discard' } ],
			depthStencilAttachment: { view: this.msaaDepth.view(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
		} );
		this.init.draw( rp, this.view );
		rp.setBindGroup( 0, group0ForBlock( this.view, 'render' ).getBindGroup() );
		mr.drawItems( rp, a.opaque, this._passOpaque );
		mr.drawItems( rp, a.transparent, this._passOpaque );
		mr.drawItems( rp, b.opaque, this._passLate );
		mr.drawItems( rp, b.transparent, this._passLate );
		rp.end();
		this.tagPass.render( { colorViews: [ this.tagTex ] } );

		pos.copy( this._keep );
		this.scene.updateMatrixWorld();
		this.active = true;
		return this.out;

	}

}
