import { icon, esc } from './icons.js';
import { knownSystems } from '../data/galaxy.js';

const fmt = ( n ) => ( n || 0 ).toLocaleString( 'en-US' );

// The galaxy overlay: every account as a point, home account and its wormholes drawn bright.
export class GalaxyChart {

	constructor( { el, galaxy, callbacks = {} } ) {

		this.el = el;
		this.galaxy = galaxy;
		this.cb = callbacks;
		this.root = galaxy.accounts.get( galaxy.root ) || null;
		this.active = false;
		this.selected = null;
		this.results = [];
		this.resIndex = 0;
		this.yaw = 0.5;
		this.elev = Math.asin( 0.42 );
		this.zoom = 1;
		this.pan = [ 0, 0 ];
		this.dpr = 1;
		this.w = 0;
		this.h = 0;
		this.screen = null;
		this._fontsReady = false;

		this._index();

		el.innerHTML = `
<canvas data-c aria-label="Galaxy chart"></canvas>
<div class="mark"><h1>Galaxy chart</h1><p>Every account in ${ esc( galaxy.root ) }'s network. Pick one to travel there.</p></div>
<div class="topright">
 <div class="reads"><div class="r"><span class="lbl">Systems</span><span class="val" data-systems>${ fmt( galaxy.accounts.size ) }</span></div><div class="r"><span class="lbl">Wormholes from home</span><span class="val" data-worms>${ fmt( this.wormholes.size ) }</span></div></div>
 <div class="tools"><button type="button" class="hidebtn" data-close><span class="txt">Close chart</span><kbd>G</kbd></button></div>
</div>
<div class="panel find"><label class="search">${ icon( 'search' ) }<input type="text" data-q placeholder="Find an account" aria-label="Find an account" autocomplete="off" spellcheck="false"></label><div class="res" data-res></div></div>
<aside class="panel card" hidden data-card></aside>
<div class="loading" role="status" aria-live="polite" hidden data-loading></div>
<div class="legend"><span><i style="width:7px;height:7px;background:#f2f1ee;border-radius:50%"></i>Home</span><span><i style="width:22px;height:1px;background:rgba(242,241,238,.5)"></i>Wormhole</span><span><i style="width:4px;height:4px;background:rgba(242,241,238,.5);border-radius:50%"></i>Uncharted system</span></div>`;
		this.canvas = el.querySelector( '[data-c]' );
		this.ctx = this.canvas.getContext( '2d' );
		this.$q = el.querySelector( '[data-q]' );
		this.$res = el.querySelector( '[data-res]' );
		this.$card = el.querySelector( '[data-card]' );
		this.$loading = el.querySelector( '[data-loading]' );
		this.$systems = el.querySelector( '[data-systems]' );
		this.$worms = el.querySelector( '[data-worms]' );

		el.querySelector( '[data-close]' ).addEventListener( 'click', () => this.cb.onClose && this.cb.onClose() );
		this.$q.addEventListener( 'input', () => this._search() );
		this.$q.addEventListener( 'keydown', ( e ) => {

			if ( e.key === 'ArrowDown' || e.key === 'ArrowUp' ) {

				e.preventDefault();
				if ( this.results.length ) { this.resIndex = ( this.resIndex + ( e.key === 'ArrowDown' ? 1 : this.results.length - 1 ) ) % this.results.length; this._renderResults(); }

			} else if ( e.key === 'Enter' ) {

				if ( this.results[ this.resIndex ] ) this.select( this.results[ this.resIndex ].login );

			} else if ( e.key === 'Escape' ) {

				e.stopPropagation();
				this.$q.blur();

			}

		} );
		this.$res.addEventListener( 'click', ( e ) => { const b = e.target.closest( '[data-l]' ); if ( b ) this.select( b.dataset.l ); } );
		this.$card.addEventListener( 'click', ( e ) => { if ( e.target.closest( '[data-travel]' ) && this.selected && this.cb.onTravel ) this.cb.onTravel( this.selected ); } );

		// drag rotates, wheel zooms, a click without movement picks a point
		let drag = null;
		this.canvas.addEventListener( 'pointerdown', ( e ) => {

			drag = { x: e.clientX, y: e.clientY, moved: 0 };
			this.canvas.setPointerCapture( e.pointerId );
			this.canvas.classList.add( 'drag' );

		} );
		this.canvas.addEventListener( 'pointermove', ( e ) => {

			if ( ! drag ) return;
			const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
			drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs( dx ) + Math.abs( dy );
			this.yaw += dx * 0.006;
			this.elev = Math.min( 1.45, Math.max( 0.1, this.elev - dy * 0.005 ) );
			this.redraw();

		} );
		const up = ( e ) => {

			if ( ! drag ) return;
			const moved = drag.moved;
			drag = null;
			this.canvas.classList.remove( 'drag' );
			if ( moved < 4 ) this._pick( e );

		};
		this.canvas.addEventListener( 'pointerup', up );
		this.canvas.addEventListener( 'pointercancel', () => { drag = null; this.canvas.classList.remove( 'drag' ); } );
		this.canvas.addEventListener( 'wheel', ( e ) => {

			e.preventDefault();
			this.zoom = Math.min( 8, Math.max( 0.5, this.zoom * Math.exp( - e.deltaY * 0.0012 ) ) );
			this.redraw();

		}, { passive: false } );

		this._ro = new ResizeObserver( () => { if ( this.active ) { this._size(); this.redraw(); } } );
		this._ro.observe( el );
		if ( document.fonts && document.fonts.load ) {

			Promise.all( [ document.fonts.load( '600 13px Barlow' ), document.fonts.ready ] ).then( () => { this._fontsReady = true; this.redraw(); } ).catch( () => { this._fontsReady = true; } );

		} else this._fontsReady = true;

	}

	// the points and the home wormholes from the galaxy's Maps ( the home slice at boot, the whole graph after ensureFull )
	_index() {

		const galaxy = this.galaxy;
		this.root = galaxy.accounts.get( galaxy.root ) || null;
		const known = this.root ? ( this.root.follows || [] ).filter( ( l ) => galaxy.accounts.has( l ) ) : [];
		this.wormholes = new Set( known );
		this.pts = [ ...galaxy.accounts.values() ].filter( ( a ) => Number.isFinite( a.x ) && Number.isFinite( a.y ) );
		this.m = this.pts.map( ( a ) => Math.log10( ( a.fw || 0 ) + 1 ) );
		this.screen = null;

	}

	// the whole galaxy has arrived: rebuild the points, the readouts and any open search
	refresh() {

		this._index();
		if ( this.$systems ) this.$systems.textContent = fmt( this.galaxy.accounts.size );
		if ( this.$worms ) this.$worms.textContent = fmt( this.wormholes.size );
		this.$loading.hidden = true;
		this.$q.disabled = false;
		if ( this.$q.value.trim() ) this._search();
		if ( this.selected ) this.select( this.selected );
		this.redraw();

	}

	// the chart needs every account: the first opening fetches the graph and shows a short loading state
	_needFull() {

		const g = this.galaxy;
		if ( g.full || this._loadingFull ) return;
		this._loadingFull = true;
		this.$loading.hidden = false;
		this.$loading.innerHTML = `<span>Charting ${ fmt( knownSystems( g ) ) } systems</span>`;
		g.ensureFull().then( () => { this._loadingFull = false; this.refresh(); } ).catch( () => {

			this._loadingFull = false;
			this.$loading.hidden = false;
			this.$loading.innerHTML = '<span>The full chart could not load.</span><button type="button" data-retry>Try again</button>';
			this.$loading.querySelector( '[data-retry]' ).addEventListener( 'click', () => this._needFull() );

		} );

	}

	destroy() {

		this._ro.disconnect();

	}

	setActive( v ) {

		this.active = v;
		if ( v ) { this._size(); this.redraw(); this._needFull(); }

	}

	_size() {

		const dpr = window.devicePixelRatio || 1;
		const w = this.el.clientWidth, h = this.el.clientHeight;
		if ( ! w || ! h ) return;
		this.dpr = dpr; this.w = w; this.h = h;
		this.canvas.width = Math.round( w * dpr );
		this.canvas.height = Math.round( h * dpr );

	}

	_search() {

		const q = this.$q.value;
		if ( q.trim() ) this._needFull(); // an account search covers every account
		if ( ! q.trim() ) this.results = [];
		else {

			// logins that contain the text first (by followers), then accounts matched by display name
			const needle = q.trim().toLowerCase();
			const all = this.galaxy.search( q ).filter( ( r ) => r.type === 'account' ).map( ( r ) => ( { login: r.login, fw: ( this.galaxy.accounts.get( r.login ) || {} ).fw || 0, byLogin: r.login.toLowerCase().includes( needle ) } ) );
			const byFw = ( a, b ) => b.fw - a.fw;
			this.results = [ ...all.filter( ( r ) => r.byLogin ).sort( byFw ), ...all.filter( ( r ) => ! r.byLogin ).sort( byFw ) ].slice( 0, 8 );

		}

		this.resIndex = 0;
		this._renderResults();

	}

	_renderResults() {

		if ( ! this.$q.value.trim() ) { this.$res.innerHTML = ''; return; }
		this.$res.innerHTML = this.results.length ? this.results.map( ( r, i ) =>
			`<button type="button" data-l="${ esc( r.login ) }"${ i === this.resIndex ? ' class="sel"' : '' }>${ esc( r.login ) }<span>${ fmt( r.fw ) }</span></button>` ).join( '' )
			: '<div class="none">No account matches.</div>';

	}

	select( login ) {

		const a = login ? this.galaxy.accounts.get( login ) : null;
		this.selected = a ? login : null;
		if ( ! a ) { this.$card.hidden = true; this.redraw(); return; }
		const tag = login === this.galaxy.root ? 'Home system' : this.wormholes.has( login ) ? 'Wormhole from home, 1 jump' : 'Uncharted system';
		const planets = ( a.top || [] ).length + ( a.own || [] ).length;
		this.$card.innerHTML = `
<h2>${ esc( a.login ) }</h2><div class="lang">${ tag }</div>
<div class="grid">
 <div><div class="lbl">Followers</div><div class="val">${ fmt( a.fw ) }</div></div>
 <div><div class="lbl">Planets</div><div class="val">${ fmt( planets ) }</div></div>
 <div><div class="lbl">Follows</div><div class="val">${ fmt( a.fg ?? ( a.follows || [] ).length ) }</div></div>
 <div><div class="lbl">Public repos</div><div class="val">${ fmt( a.rp ) }</div></div>
</div>
<div class="acts"><button type="button" class="btn pri" data-travel>${ icon( 'nav' ) }Travel through the wormhole</button></div>`;
		this.$card.hidden = false;
		this.redraw();

	}

	_project( a ) {

		const ca = Math.cos( this.yaw ), sa = Math.sin( this.yaw );
		const X = a.x * ca - a.y * sa, Y = a.x * sa + a.y * ca;
		const S = 560 * Math.min( this.w / 1440, this.h / 900 ) * this.zoom;
		const tilt = Math.sin( this.elev ), zk = 1.7 * Math.cos( this.elev );
		return [ this.w / 2 + X * S + this.pan[ 0 ], this.h * 0.5222 + Y * S * tilt - a.z * S * zk + this.pan[ 1 ] ];

	}

	redraw() {

		if ( ! this.active || ! this.w ) return;
		const c = this.ctx;
		c.setTransform( this.dpr, 0, 0, this.dpr, 0, 0 );
		c.clearRect( 0, 0, this.w, this.h );
		const n = this.pts.length;
		const sp = this.screen && this.screen.length === n * 2 ? this.screen : ( this.screen = new Float32Array( n * 2 ) );
		for ( let i = 0; i < n; i ++ ) {

			const [ x, y ] = this._project( this.pts[ i ] );
			sp[ i * 2 ] = x; sp[ i * 2 + 1 ] = y;
			const m = this.m[ i ];
			c.fillStyle = `rgba(242,241,238,${ Math.min( 0.9, 0.12 + m * 0.13 ).toFixed( 3 ) })`;
			c.beginPath();
			c.arc( x, y, 0.6 + m * 0.32, 0, 7 );
			c.fill();

		}

		const idx = ( l ) => this.pts.findIndex( ( a ) => a.login === l );
		if ( this.root ) {

			const hi = idx( this.root.login );
			if ( hi >= 0 ) {

				const hx = sp[ hi * 2 ], hy = sp[ hi * 2 + 1 ];
				c.strokeStyle = 'rgba(242,241,238,.32)'; c.lineWidth = 0.8;
				for ( const l of this.wormholes ) {

					const j = idx( l );
					if ( j < 0 ) continue;
					c.beginPath(); c.moveTo( hx, hy ); c.lineTo( sp[ j * 2 ], sp[ j * 2 + 1 ] ); c.stroke();

				}

				c.fillStyle = '#f2f1ee'; c.beginPath(); c.arc( hx, hy, 3.5, 0, 7 ); c.fill();
				if ( this._fontsReady ) { c.font = "600 13px 'Barlow', sans-serif"; c.fillText( this.root.login, hx + 10, hy + 4 ); }

			}

		}

		if ( this.selected && this.selected !== ( this.root && this.root.login ) ) {

			const k = idx( this.selected );
			if ( k >= 0 ) {

				const x = sp[ k * 2 ], y = sp[ k * 2 + 1 ];
				c.strokeStyle = '#f2f1ee'; c.lineWidth = 1; c.beginPath(); c.arc( x, y, 10, 0, 7 ); c.stroke();
				c.fillStyle = '#f2f1ee';
				if ( this._fontsReady ) { c.font = "600 13px 'Barlow', sans-serif"; c.fillText( this.selected, x + 16, y + 4 ); }

			}

		}

	}

	_pick( e ) {

		const r = this.canvas.getBoundingClientRect();
		const x = e.clientX - r.left, y = e.clientY - r.top;
		const sp = this.screen;
		if ( ! sp ) return;
		let best = -1, bd = 12 * 12;
		for ( let i = 0; i < this.pts.length; i ++ ) {

			const d = ( sp[ i * 2 ] - x ) ** 2 + ( sp[ i * 2 + 1 ] - y ) ** 2;
			if ( d < bd ) { bd = d; best = i; }

		}

		if ( best >= 0 ) this.select( this.pts[ best ].login );

	}

}
