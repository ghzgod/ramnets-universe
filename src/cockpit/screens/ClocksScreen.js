import { C, Screen, text, font } from './theme.js';

const p2 = ( v ) => String( v ).padStart( 2, '0' );

// 872 -> "00:14:32"; 274328 with plus -> "+3d 04:12:08"
export function formatClock( seconds, plus = false ) {

	const s = Math.max( 0, Math.floor( seconds ) );
	const d = Math.floor( s / 86400 );
	const body = `${ p2( Math.floor( s / 3600 ) % 24 ) }:${ p2( Math.floor( s / 60 ) % 60 ) }:${ p2( s % 60 ) }`;
	return ( plus ? '+' : '' ) + ( d > 0 ? `${ d }d ${ body }` : body );

}

const LEFT = 26, LEFT_W = 112; // logical px ( canvas / 4 ): the canvas is 298 wide
const RIGHT_X = 166, RIGHT_W = 112;

export class ClocksScreen extends Screen {

	constructor() {

		super( 1192, 248 );
		this.ship = formatClock( 872 );
		this.outside = formatClock( 11528, true );

	}

	setClocks( shipSeconds, outsideSeconds ) {

		const a = formatClock( shipSeconds ), b = formatClock( outsideSeconds, true );
		if ( a === this.ship && b === this.outside ) return;
		this.ship = a;
		this.outside = b;
		this.dirty = true;

	}

	paint( ctx ) {

		ctx.fillStyle = C.bg;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( 4, 4 );
		// the bezel lip hides a few pixels at each edge and the glass is viewed at a slant: a wide safe margin on every side
		text( ctx, 'SHIP', LEFT, 17, { size: 6, color: C.dim, ls: 1 } );
		text( ctx, 'OUTSIDE', RIGHT_X, 17, { size: 6, color: C.dim, ls: 1 } );
		this.numerals( ctx, this.ship, LEFT, LEFT_W, C.text );
		this.numerals( ctx, this.outside, RIGHT_X, RIGHT_W, C.amber );

	}

	numerals( ctx, str, x, maxW, color ) {

		let size = 19;
		ctx.font = font( size );
		const w = ctx.measureText( str ).width;
		if ( w > maxW ) size = Math.floor( size * maxW / w * 10 ) / 10;
		text( ctx, str, x, 47, { size, color } );

	}

}
