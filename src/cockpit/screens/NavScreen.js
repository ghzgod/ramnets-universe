import { C, Screen, text, fit, font } from './theme.js';

const S = 4;
const CX = 127, CY = 42;
const SQ = 22 / 96;

// Plot radius in screen units from a radius in M: log scale, 2 M at 12, 40 M at 96.
export const plotRadius = ( r ) => Math.max( 12, Math.min( 100, 12 + 84 * Math.log( Math.max( r, 0.01 ) / 2 ) / Math.log( 20 ) ) );

const place = ( b ) => {

	const rho = plotRadius( b.r );
	return [ CX + rho * Math.cos( b.angle ), CY + rho * SQ * Math.sin( b.angle ) ];

};

export class NavScreen extends Screen {

	constructor() {

		super( 1016, 296 );
		this.course = null;
		this.bodies = [];
		this.ship = { angle: 3.4, r: 12 };

	}

	setCourse( name ) {

		const v = name || null;
		if ( v === this.course ) return;
		this.course = v;
		this.dirty = true;

	}

	setBodies( list ) {

		this.bodies = list || [];
		this.dirty = true;

	}

	setShip( ship ) {

		this.ship = ship;
		this.dirty = true;

	}

	paint( ctx ) {

		ctx.fillStyle = C.bg;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( S, S );

		text( ctx, 'NAV', 8, 12, { size: 6, color: C.dim, ls: 1 } );

		ctx.save();
		ctx.translate( CX, CY );
		ctx.lineWidth = 1;
		ctx.strokeStyle = C.rule;
		ctx.beginPath(); ctx.ellipse( 0, 0, 96, 22, 0, 0, Math.PI * 2 ); ctx.stroke();
		ctx.strokeStyle = C.ring;
		ctx.beginPath(); ctx.ellipse( 0, 0, 66, 15, 0, 0, Math.PI * 2 ); ctx.stroke();
		ctx.globalAlpha = 0.7;
		ctx.strokeStyle = C.amber;
		ctx.beginPath(); ctx.ellipse( 0, 0, 24, 4, 0, 0, Math.PI * 2 ); ctx.stroke();
		ctx.globalAlpha = 1;
		ctx.restore();

		// the hole: black disk with a faint cyan rim
		ctx.fillStyle = '#000';
		ctx.globalAlpha = 1;
		ctx.beginPath(); ctx.arc( CX, CY, 7, 0, Math.PI * 2 ); ctx.fill();
		ctx.globalAlpha = 0.7;
		ctx.strokeStyle = C.text;
		ctx.lineWidth = 1;
		ctx.stroke();
		ctx.globalAlpha = 1;

		let target = null;
		for ( const b of this.bodies ) {

			const [ x, y ] = place( b );
			if ( this.course && b.name && b.name === this.course ) target = [ x, y ];
			ctx.fillStyle = C.dim;
			ctx.beginPath(); ctx.arc( x, y, 2, 0, Math.PI * 2 ); ctx.fill();

		}

		const ship = this.ship ? place( this.ship ) : null;
		if ( ship ) {

			ctx.fillStyle = C.text;
			ctx.beginPath(); ctx.arc( ship[ 0 ], ship[ 1 ], 2.5, 0, Math.PI * 2 ); ctx.fill();

		}

		if ( this.course && target ) {

			ctx.strokeStyle = C.amber;
			ctx.lineWidth = 1;
			ctx.beginPath(); ctx.arc( target[ 0 ], target[ 1 ], 6, 0, Math.PI * 2 ); ctx.stroke();
			if ( ship ) {

				ctx.setLineDash( [ 3, 3 ] );
				ctx.beginPath();
				ctx.moveTo( ship[ 0 ], ship[ 1 ] );
				ctx.quadraticCurveTo( ( ship[ 0 ] + target[ 0 ] ) / 2, ( ship[ 1 ] + target[ 1 ] ) / 2 - 24, target[ 0 ], target[ 1 ] );
				ctx.stroke();
				ctx.setLineDash( [] );

			}

		}

		ctx.font = font( 6 );
		if ( this.course ) text( ctx, fit( ctx, 'COURSE ' + this.course.toUpperCase(), 238 ), 8, 68, { size: 6, color: C.amber } );
		else text( ctx, 'NO COURSE SET', 8, 68, { size: 6, color: C.dim } );

	}

}
