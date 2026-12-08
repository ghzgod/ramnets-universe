import { C, Screen, text, fit, font } from './theme.js';

const W = 1032, H = 480;
const COL_Y = 16, COL_H = 448, LX = 16, RX = 524, COL_W = 492, PAD = 12;
const LIST_X = LX + PAD, LIST_TOP = 52, LIST_BOT = COL_Y + COL_H - PAD;
const GUT_W = 24, GUT_X = LX + COL_W - PAD - GUT_W;
const LIST_W = GUT_X - 8 - LIST_X;
const ROW_H = 22, GROUP_H = 26;
const RW = COL_W - PAD * 2, RLX = RX + PAD;
const BTN_H = 32, BTN_Y = [ 224, 264 ];
const MONTHS = [ 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' ];

export function formatPushed( iso, now = Date.now() ) {

	const d = new Date( iso );
	if ( ! iso || isNaN( d ) ) return 'unknown';
	const n = new Date( now );
	if ( d.toDateString() === n.toDateString() ) return 'today';
	const base = `${ MONTHS[ d.getMonth() ] } ${ d.getDate() }`;
	return now - d.getTime() > 300 * 864e5 ? `${ base } ${ d.getFullYear() }` : base;

}

export class WorldsScreen extends Screen {

	constructor() {

		super( W, H );
		this.worlds = [];
		this.rows = [];
		this.contentH = 0;
		this.scroll = 0;
		this.sel = null;
		this.hoverRow = - 1;
		this.hoverBtn = null;
		this.hoverArrow = null;

	}

	setWorlds( list, owner = 'Ramnet' ) {

		this.worlds = list || [];
		const orig = this.worlds.filter( ( w ) => ! w.fork ), forks = this.worlds.filter( ( w ) => w.fork );
		this.rows = [];
		let y = 0;
		const add = ( label, items ) => {

			if ( ! items.length ) return;
			this.rows.push( { group: label, y, h: GROUP_H } );
			y += GROUP_H;
			for ( const w of items ) {

				this.rows.push( { w, y, h: ROW_H } );
				y += ROW_H;

			}

		};

		add( 'BUILT BY ' + String( owner ).replace( /-Lab$/i, '' ).toUpperCase(), orig );
		add( 'BROUGHT ABOARD', forks );
		this.contentH = y;
		if ( ! this.sel || ! this.worlds.some( ( w ) => w.name === this.sel ) ) this.sel = this.worlds.length ? ( orig[ 0 ] || forks[ 0 ] ).name : null;
		this.clamp();
		this.dirty = true;

	}

	select( name ) {

		if ( ! this.worlds.some( ( w ) => w.name === name ) ) return;
		this.sel = name;
		const r = this.rows.find( ( row ) => row.w && row.w.name === name );
		if ( r ) {

			const vis = LIST_BOT - LIST_TOP;
			if ( r.y < this.scroll ) this.scroll = r.y;
			else if ( r.y + r.h > this.scroll + vis ) this.scroll = r.y + r.h - vis;
			this.clamp();

		}

		this.dirty = true;

	}

	get selected() {

		return this.worlds.find( ( w ) => w.name === this.sel ) || null;

	}

	clamp() {

		this.scroll = Math.max( 0, Math.min( this.scroll, Math.max( 0, this.contentH - ( LIST_BOT - LIST_TOP ) ) ) );

	}

	wheel( dy ) {

		const before = this.scroll;
		this.scroll += dy;
		this.clamp();
		if ( this.scroll !== before ) this.dirty = true;

	}

	// centers in u,v of a row or a button, for the cockpit and the tests
	rowCenter( name ) {

		const r = this.rows.find( ( row ) => row.w && row.w.name === name );
		if ( ! r ) return null;
		return { u: ( LIST_X + LIST_W / 2 ) / W, v: ( LIST_TOP + r.y - this.scroll + r.h / 2 ) / H };

	}

	buttonCenter( which ) {

		const i = which === 'fly' ? 0 : 1;
		return { u: ( RLX + RW / 2 ) / W, v: ( BTN_Y[ i ] + BTN_H / 2 ) / H };

	}

	probe( u, v ) {

		const x = u * W, y = v * H;
		const res = { row: - 1, btn: null, arrow: null };
		if ( x >= GUT_X && x <= GUT_X + GUT_W ) {

			if ( y >= LIST_TOP && y <= LIST_TOP + 24 ) res.arrow = 'up';
			else if ( y >= LIST_BOT - 24 && y <= LIST_BOT ) res.arrow = 'down';

		} else if ( x >= LIST_X && x <= LIST_X + LIST_W && y >= LIST_TOP && y <= LIST_BOT ) {

			const ly = y - LIST_TOP + this.scroll;
			res.row = this.rows.findIndex( ( r ) => ly >= r.y && ly < r.y + r.h );

		} else if ( x >= RLX && x <= RLX + RW ) {

			if ( y >= BTN_Y[ 0 ] && y <= BTN_Y[ 0 ] + BTN_H ) res.btn = 'fly';
			else if ( y >= BTN_Y[ 1 ] && y <= BTN_Y[ 1 ] + BTN_H ) res.btn = 'open';

		}

		return res;

	}

	hover( u, v ) {

		const p = this.probe( u, v );
		const row = p.row >= 0 && this.rows[ p.row ].w ? p.row : - 1;
		if ( row !== this.hoverRow || p.btn !== this.hoverBtn || p.arrow !== this.hoverArrow ) {

			this.hoverRow = row;
			this.hoverBtn = p.btn;
			this.hoverArrow = p.arrow;
			this.dirty = true;

		}

	}

	hit( u, v ) {

		const p = this.probe( u, v );
		if ( p.arrow ) {

			this.wheel( p.arrow === 'up' ? - ROW_H * 3 : ROW_H * 3 );
			return null;

		}

		if ( p.row >= 0 && this.rows[ p.row ].w ) {

			this.sel = this.rows[ p.row ].w.name;
			this.dirty = true;
			return { type: 'select', name: this.sel };

		}

		const w = this.selected;
		if ( p.btn === 'fly' && w ) return { type: 'fly', name: w.name };
		if ( p.btn === 'open' && w ) return { type: 'open', url: w.url };
		return null;

	}

	paint( ctx ) {

		ctx.fillStyle = C.housing;
		ctx.fillRect( 0, 0, W, H );
		ctx.fillStyle = C.bg;
		ctx.fillRect( LX, COL_Y, COL_W, COL_H );
		ctx.fillRect( RX, COL_Y, COL_W, COL_H );
		this.paintList( ctx );
		this.paintCard( ctx );

	}

	paintList( ctx ) {

		const x0 = LX + PAD, x1 = LX + COL_W - PAD;
		text( ctx, 'WORLDS', x0, 40, { size: 12.5, color: C.dim, ls: 1.8 } );
		text( ctx, String( this.worlds.length ), x1, 40, { size: 12.5, color: C.dim, align: 'right', ls: 1.8 } );

		ctx.save();
		ctx.beginPath();
		ctx.rect( LIST_X, LIST_TOP, GUT_X - LIST_X, LIST_BOT - LIST_TOP );
		ctx.clip();
		this.rows.forEach( ( r, i ) => {

			const y = LIST_TOP + r.y - this.scroll;
			if ( y + r.h < LIST_TOP || y > LIST_BOT ) return;
			if ( r.group ) {

				text( ctx, r.group, LIST_X + 4, y + 18, { size: 12, color: C.dim, ls: 1.5 } );
				return;

			}

			const on = r.w.name === this.sel || i === this.hoverRow;
			if ( on ) {

				ctx.fillStyle = C.selBg;
				ctx.fillRect( LIST_X, y, LIST_W, r.h );

			}

			const lang = r.w.fork ? 'fork' : ( r.w.language || 'mixed' );
			text( ctx, lang, LIST_X + LIST_W - 4, y + 16, { size: 13.8, color: C.dim, align: 'right' } );
			ctx.font = font( 13.8 );
			const room = LIST_W - 12 - ctx.measureText( lang ).width - 12;
			text( ctx, fit( ctx, r.w.name, room ), LIST_X + 4, y + 16, { size: 13.8, color: on ? C.selText : C.text } );

		} );
		ctx.restore();

		// edge arrows and a thumb
		const can = this.contentH > LIST_BOT - LIST_TOP;
		for ( const dir of [ 'up', 'down' ] ) {

			const top = dir === 'up' ? LIST_TOP : LIST_BOT - 24;
			const active = can && ( dir === 'up' ? this.scroll > 0 : this.scroll < this.contentH - ( LIST_BOT - LIST_TOP ) );
			if ( active && this.hoverArrow === dir ) {

				ctx.fillStyle = C.selBg;
				ctx.fillRect( GUT_X, top, GUT_W, 24 );

			}

			ctx.fillStyle = active ? C.text : C.rule;
			ctx.beginPath();
			const cx = GUT_X + GUT_W / 2, cy = top + 12, d = dir === 'up' ? - 1 : 1;
			ctx.moveTo( cx - 6, cy - 3 * d ); ctx.lineTo( cx + 6, cy - 3 * d ); ctx.lineTo( cx, cy + 4 * d );
			ctx.closePath();
			ctx.save();
			ctx.fill();
			ctx.restore();

		}

		if ( can ) {

			const tTop = LIST_TOP + 30, tH = LIST_BOT - LIST_TOP - 60;
			const frac = ( LIST_BOT - LIST_TOP ) / this.contentH, max = this.contentH - ( LIST_BOT - LIST_TOP );
			ctx.fillStyle = C.rule;
			ctx.fillRect( GUT_X + GUT_W / 2 - 1, tTop, 2, tH );
			ctx.fillStyle = C.ring;
			ctx.fillRect( GUT_X + GUT_W / 2 - 2, tTop + ( tH - tH * frac ) * ( this.scroll / max ), 4, tH * frac );

		}

	}

	paintCard( ctx ) {

		text( ctx, 'SELECTED', RLX, 40, { size: 12.5, color: C.dim, ls: 1.8 } );
		const w = this.selected;
		if ( w ) {

			ctx.font = font( 21, 500 );
			text( ctx, fit( ctx, w.name, RW ), RLX, 72, { size: 21, color: C.bright, weight: 500 } );
			text( ctx, `${ ( w.language || 'mixed' ).toUpperCase() }  ${ w.fork ? 'FORK' : 'ORIGINAL' }`, RLX, 94, { size: 12.5, color: C.dim, ls: 1.2 } );
			ctx.font = font( 13.8 );
			const lines = this.wrap( ctx, w.description || 'No description yet.', RW, 3 );
			lines.forEach( ( l, i ) => text( ctx, l, RLX, 124 + i * 20, { size: 13.8, color: C.text } ) );
			ctx.fillStyle = C.rule;
			ctx.fillRect( RLX, 188, RW, 1.2 );
			text( ctx, 'pushed ' + formatPushed( w.pushed ), RLX, 212, { size: 13, color: C.dim } );
			text( ctx, `orbit ${ Number( w.orbitM ).toFixed( 1 ) } M`, RLX + RW, 212, { size: 13, color: C.dim, align: 'right' } );

		}

		this.button( ctx, 'Fly there', 0, true, this.hoverBtn === 'fly' );
		this.button( ctx, 'Open on GitHub', 1, false, this.hoverBtn === 'open' );

	}

	button( ctx, label, i, primary, hot ) {

		const y = BTN_Y[ i ];
		ctx.fillStyle = hot ? C.btnHover : C.btnBg;
		ctx.fillRect( RLX, y, RW, BTN_H );
		ctx.strokeStyle = primary ? C.primaryBorder : C.btnBorder;
		ctx.lineWidth = 1.2;
		ctx.strokeRect( RLX + 0.6, y + 0.6, RW - 1.2, BTN_H - 1.2 );
		text( ctx, label, RLX + 10, y + 21, { size: 13, color: primary ? C.amber : C.text } );

	}

	wrap( ctx, str, maxW, maxLines ) {

		const words = str.split( /\s+/ ).filter( Boolean );
		const lines = [];
		let cur = '', i = 0;
		while ( i < words.length ) {

			const t = cur ? cur + ' ' + words[ i ] : words[ i ];
			if ( ! cur || ctx.measureText( t ).width <= maxW ) {

				cur = t;
				i ++;
				continue;

			}

			lines.push( cur );
			cur = '';
			if ( lines.length === maxLines ) break;

		}

		if ( cur ) lines.push( cur );
		if ( i < words.length ) lines[ maxLines - 1 ] = fit( ctx, lines[ maxLines - 1 ] + ' ' + words.slice( i ).join( ' ' ), maxW );
		return lines.slice( 0, maxLines ).map( ( l ) => fit( ctx, l, maxW ) );

	}

}
