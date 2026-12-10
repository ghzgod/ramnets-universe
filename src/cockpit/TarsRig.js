import { Mesh, Vector3, Quaternion, Matrix4, BufferGeometry, Float32BufferAttribute } from '../engine/index.js';
import { BufferAttribute } from '../engine/geometry/BufferAttribute.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { loadGLB, decodeImage } from '../engine/loaders/GLTF.js';
import { TARS, DEG } from './layout.js';
import { basisMatrix } from './Soup.js';
import { screenMaterial, tarsGlbMaterial } from './CockpitMaterials.js';

// TARS' motion and his model. While he speaks the four segments shift a little: each top and bottom half turns a few degrees
// about the hinge and slides a couple of centimetres, eased in and out, never while he is silent. The motion is driven by the
// voice's audio start ( screen.speaking ) and its level, never by a text push, and TARS never turns to face the player.
//
// The model is public/tars/tars.glb when it exists ( metres, +Y up, facing -Z, origin at floor centre, root "tars", mesh nodes
// tars_s0_top, tars_s0_bot ... tars_s3_bot with their pivots at the hinges, tars_display, materials tars_metal, tars_dark,
// tars_display ). If it cannot be loaded there is no robot: the pill still works and the line is spoken.

export const TARS_GLB = 'tars/tars.glb';
const TURN = 3.2 * DEG; // peak turn of a half about its hinge
const SLIDE = 0.018; // peak slide, metres
const _up = new Vector3( 0, 1, 0 );
const _q = new Quaternion();
const _m = new Matrix4();

const toFloat = ( a ) => ( a.array instanceof Float32Array ? a.array : Float32Array.from( a.array ) );

export class TarsRig {

	constructor( { reduced = false } = {} ) {

		this.reduced = reduced;
		this.amp = 0; // 0..1, eased
		this.t = 0;
		this.segments = []; // { mesh, restPos, restQuat, sign, phase, i }
		this.model = null; // { meshes, display, hide: [ meshes it replaces ] }
		this.pose = { turn: 0, slide: 0 }; // the current peak values, for tests
		this.loaded = false;
		this.displayAspect = 3; // width over height of the screen canvas ( 960 x 320 )

	}

	// target: speaking ( the audio is playing ), level: 0..1
	update( dt, speaking, level = 0 ) {

		this.t += dt;
		const goal = this.reduced ? 0 : speaking ? 1 : 0;
		const k = 1 - Math.exp( - dt * 5 );
		this.amp += ( goal - this.amp ) * k;
		if ( Math.abs( this.amp - goal ) < 1e-3 ) this.amp = goal;
		const drive = this.amp * ( 0.55 + 0.45 * Math.min( 1, level * 1.5 ) );
		this.pose.turn = drive * TURN;
		this.pose.slide = drive * SLIDE;
		for ( const s of this.segments ) {

			const w = Math.sin( this.t * 1.7 + s.phase ) * drive;
			_q.setFromAxisAngle( _up, s.sign * TURN * w );
			s.mesh.quaternion.copy( _q ).multiply( s.restQuat );
			s.mesh.position.copy( s.restPos ).addScaledVector( TARS.right, - s.sign * SLIDE * w );

		}

	}

	// fetch, decode and build tars.glb; resolves to the model or null ( missing or unreadable )
	async load( ship, displayTexture, url = TARS_GLB ) {

		let gltf;
		try {

			gltf = await loadGLB( url );
			if ( ! gltf.nodes.some( ( n ) => n.name === 'tars_display' ) ) throw new Error( 'no tars_display' );

		} catch { return null; }

		try {

			const pixels = [];
			for ( const im of gltf.images ) { pixels.push( await decodeImage( im.bytes, im.mimeType ) ); await new Promise( ( r ) => setTimeout( r, 30 ) ); }
			this.model = this._build( ship, gltf, pixels, displayTexture );
			this.loaded = true;
			return this.model;

		} catch ( e ) {

			console.info( 'TARS model unusable, not shown: ' + ( e && e.message || e ) );
			return null;

		}

	}

	_build( ship, gltf, pixels, displayTexture ) {

		const texCache = new Map();
		const tex = ( info, srgb, label ) => {

			if ( ! info ) return null;
			const src = gltf.textures[ info.index ].source, key = src + ( srgb ? 's' : 'l' );
			if ( ! texCache.has( key ) ) {

				const px = pixels[ src ];
				const t = new Texture( { label: 'tars ' + label, width: px.width, height: px.height, format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', data: px.data, mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'anisoRepeat' } );
				t.getGPU();
				generateMipmaps( t );
				texCache.set( key, t );

			}

			return texCache.get( key );

		};

		const mats = new Map();
		const material = ( gm ) => {

			const name = gm.name || 'tars_metal';
			if ( mats.has( name ) ) return mats.get( name );
			let m;
			if ( name === 'tars_display' ) m = screenMaterial( 'tars', displayTexture );
			else {

				const pbr = gm.pbrMetallicRoughness || {};
				m = tarsGlbMaterial( {
					base: tex( pbr.baseColorTexture, true, name + ' base' ), nrm: tex( gm.normalTexture, false, name + ' normal' ), orm: tex( pbr.metallicRoughnessTexture, false, name + ' orm' ),
					color: pbr.baseColorFactor || [ 0.8, 0.8, 0.8, 1 ], rough: pbr.roughnessFactor ?? 0.5, metal: pbr.metallicFactor ?? ( name === 'tars_metal' ? 1 : 0 ), name
				} );

			}

			mats.set( name, m );
			return m;

		};

		// world matrix of every node in the model frame, then into the ship: x is his left, -z his front
		const toShip = basisMatrix( TARS.right.clone().negate(), _up.clone(), TARS.normal.clone().negate(), TARS.base );
		const world = Array.from( { length: gltf.nodes.length } );
		const walk = ( i, parent ) => {

			const n = gltf.nodes[ i ];
			const local = new Matrix4().compose( new Vector3( ...( n.t || [ 0, 0, 0 ] ) ), new Quaternion( ...( n.r || [ 0, 0, 0, 1 ] ) ), new Vector3( ...( n.s || [ 1, 1, 1 ] ) ) );
			world[ i ] = parent.clone().multiply( local );
			for ( const c of n.children || [] ) walk( c, world[ i ] );

		};

		for ( const r of gltf.roots ) walk( r, toShip );
		const meshes = [], segments = [];
		let display = null;
		gltf.nodes.forEach( ( n, i ) => {

			if ( n.mesh === undefined || ! world[ i ] ) return;
			const pos = new Vector3(), quat = new Quaternion(), scl = new Vector3();
			world[ i ].decompose( pos, quat, scl );
			for ( const p of gltf.meshes[ n.mesh ] ) {

				const A = p.attributes;
				const geo = new BufferGeometry();
				const nrm = A.NORMAL ? Float32Array.from( toFloat( A.NORMAL ) ) : new Float32Array( A.POSITION.array.length );
				const uvs = A.TEXCOORD_0 ? Float32Array.from( toFloat( A.TEXCOORD_0 ) ) : new Float32Array( A.POSITION.array.length / 3 * 2 );
				let idx = p.indices ? ( p.indices instanceof Uint32Array ? p.indices : Uint32Array.from( p.indices ) ) : null;
				if ( n.name === 'tars_display' ) {

					// the glb quad faces +z ( away from his front ) with u running the wrong way for a viewer in front of him, and
					// the screen canvas is wider than the quad: face it forward, mirror u, and letterbox v so the canvas keeps its
					// proportions ( the rows beyond the canvas edge clamp to its bezel colour )
					const P = toFloat( A.POSITION );
					let x0 = Infinity, x1 = - Infinity, y0 = Infinity, y1 = - Infinity;
					for ( let i = 0; i < P.length; i += 3 ) { x0 = Math.min( x0, P[ i ] ); x1 = Math.max( x1, P[ i ] ); y0 = Math.min( y0, P[ i + 1 ] ); y1 = Math.max( y1, P[ i + 1 ] ); }
					const fit = ( ( x1 - x0 ) / ( y1 - y0 ) ) / ( this.displayAspect || 3 );
					for ( let i = 0; i < nrm.length; i += 3 ) nrm[ i + 2 ] = - Math.abs( nrm[ i + 2 ] || 1 );
					for ( let i = 0; i < uvs.length; i += 2 ) { uvs[ i ] = 1 - uvs[ i ]; uvs[ i + 1 ] = 0.5 + ( uvs[ i + 1 ] - 0.5 ) / fit; }
					if ( idx ) { idx = Uint32Array.from( idx ); for ( let i = 0; i + 2 < idx.length; i += 3 ) { const s = idx[ i + 1 ]; idx[ i + 1 ] = idx[ i + 2 ]; idx[ i + 2 ] = s; } }

				}

				geo.setAttribute( 'position', new Float32BufferAttribute( toFloat( A.POSITION ), 3 ) );
				geo.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
				geo.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
				geo.setAttribute( 'color', new Float32BufferAttribute( new Float32Array( A.POSITION.array.length ).fill( 1 ), 3 ) );
				if ( idx ) geo.setIndex( new BufferAttribute( idx, 1 ) );
				geo.userData.keepUV = true;
				geo.computeBoundingSphere();
				const mesh = new Mesh( geo, material( gltf.materials[ p.material ] || {} ) );
				mesh.position.copy( pos ); mesh.quaternion.copy( quat ); mesh.scale.copy( scl );
				meshes.push( { node: n.name, mesh } );
				if ( n.name === 'tars_display' ) display = mesh;
				const m = /^tars_s([0-3])_(top|bot)$/.exec( n.name || '' );
				if ( m ) segments.push( { mesh, restPos: pos.clone(), restQuat: quat.clone(), sign: m[ 2 ] === 'top' ? 1 : - 1, phase: Number( m[ 1 ] ) * 1.3, i: Number( m[ 1 ] ) } );

			}

		} );
		this.segments = segments;
		return { meshes, display };

	}

}
