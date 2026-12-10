import { Mesh } from '../engine/scene/Mesh.js';
import { BufferGeometry } from '../engine/geometry/BufferGeometry.js';
import { BufferAttribute } from '../engine/geometry/BufferAttribute.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { uploadCellMips, raiseAnisotropy } from './cellMips.js';
import { loadGLB, decodeImage } from '../engine/loaders/GLTF.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import { Color } from '../engine/math/index.js';
import { SHIP_CONSTANTS } from './shipConstants.js';
import { craftExteriorMaterial, craftInteriorMaterial, craftExteriorNames, cabinLightMaterial, glassMaterial, lampMaterial } from './ShipMaterials.js';

// The craft model: public/ship/craft.glb, modelled in Blender by tools/ranger ( build.py: the Ranger hull, glass, cabin shell and cabin
// hardware in one hierarchy, hull frame, metres ). Two atlases ride in it: the baked hull atlas ( material `ranger` ) and the cabin cell
// library ( the `i_` materials ), each as base colour, normal, ORM and ( cabin ) emissive. fetchCraft() is network + decode only and runs at
// idle; buildCraft() makes the GPU textures, materials and meshes the first time the ship is entered.

export const CRAFT_URL = 'ship/craft.glb';
const LAMPS = { i_lamp_warm: [ 1.8, 1.45, 1.0 ], i_lamp_cool: [ 1.7, 2.0, 2.5 ], i_lamp_amber: [ 3.0, 1.5, 0.35 ] };

export async function fetchCraft( url = CRAFT_URL ) {

	const gltf = await loadGLB( url );
	// one image at a time with a pause between: each 4096 px read-back is a long main-thread task, and run together they stall frames
	const pixels = [];
	for ( const im of gltf.images ) {

		pixels.push( await decodeImage( im.bytes, im.mimeType ) );
		await new Promise( ( r ) => setTimeout( r, 60 ) );

	}
	return { gltf, pixels };

}

// the textures of one atlas group, from the glTF material that names them
function atlasTextures( data, matName, cache ) {

	const g = data.gltf, gm = g.materials.find( ( m ) => m.name === matName );
	const make = ( info, srgb, label ) => {

		if ( ! info ) return null;
		const src = g.textures[ info.index ].source, key = src + ( srgb ? 's' : 'l' );
		if ( ! cache.has( key ) ) {

			const px = data.pixels[ src ];
			const t = new Texture( { label: 'craft ' + label, width: px.width, height: px.height, format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', data: px.data, mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'anisoRepeat' } );
			t.getGPU();
			if ( matName.startsWith( 'i_' ) ) uploadCellMips( t, px, SHIP_CONSTANTS.ATLAS.int.cell ); else generateMipmaps( t );
			cache.set( key, t );

		}

		return cache.get( key );

	};

	const pbr = gm.pbrMetallicRoughness || {};
	return { base: make( pbr.baseColorTexture, true, matName + ' base' ), nrm: make( gm.normalTexture, false, matName + ' normal' ), orm: make( pbr.metallicRoughnessTexture, false, matName + ' orm' ), emi: make( gm.emissiveTexture, true, matName + ' emissive' ) };

}

const toFloat = ( a, want = a.itemSize ) => {

	if ( a.array instanceof Float32Array ) return a.array;
	const k = a.normalized ? 1 / ( a.array instanceof Uint8Array ? 255 : a.array instanceof Uint16Array ? 65535 : a.array instanceof Int8Array ? 127 : a.array instanceof Int16Array ? 32767 : 1 ) : 1;
	if ( a.itemSize === 4 && want === 3 ) return Float32Array.from( { length: a.array.length / 4 * 3 }, ( _, i ) => a.array[ ( i / 3 | 0 ) * 4 + i % 3 ] * k );
	return Float32Array.from( a.array, ( v ) => v * k );

};

// meshes by node name and material: { key, name, material, mesh }; the caller parents them
export function buildCraft( data ) {

	raiseAnisotropy();

	const g = data.gltf, cache = new Map(), mats = new Map(), out = [];
	const extTex = atlasTextures( data, 'ranger', cache );
	const intName = g.materials.find( ( m ) => m.name.startsWith( 'i_' ) && SHIP_CONSTANTS.ATLAS.int.cells[ m.name.slice( 2 ) ] );
	const intTex = intName ? atlasTextures( data, intName.name, cache ) : null;
	const none = new Color().setRGB( 0, 0, 0 );
	const material = ( name ) => {

		if ( mats.has( name ) ) return mats.get( name );
		let m;
		if ( craftExteriorNames.includes( name ) ) m = craftExteriorMaterial( name, extTex );
		else if ( name === 'glass' ) m = glassMaterial();
		else if ( name.startsWith( 'light_' ) ) m = lampMaterial( name, none );
		else if ( LAMPS[ name ] ) m = cabinLightMaterial( name.slice( 2 ), LAMPS[ name ] );
		else if ( name.startsWith( 'i_' ) && SHIP_CONSTANTS.ATLAS.int.cells[ name.slice( 2 ) ] ) m = craftInteriorMaterial( name.slice( 2 ), intTex );
		else throw new Error( 'craft: no material for ' + name );
		mats.set( name, m );
		return m;

	};

	for ( const node of g.nodes ) {

		if ( node.mesh === undefined ) continue;
		for ( const p of g.meshes[ node.mesh ] ) {

			const A = p.attributes, name = g.materials[ p.material ].name;
			const geo = new BufferGeometry();
			geo.setAttribute( 'position', new BufferAttribute( toFloat( A.POSITION ), 3 ) );
			geo.setAttribute( 'normal', new BufferAttribute( toFloat( A.NORMAL, 3 ), 3 ) );
			geo.setAttribute( 'uv', new BufferAttribute( toFloat( A.TEXCOORD_0 ), 2 ) );
			const n = A.POSITION.array.length / 3;
			let col;
			if ( A.COLOR_0 ) {

				const c = toFloat( A.COLOR_0 );
				col = A.COLOR_0.itemSize === 4 ? Float32Array.from( { length: n * 3 }, ( _, i ) => c[ ( i / 3 | 0 ) * 4 + i % 3 ] ) : c;

			} else col = new Float32Array( n * 3 ).fill( 1 );
			geo.setAttribute( 'color', new BufferAttribute( col, 3 ) );
			if ( p.indices ) geo.setIndex( new BufferAttribute( p.indices instanceof Uint32Array || p.indices instanceof Uint16Array ? p.indices : Uint32Array.from( p.indices ), 1 ) );
			geo.computeBoundingSphere();
			const m = new Mesh( geo, material( name ) );
			const key = node.name + '_' + name;
			m.name = 'ship ' + key;
			const transparent = name === 'glass';
			m.castShadow = ! transparent && ! name.startsWith( 'light_' ) && ! name.startsWith( 'i_' ); // the cabin is baked and lit:false, its shadows never reach the hull
			if ( transparent ) m.layers.set( LAYERS.TRANSPARENT );
			out.push( { key, node: node.name, name, mesh: m } );

		}

	}

	return { meshes: out, materials: mats };

}
