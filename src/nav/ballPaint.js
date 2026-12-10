// The attitude ball painted on a 2D canvas, for the cockpit dash's Flight screen ( the chase view's ball is the GPU one, NavBall.js ).
// The same picture: a sphere seen from behind the ship, sky above and ground below the local horizontal, a horizon line, a pitch ladder
// every 15 degrees, and the markers. att: { rad, north ( unit vectors in ship axes ), marks: [ { id, col, s } ] }.
import { TAU } from './bodies.js';

const SKY = [ 29, 95, 134 ], GROUND = [ 107, 74, 40 ];
const SS = 4; // canvas px per ctx unit ( the screen painters scale by 4 )

const css = ( c, a = 1 ) => `rgba(${ Math.round( c[ 0 ] * 255 ) },${ Math.round( c[ 1 ] * 255 ) },${ Math.round( c[ 2 ] * 255 ) },${ a })`;

function shade( cache, R, att ) {

	const D = Math.ceil( 2 * R * SS );
	if ( ! cache.canvas || cache.D !== D ) {

		cache.canvas = document.createElement( 'canvas' );
		cache.canvas.width = cache.canvas.height = D;
		cache.ctx = cache.canvas.getContext( '2d' );
		cache.img = cache.ctx.createImageData( D, D );
		cache.D = D;

	}

	const d = cache.img.data, [ rx, ry, rz ] = att.rad;
	for ( let j = 0; j < D; j ++ ) {

		const py = ( j + 0.5 ) / D * 2 - 1;
		for ( let i = 0; i < D; i ++ ) {

			const px = ( i + 0.5 ) / D * 2 - 1, r2 = px * px + py * py, o = ( j * D + i ) * 4;
			if ( r2 >= 1 ) { d[ o + 3 ] = 0; continue; }
			const nz = - Math.sqrt( 1 - r2 ), h = px * rx - py * ry + nz * rz; // the sphere point ( px, -py, nz ) against the radial direction
			const base = h > 0 ? SKY : GROUND, lit = 0.62 + 0.38 * - nz;
			const elev = Math.asin( Math.max( - 1, Math.min( 1, h ) ) ) * 57.2958, ladder = Math.abs( elev - Math.round( elev / 15 ) * 15 );
			let k = 0;
			if ( Math.abs( elev ) < 1.1 ) k = 0.95; else if ( ladder < 0.7 && Math.abs( elev ) < 80 ) k = 0.4;
			for ( let c = 0; c < 3; c ++ ) d[ o + c ] = base[ c ] * lit * ( 1 - k ) + 235 * k;
			d[ o + 3 ] = Math.min( 1, ( 1 - Math.sqrt( r2 ) ) * R * SS / 1.5 ) * 255;

		}

	}

	cache.ctx.putImageData( cache.img, 0, 0 );
	return cache.canvas;

}

function glyph( ctx, id, x, y, col, a, r ) {

	ctx.strokeStyle = css( col, a );
	ctx.fillStyle = css( col, a );
	ctx.lineWidth = 0.7;
	const ring = () => { ctx.beginPath(); ctx.arc( x, y, r, 0, TAU ); ctx.stroke(); };
	const poly = ( pts ) => { ctx.beginPath(); pts.forEach( ( p, i ) => ( i ? ctx.lineTo( x + p[ 0 ], y + p[ 1 ] ) : ctx.moveTo( x + p[ 0 ], y + p[ 1 ] ) ) ); ctx.closePath(); ctx.stroke(); };
	switch ( id ) {

		case 'prograde': ring(); ctx.beginPath(); ctx.arc( x, y, 0.7, 0, TAU ); ctx.fill(); break;
		case 'retrograde': ring(); poly( [ [ - r * 0.6, - r * 0.6 ], [ r * 0.6, r * 0.6 ] ] ); poly( [ [ r * 0.6, - r * 0.6 ], [ - r * 0.6, r * 0.6 ] ] ); break;
		case 'normal': poly( [ [ 0, - r - 0.4 ], [ r, r * 0.7 ], [ - r, r * 0.7 ] ] ); break;
		case 'antinormal': poly( [ [ 0, r + 0.4 ], [ r, - r * 0.7 ], [ - r, - r * 0.7 ] ] ); break;
		case 'radialout': ring(); poly( [ [ - r * 0.5, 0 ], [ 0, - r * 0.6 ], [ r * 0.5, 0 ] ] ); break;
		case 'radialin': ring(); poly( [ [ - r * 0.5, 0 ], [ 0, r * 0.6 ], [ r * 0.5, 0 ] ] ); break;
		default: poly( [ [ 0, - r - 0.6 ], [ r + 0.6, 0 ], [ 0, r + 0.6 ], [ - r - 0.6, 0 ] ] );

	}

}

// ctx is in screen-painter units; ( cx, cy ) the centre and R the radius
export function paintBall( ctx, cx, cy, R, att, cache ) {

	ctx.drawImage( shade( cache, R, att ), cx - R, cy - R, 2 * R, 2 * R );
	ctx.strokeStyle = 'rgba(160, 215, 240, 0.8)';
	ctx.lineWidth = 0.7;
	ctx.beginPath(); ctx.arc( cx, cy, R, 0, TAU ); ctx.stroke();
	for ( const m of att.marks ) {

		const front = m.s[ 2 ] < 0;
		glyph( ctx, m.id, cx + m.s[ 0 ] * R * 0.9, cy - m.s[ 1 ] * R * 0.9, m.col, front ? 1 : 0.4, front ? 2.4 : 1.9 );

	}

}
