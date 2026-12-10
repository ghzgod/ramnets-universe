import { C, Screen, text, fit, font } from './theme.js';

const S = 4;
// the visor is 3 : 1: 240 x 80 units at 4 px a unit
const PANE_L = [ 3, 3, 147, 74 ], PANE_R = [ 157, 3, 80, 74 ];
const SEAM = [ 152, 3, 3, 74 ];
const ROW = 7.6, VISIBLE = 8, FEED_X = 7, FEED_W = 139, SET_X = 162;
const TONE = { info: C.marsFeed, new: C.marsNew, warn: C.amber };
const DRIP = 2;
const TALK = 3.2; // s the cue light blinks after Mars says something

const SETTINGS = [ [ 'HONESTY', 0.9, '90%', 20 ], [ 'HUMOR', 0.75, '75%', 29 ], [ 'DISCRETION', 1, '100%', 38 ] ];

export class MarsScreen extends Screen {

	constructor() {

		super( 960, 320 );
		this.lines = [];
		this.queue = [];
		this.drip = 0;
		this.t = 0;
		this.blink = true;
		this.talk = 0; // seconds of blinking left
		this.poll = 0;
		this.pollT = 0;
		this.pollShown = 0;
		this.truncate = true;

	}

	push( text, tone = 'info' ) {

		if ( text ) this.talk = TALK;
		this.lines.push( { text: text || '', tone } );
		if ( this.lines.length > 200 ) this.lines.shift();
		this.dirty = true;

	}

	// items: { text, tone, at }. The first few show at once, the rest arrive one every ~2 s.
	setFeed( items ) {

		this.lines = [];
		this.queue = ( items || [] ).slice();
		this.drip = 0;
		for ( let i = 0; i < 5 && this.queue.length; i ++ ) {

			const it = this.queue.shift();
			this.push( it.text, it.tone );

		}

		this.dirty = true;

	}

	say( str, tone = 'info' ) {

		this.push( str, tone );
		if ( this.onSay ) this.onSay( str, tone ); // the voice, when the cockpit has one

	}

	setLastPoll( seconds ) {

		this.poll = seconds;
		this.pollT = 0;
		this.pollShown = Math.floor( seconds );
		this.dirty = true;

	}

	update( dt ) {

		this.t += dt;
		// the cue light glows steady at idle and blinks ( 2 / s ) while Mars is saying something
		if ( this.talk > 0 ) this.talk = Math.max( 0, this.talk - dt );
		const on = this.talk > 0 ? ( this.t % 0.5 ) < 0.25 : true;
		if ( on !== this.blink ) {

			this.blink = on;
			this.dirty = true;

		}

		if ( this.queue.length ) {

			this.drip += dt;
			if ( this.drip >= DRIP ) {

				this.drip -= DRIP;
				const it = this.queue.shift();
				this.push( it.text, it.tone );

			}

		}

		this.pollT += dt;
		const shown = Math.floor( this.poll + this.pollT );
		if ( shown !== this.pollShown ) {

			this.pollShown = shown;
			this.dirty = true;

		}

	}

	paint( ctx ) {

		ctx.fillStyle = C.marsBezel;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( S, S );
		ctx.fillStyle = C.marsPane;
		ctx.fillRect( ...PANE_L );
		ctx.fillRect( ...PANE_R );
		ctx.fillStyle = C.marsSeam;
		ctx.fillRect( ...SEAM );

		// feed pane: everything below is clipped to the pane
		ctx.save();
		ctx.beginPath(); ctx.rect( ...PANE_L ); ctx.clip();
		text( ctx, 'MARS FEED', FEED_X, 11, { size: 3.6, color: C.marsFeedHead, ls: 0.4 } );
		const vis = this.lines.slice( - VISIBLE );
		ctx.font = font( 3.6 );
		vis.forEach( ( l, i ) => {

			if ( ! l.text ) return;
			const str = '> ' + l.text;
			text( ctx, this.truncate ? fit( ctx, str, FEED_W ) : str, FEED_X, 11 + ROW * ( i + 1 ), { size: 3.6, color: TONE[ l.tone ] || C.marsFeed } );

		} );
		ctx.restore();

		// settings pane
		ctx.save();
		ctx.beginPath(); ctx.rect( ...PANE_R ); ctx.clip();
		text( ctx, 'SETTINGS', SET_X, 11, { size: 3.6, color: C.marsGreenHead, ls: 0.4 } );
		for ( const [ label, v, pct, by ] of SETTINGS ) {

			text( ctx, label, SET_X, by, { size: 3.6, color: C.marsGreen } );
			text( ctx, pct, SET_X + 70, by, { size: 3.6, color: C.marsGreen, align: 'right' } );
			ctx.fillStyle = C.marsTrack;
			ctx.fillRect( SET_X, by + 2.2, 68, 2.2 );
			ctx.fillStyle = C.marsGreen;
			ctx.fillRect( SET_X, by + 2.2, 68 * v, 2.2 );

		}

		text( ctx, 'CUE LIGHT', SET_X, 49, { size: 3.6, color: C.marsGreenDim } );
		ctx.fillStyle = C.marsGreen;
		ctx.globalAlpha = this.blink ? 1 : 0.2;
		ctx.beginPath(); ctx.arc( SET_X + 72, 47.6, 2, 0, Math.PI * 2 ); ctx.fill();
		ctx.globalAlpha = 1;
		text( ctx, 'FEED  AUTO', SET_X, 57, { size: 3.6, color: C.marsGreenDim } );
		text( ctx, 'SOURCE GITHUB', SET_X, 65, { size: 3.6, color: C.marsGreenDim } );
		text( ctx, `LAST POLL ${ this.pollShown }s`, SET_X, 73, { size: 3.6, color: C.marsGreenDim } );
		ctx.restore();

		// glass glare
		ctx.fillStyle = 'rgba(255,255,255,0.035)';
		ctx.beginPath();
		ctx.moveTo( 3, 77 ); ctx.lineTo( 60, 3 ); ctx.lineTo( 90, 3 ); ctx.lineTo( 33, 77 ); ctx.closePath();
		ctx.moveTo( 157, 77 ); ctx.lineTo( 205, 3 ); ctx.lineTo( 225, 3 ); ctx.lineTo( 177, 77 ); ctx.closePath();
		ctx.fill();

	}

}
