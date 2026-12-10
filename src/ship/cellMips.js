import { GPU } from '../engine/gpu/GPU.js';

// Mip chain for a cell atlas ( tools/ranger/int_atlas.py ): every cell is box-filtered on its own with wrap-around ( the shader tiles
// a cell with fract() ), so a coarse level never mixes a cell with its neighbour in the atlas. That bleed is what turned the floor and
// the dash into grey streaks at grazing angles. Levels below one texel per cell fall back to a plain box filter.
// Also raises the shared repeat / clamp samplers to 16x anisotropy.

let raised = false;
export function raiseAnisotropy() {

	if ( raised || ! GPU.device || ! GPU.samplers ) return;
	raised = true;
	const lin = { magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 16 };
	GPU.samplers.anisoRepeat = GPU.device.createSampler( { ...lin, addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' } );
	GPU.samplers.anisoClamp = GPU.device.createSampler( { ...lin, addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' } );

}

function down( src, w, h, cell ) {

	const nw = Math.max( 1, w >> 1 ), nh = Math.max( 1, h >> 1 ), out = new Uint8Array( nw * nh * 4 );
	const cw = cell, nc = Math.max( 1, cell >> 1 ); // cell edge in the source and the result
	for ( let y = 0; y < nh; y ++ ) {

		const cy = Math.floor( y / nc ) * cw, ly = y % nc;
		for ( let x = 0; x < nw; x ++ ) {

			const cx = Math.floor( x / nc ) * cw, lx = x % nc;
			const sx0 = cell > 1 ? cx + ( lx * 2 ) % cw : x * 2, sy0 = cell > 1 ? cy + ( ly * 2 ) % cw : y * 2;
			const sx1 = cell > 1 ? cx + ( lx * 2 + 1 ) % cw : Math.min( w - 1, x * 2 + 1 ), sy1 = cell > 1 ? cy + ( ly * 2 + 1 ) % cw : Math.min( h - 1, y * 2 + 1 );
			const a = ( sy0 * w + sx0 ) * 4, b = ( sy0 * w + sx1 ) * 4, c = ( sy1 * w + sx0 ) * 4, d = ( sy1 * w + sx1 ) * 4, o = ( y * nw + x ) * 4;
			for ( let k = 0; k < 4; k ++ ) out[ o + k ] = ( src[ a + k ] + src[ b + k ] + src[ c + k ] + src[ d + k ] + 2 ) >> 2;

		}

	}

	return { data: out, w: nw, h: nh, cell: nc };

}

// texture: engine Texture ( mips: true, level 0 already uploaded ), px: { data: Uint8Array rgba, width, height }, cell: cell edge in texels
export function uploadCellMips( texture, px, cell ) {

	const g = texture.getGPU();
	let cur = { data: new Uint8Array( px.data.buffer, px.data.byteOffset, px.data.byteLength ), w: px.width, h: px.height, cell };
	for ( let level = 1; level < texture.mipLevelCount; level ++ ) {

		cur = down( cur.data, cur.w, cur.h, cur.cell );
		GPU.device.queue.writeTexture( { texture: g, mipLevel: level }, cur.data, { bytesPerRow: cur.w * 4 }, { width: cur.w, height: cur.h } );

	}

}
