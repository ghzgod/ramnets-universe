import { C, Screen, text, fit, font } from './theme.js';

const S = 4;
// the visor is 3 : 1: 240 x 80 units at 4 px a unit
const PANE_L = [ 3, 3, 147, 74 ], PANE_R = [ 157, 3, 80, 74 ];
const SEAM = [ 152, 3, 3, 74 ];
const ROW = 7.6, VISIBLE = 8, FEED_X = 7, FEED_W = 139, SET_X = 162;
const TONE = { info: C.tarsFeed, new: C.tarsNew, warn: C.amber };
const DRIP = 2;
const SHOW_MIN = 2.5, SHOW_PER_CHAR = 0.06; // s a text-only line stays on the display
const METER_BARS = 14;

const SETTINGS = [ [ 'HONESTY', 0.9, '90%', 20 ], [ 'HUMOR', 0.75, '75%', 29 ], [ 'DISCRETION', 1, '100%', 38 ] ];

export class TarsScreen extends Screen {

	constructor() {

		super( 960, 320 );
		this.lines = [];
		this.queue = [];
		this.drip = 0;
		this.t = 0;
		this.blink = true;
		// speech state: set only by the voice, at the moment its audio starts playing
		this.speaking = false;
		this.lineText = ''; // the line on the display while it is spoken, or shown as text only
		this.level = 0; // 0..1 from the voice's analyser, smoothed
		this.levelRaw = 0;
		this.textLeft = 0; // s left of a text-only line
		this.offline = false;
		this.poll = 0;
		this.pollT = 0;
		this.pollShown = 0;
		this.truncate = true;

	}

	push( text, tone = 'info' ) {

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

	// the audio of a line started: its text on the display, the meter live, the cue light blinking, the segments moving
	beginSpeech( str ) {

		this.speaking = true;
		this.lineText = str || '';
		this.textLeft = 0;
		this.dirty = true;

	}

	endSpeech() {

		this.speaking = false;
		this.levelRaw = 0;
		this.lineText = '';
		this.dirty = true;

	}

	setLevel( v ) {

		this.levelRaw = Math.max( 0, Math.min( 1, v || 0 ) );

	}

	// a line with no audio ( the live voice is not ready ): text on the display only, no talk state and no motion
	showText( str ) {

		this.lineText = str || '';
		this.textLeft = SHOW_MIN + this.lineText.length * SHOW_PER_CHAR;
		this.dirty = true;

	}

	setOffline( on ) {

		if ( this.offline === !! on ) return;
		this.offline = !! on;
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
		// the cue light glows steady at idle and blinks ( 2 / s ) while Tars is saying something
		if ( this.textLeft > 0 ) {

			this.textLeft = Math.max( 0, this.textLeft - dt );
			if ( this.textLeft === 0 && ! this.speaking ) { this.lineText = ''; this.dirty = true; }

		}

		const on = this.speaking ? ( this.t % 0.5 ) < 0.25 : true;
		const lv = this.speaking ? this.level + ( this.levelRaw - this.level ) * Math.min( 1, dt * 14 ) : 0;
		if ( Math.abs( lv - this.level ) > 0.004 || ( ! this.speaking && this.level > 0 ) ) { this.level = this.speaking ? lv : 0; this.dirty = true; }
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

		ctx.fillStyle = C.tarsBezel;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( S, S );
		ctx.fillStyle = C.tarsPane;
		ctx.fillRect( ...PANE_L );
		ctx.fillRect( ...PANE_R );
		ctx.fillStyle = C.tarsSeam;
		ctx.fillRect( ...SEAM );

		// feed pane: everything below is clipped to the pane
		ctx.save();
		ctx.beginPath(); ctx.rect( ...PANE_L ); ctx.clip();
		const showing = this.speaking || this.textLeft > 0;
		text( ctx, this.offline ? 'TARS VOICE OFFLINE' : showing ? 'TARS' : 'TARS FEED', FEED_X, 11, { size: 3.6, color: this.offline ? C.amber : C.tarsFeedHead, ls: 0.4 } );
		const vis = showing || this.offline ? [] : this.lines.slice( - VISIBLE );
		ctx.font = font( 3.6 );
		if ( showing || this.offline ) {

			// the line on the display, wrapped to the pane
			const words = ( showing ? this.lineText : 'Voice offline' ).split( /\s+/ );
			const rows = [];
			let cur = '';
			ctx.font = font( 4.6 );
			for ( const w of words ) {

				const nx = cur ? cur + ' ' + w : w;
				if ( cur && ctx.measureText( nx ).width > FEED_W ) { rows.push( cur ); cur = w; } else cur = nx;

			}

			if ( cur ) rows.push( cur );
			rows.slice( 0, 6 ).forEach( ( r, i ) => text( ctx, r, FEED_X, 21 + 8.6 * i, { size: 4.6, color: this.offline && ! showing ? C.amber : C.tarsNew } ) );

		}

		vis.forEach( ( l, i ) => {

			if ( ! l.text ) return;
			const str = '> ' + l.text;
			text( ctx, this.truncate ? fit( ctx, str, FEED_W ) : str, FEED_X, 11 + ROW * ( i + 1 ), { size: 3.6, color: TONE[ l.tone ] || C.tarsFeed } );

		} );
		ctx.restore();

		// settings pane
		ctx.save();
		ctx.beginPath(); ctx.rect( ...PANE_R ); ctx.clip();
		text( ctx, 'SETTINGS', SET_X, 11, { size: 3.6, color: C.tarsGreenHead, ls: 0.4 } );
		for ( const [ label, v, pct, by ] of SETTINGS ) {

			text( ctx, label, SET_X, by, { size: 3.6, color: C.tarsGreen } );
			text( ctx, pct, SET_X + 70, by, { size: 3.6, color: C.tarsGreen, align: 'right' } );
			ctx.fillStyle = C.tarsTrack;
			ctx.fillRect( SET_X, by + 2.2, 68, 2.2 );
			ctx.fillStyle = C.tarsGreen;
			ctx.fillRect( SET_X, by + 2.2, 68 * v, 2.2 );

		}

		text( ctx, 'CUE LIGHT', SET_X, 49, { size: 3.6, color: C.tarsGreenDim } );
		ctx.fillStyle = C.tarsGreen;
		ctx.globalAlpha = this.blink ? 1 : 0.2;
		ctx.beginPath(); ctx.arc( SET_X + 72, 47.6, 2, 0, Math.PI * 2 ); ctx.fill();
		ctx.globalAlpha = 1;
		if ( this.speaking ) {

			// the level meter, driven by the voice's analyser
			text( ctx, 'LEVEL', SET_X, 57, { size: 3.6, color: C.tarsGreenDim } );
			const bw = 68 / METER_BARS;
			for ( let i = 0; i < METER_BARS; i ++ ) {

				const lit = ( i + 0.5 ) / METER_BARS <= this.level;
				ctx.fillStyle = lit ? C.tarsGreen : C.tarsTrack;
				ctx.fillRect( SET_X + i * bw, 61, bw - 1, 10 );

			}

		} else {

			text( ctx, 'FEED  AUTO', SET_X, 57, { size: 3.6, color: C.tarsGreenDim } );
			text( ctx, 'SOURCE GITHUB', SET_X, 65, { size: 3.6, color: C.tarsGreenDim } );
			text( ctx, `LAST POLL ${ this.pollShown }s`, SET_X, 73, { size: 3.6, color: C.tarsGreenDim } );

		}
		ctx.restore();

		// glass glare
		ctx.fillStyle = 'rgba(255,255,255,0.035)';
		ctx.beginPath();
		ctx.moveTo( 3, 77 ); ctx.lineTo( 60, 3 ); ctx.lineTo( 90, 3 ); ctx.lineTo( 33, 77 ); ctx.closePath();
		ctx.moveTo( 157, 77 ); ctx.lineTo( 205, 3 ); ctx.lineTo( 225, 3 ); ctx.lineTo( 177, 77 ); ctx.closePath();
		ctx.fill();

	}

}
