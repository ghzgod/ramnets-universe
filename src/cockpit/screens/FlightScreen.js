import { C, Screen, text } from './theme.js';
import { paintBall } from '../../nav/ballPaint.js';

const S = 4;

export function formatTide( v ) {

	if ( ! Number.isFinite( v ) ) return '--';
	const a = Math.abs( v );
	if ( a > 9999 ) return v.toExponential( 1 ).replace( 'e+', 'e' );
	if ( a >= 100 ) return v.toFixed( 0 );
	if ( a >= 1 ) return v.toFixed( 2 );
	if ( a >= 0.001 || a === 0 ) return v.toFixed( 3 );
	return v.toExponential( 1 );

}

export const formatSpeed = ( c ) => `${ c.toFixed( c >= 0.995 ? 3 : 2 ) } c`;
export const formatRadius = ( m ) => `r ${ m < 100 ? m.toFixed( 1 ) : m.toFixed( 0 ) } M`;

export class FlightScreen extends Screen {

	constructor() {

		super( 616, 352 );
		this.f = { speedC: 0.21, radiusM: 14.2, tideGPerM: 0.002, hull: 'OK', spin: 0.94, proximity: 0.07, warn: false };

	}

	setFlight( f ) {

		const n = { ...this.f, ...f };
		if ( JSON.stringify( n ) === JSON.stringify( this.f ) ) return;
		this.f = n;
		this.dirty = true;

	}

	// orbital navigation: the attitude ball and its readout on the right of the screen ( att null: none, the screen as before )
	setAttitude( att ) {

		const key = att ? JSON.stringify( { r: att.rad.map( ( v ) => Math.round( v * 100 ) ), t: att.text, m: att.marks.map( ( k ) => [ k.id, k.s.map( ( v ) => Math.round( v * 100 ) ) ] ) } ) : '';
		if ( key === this._attKey ) return;
		this._attKey = key;
		this.att = att && { rad: att.rad.slice(), north: att.north.slice(), text: att.text, marks: att.marks.map( ( k ) => ( { id: k.id, col: k.col, s: k.s.slice() } ) ) };
		this.dirty = true;

	}

	paint( ctx ) {

		const f = this.f, att = this.att;
		ctx.fillStyle = C.bg;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( S, S );

		const val = f.warn ? C.amber : C.text;
		text( ctx, 'FLIGHT', 8, 14, { size: 6, color: C.dim, ls: 1 } );
		text( ctx, formatSpeed( f.speedC ), 8, 36, { size: 15, color: val } );
		text( ctx, formatRadius( f.radiusM ), att ? 8 : 88, att ? 47 : 36, { size: att ? 7 : 8, color: val } );
		text( ctx, `TIDE ${ formatTide( f.tideGPerM ) } g/m`, 8, 56, { size: 7, color: val } );
		const hullBad = f.hull && f.hull !== 'OK';
		text( ctx, `HULL ${ f.hull }   SPIN ${ f.spin.toFixed( 2 ) }`, 8, 70, { size: 7, color: hullBad || f.warn ? C.amber : C.dim } );

		ctx.fillStyle = C.track;
		ctx.fillRect( 8, 77, 138, 3 );
		ctx.fillStyle = val;
		ctx.fillRect( 8, 77, 138 * Math.max( 0, Math.min( 1, f.proximity ) ), 3 );

		if ( att ) {

			paintBall( ctx, 124, 36, 21, att, this._ball || ( this._ball = {} ) );
			text( ctx, att.text, 8, 86, { size: 5, color: C.dim } );

		}

	}

}
