import { Texture } from '../engine/gpu/Texture.js';
import { G, FrameUniforms, createViewUniforms, setFrameCamera } from '../engine/render/Frame.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import { SunShadows } from '../engine/render/Shadows.js';
import { ShadowUniforms } from '../engine/render/wgsl/lighting.js';
import { Scene, Vector3, Matrix4, PerspectiveCamera } from '../engine/index.js';
import { blackbodyRGB } from '../render/Blackbody.js';

const JITTER_GAIN = 2;
const FORMATS = [ 'rgba16float', 'rgba16float', 'rgba8unorm' ];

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

// Draws the craft into the tracer's own HDR colour, velocity and depth targets, after the trace and the
// depth copy. The three targets of the mesh renderer's main pass are the engine's [ colour, velocity,
// water mask ]; the mask is a throwaway rgba8 target (blend alpha 0 leaves it untouched). The depth
// attachment is loaded, never cleared: the traced scene's depth (0 = sky) is in it, reversed-Z with
// 'greater-equal', so the craft occludes exactly what is behind it and always wins over the sky.
export class ShipRenderer {

	constructor( { engine, ship, color, velocity, depth } ) {

		this.mr = engine.meshRenderer;
		this.ship = ship;
		this.color = color;
		this.velocity = velocity;
		this.depth = depth;
		this.scene = new Scene();
		this.scene.add( ship.group );
		this.mask = new Texture( { label: 'ship mask', format: 'rgba8unorm', usage: [ 'sample', 'render' ] } );
		// Cascade splits are view distances in world units: the engine's defaults ( 10 / 60 / 400 m ) are
		// terrain scale, here the craft is 0.06 units long, so the three maps cover 0 .. 0.3 / 1.2 / 6.
		this.shadows = new SunShadows( {
			size: 2048, splits: [ 0.3, 1.2, 6 ], lightMargin: 0.15, normalBias: [ 0.00022, 0.001, 0.005 ], bias: 0.00002,
		} );
		this.shadows.layerMask = 1 << LAYERS.OPAQUE;
		this.enabled = true;
		// Camera-relative drawing: the craft sits at ~40 world units while the cockpit detail is millimetres at 1 / 300, so
		// the f32 view-projection of world positions rounds a different way every frame. The pass draws with a private camera
		// at the origin and the craft shifted by minus the camera position ( exact in f64 on the CPU ).
		this.rel = new PerspectiveCamera();
		this.view = createViewUniforms( 'ship view' );
		this._prevRelVP = null;
		this._camPos = new Vector3();
		this._keep = new Vector3();
	}

	render( camera, width, height ) {

		if ( ! this.enabled ) return;
		const { mr, scene, ship } = this;
		ship.build();
		this.mask.resize( width, height );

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
		const pos = ship.group.position;
		this._keep.copy( pos );
		pos.sub( this._camPos );
		this.scene.updateMatrixWorld();

		const jit = FrameUniforms.fields.jitter.value;
		// the scene's TAA jitter spans half a pixel ( tuned for the tracer's soft detail ); the craft's hard edges need the full pixel to resolve
		const jx = jit ? jit.x * width * JITTER_GAIN / 2 : 0, jy = jit ? jit.y * height * JITTER_GAIN / 2 : 0;
		setFrameCamera( rel, width, height, { jitterX: jx, jitterY: jy, prevViewProj: this._prevRelVP, prevCameraPos: this._zero ??= new Vector3(), block: this.view } );

		// cascades are fitted in camera-relative space: refit them all whenever the craft moved or the view turned
		this._lastRel ??= new Vector3(); this._lastQ ??= rel.quaternion.clone();
		if ( this._lastRel.distanceToSquared( pos ) > 4e-8 || this._lastQ.angleTo( rel.quaternion ) > 2e-3 ) {

			for ( const c of this.shadows.cascades ) c.dirty = true;
			this._lastRel.copy( pos ); this._lastQ.copy( rel.quaternion );

		}

		const idx = this.shadows.update( rel, G.sunDir.value );
		ShadowUniforms.fields.enabled.value = 1; // the engine switches shadows off for a sun below the horizon; here "down" is meaningless
		this.shadows.render( scene, mr, idx );

		const common = {
			camera: rel, frameBlock: this.view, kind: 'main', colorViews: [ this.color.view(), this.velocity.view(), this.mask.view() ], colorFormats: FORMATS,
			depthView: this.depth.view( { dimension: '2d', mipLevelCount: 1 } ), depthFormat: 'depth32float',
			clearColors: [ null, null, null ], clearDepth: null,
		};
		mr.render( scene, { ...common, label: 'ship opaque', layerMask: 1 << LAYERS.OPAQUE } );
		mr.render( scene, { ...common, label: 'ship plumes', late: true, layerMask: 1 << LAYERS.TRANSPARENT } );

		pos.copy( this._keep );
		this.scene.updateMatrixWorld();
		this._prevRelVP = ( this._prevRelVP ?? new Matrix4() ).multiplyMatrices( rel.projectionMatrix, rel.matrixWorldInverse );

	}

}
