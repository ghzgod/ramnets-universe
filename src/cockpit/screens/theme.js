// Shared look for the cockpit screen painters: colors, the Martian Mono face, and a Screen base class.
// Painters are pure 2D canvas code; the cockpit places each canvas on a quad as an emissive texture.

export const C = {
	bg: '#03111a', text: '#a9e4ff', dim: '#5d93ad', amber: '#f0a432', bright: '#e8f8ff',
	selBg: '#0c3147', selText: '#ffffff', rule: '#12384c', ring: '#1d4a60', track: '#0a2a3b',
	btnBg: '#061d2b', btnBorder: '#1d4a60', btnHover: '#0a2a3b', primaryBorder: '#5a3d12',
	housing: '#000000',
	marsBezel: '#0b0b0c', marsPane: '#0f1317', marsFeed: '#7fb3ff', marsFeedHead: '#cfe3ff', marsNew: '#f0c070',
	marsGreen: '#4fc46a', marsGreenHead: '#9ee8b0', marsGreenDim: '#2f8a45', marsTrack: '#123a1c', marsSeam: '#5f6163',
};

export const FAMILY = '"Martian Mono"';
export const font = ( size, weight = 400 ) => `${ weight } ${ size }px ${ FAMILY }, monospace`;

let fontUrl = './fonts/MartianMono-var.woff2';

export async function loadFont( url = fontUrl ) {

	fontUrl = url;
	if ( typeof FontFace === 'undefined' || typeof document === 'undefined' ) return false;

	try {

		const face = new FontFace( 'Martian Mono', `url(${ url })`, { weight: '100 800' } );
		await face.load();
		document.fonts.add( face );
		return true;

	} catch {

		return false;

	}

}

// Resolves once the face is registered (true) or failed (false). Painters mark themselves dirty on it.
export const ready = loadFont();

// Fit a string into maxW pixels at the current ctx font, ending in an ellipsis if cut.
export function fit( ctx, str, maxW ) {

	if ( ctx.measureText( str ).width <= maxW ) return str;
	let lo = 0, hi = str.length;
	while ( lo < hi ) {

		const mid = ( lo + hi + 1 ) >> 1;
		if ( ctx.measureText( str.slice( 0, mid ) + '…' ).width <= maxW ) lo = mid; else hi = mid - 1;

	}

	return str.slice( 0, lo ) + '…';

}

export function text( ctx, str, x, y, { size = 10, color = C.text, align = 'left', ls = 0, weight = 400 } = {} ) {

	ctx.font = font( size, weight );
	ctx.fillStyle = color;
	ctx.textAlign = align;
	ctx.textBaseline = 'alphabetic';
	ctx.letterSpacing = ls ? `${ ls }px` : '0px';
	ctx.fillText( str, x, y );
	ctx.letterSpacing = '0px';

}

export class Screen {

	constructor( width, height ) {

		this.width = width;
		this.height = height;
		this.canvas = typeof document !== 'undefined' ? document.createElement( 'canvas' ) : new OffscreenCanvas( width, height );
		this.canvas.width = width;
		this.canvas.height = height;
		this.ctx = this.canvas.getContext( '2d' );
		this.dirty = true;
		ready.then( () => { this.dirty = true; } );

	}

	// Repaints only when dirty. Returns true if it painted.
	draw() {

		if ( ! this.dirty ) return false;
		this.dirty = false;
		const ctx = this.ctx;
		ctx.save();
		ctx.setTransform( 1, 0, 0, 1, 0, 0 );
		ctx.clearRect( 0, 0, this.width, this.height );
		this.paint( ctx );
		ctx.restore();
		return true;

	}

	paint() {}
	hit() { return null; }
	hover() {}
	wheel() {}
	update() {}

}
