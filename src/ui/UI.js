import './ui.css';
import { icon, esc } from './icons.js';
import { GalaxyChart } from './GalaxyChart.js';
import { formatDate, formatClock } from './format.js';
import { TRACKS } from '../audio/SpaceAudio.js';
import { HOLDS } from '../nav/hold.js';
import { FrameMeter } from './FrameMeter.js';

const THEME_KEY = 'ru-theme';

export { formatDate, formatClock };

function trackButtons( kind ) {

	return Object.entries( TRACKS ).filter( ( [ , t ] ) => t.kind === kind ).map( ( [ key, t ] ) =>
		`<button type="button" data-track="${ esc( key ) }" aria-pressed="${ key === 'day_one' ? 'true' : 'false' }">${ esc( t.label ) }</button>` ).join( '' );

}

export class UI {

	constructor( { root, home, galaxy, callbacks = {}, input = null } ) {

		this.root = root;
		this.input = input; // the App's Input: the touch buttons hold its keys
		this._held = new Map(); // touch buttons: data-hold -> pointerId
		this._keyRefs = new Map(); // key code -> number of buttons holding it
		this._touch = !! ( input && input.touch );
		this.home = home;
		this.galaxy = galaxy;
		this.cb = callbacks;
		this.repos = home.repos || [];
		this.byName = new Map( this.repos.map( ( r ) => [ r.name, r ] ) );
		this.mode = 'explore';
		this._hidden = false;
		this.selected = null;
		this.segment = 'orig';
		this.query = '';
		this.spin = 0.94;
		this._last = {};
		this.musicOn = true; // the lo-fi theme starts on the first key or pointer press
		this.track = 'day_one';
		this.view = 'explore';
		this.login = 'Ramnet-Lab';
		this._lostTimer = 0;
		this._nav = false; // orbital navigation on ( src/nav ): its keys join the legend
		this._map = false; // the map view is open

		const el = this.el = document.createElement( 'div' );
		el.className = 'ru-ui';
		el.dataset.mode = 'explore';
		const nOrig = this.repos.filter( ( r ) => ! r.fork ).length;
		const nFork = this.repos.length - nOrig;
		el.innerHTML = `
<div class="layer">
 <div class="main">
  <div class="mark"><div class="mrow"><h1>Ramnets Universe</h1><span class="modename" data-modename></span><span class="fpsm" data-fpsm aria-hidden="true"><b data-fps>60</b><i>fps</i><canvas data-fpsspark></canvas><span class="fpsms"><span data-fpsms>16.7</span><i>ms</i></span></span></div><p data-mark>The public work of Ramnet-Lab, in orbit around a spinning black hole.</p></div>
  <div class="views" data-views>
   <div class="vrow" role="group" aria-label="View">
    <button type="button" class="ctlbtn" data-view="cockpit" aria-pressed="false">Cockpit<kbd>1</kbd></button>
    <button type="button" class="ctlbtn" data-view="chase" aria-pressed="false">Chase<kbd>2</kbd></button>
    <button type="button" class="ctlbtn" data-view="explore" aria-pressed="true">Explore<kbd>3</kbd></button>
    <button type="button" class="ctlbtn" data-a="home" hidden>Home<kbd>0</kbd></button>
   </div>
   <p class="verr" data-verr role="alert" hidden></p>
  </div>
  <div class="topright">
   <div class="reads">
    <div class="r"><span class="lbl">Distance</span><span class="val"><span data-r="dist">0.0</span><small>M</small></span></div>
    <div class="r"><span class="lbl">Clock rate</span><span class="val" data-r="clock">1.000</span></div>
    <div class="r"><span class="lbl">Bodies</span><span class="val" data-bodies>${ this.repos.length }</span></div>
   </div>
   <div class="tools">
    <button type="button" class="hidebtn icon" data-a="theme"></button>
    <button type="button" class="hidebtn" data-a="hide" aria-label="Hide interface">${ icon( 'eyeoff' ) }<span class="txt">Hide interface</span><kbd>H</kbd></button>
   </div>
  </div>
  <div class="sheet">
   <div class="grab"></div>
   <aside class="panel card" hidden data-card></aside>
   <aside class="panel list">
    <header><span class="lbl" data-listlbl>Bodies in orbit</span><span class="hr"><span data-count>${ this.repos.length }</span><button type="button" class="fold" data-a="fold" aria-expanded="true" aria-label="Collapse the project list">${ icon( 'chev' ) }</button></span></header>
    <label class="search">${ icon( 'search' ) }<input type="text" data-search placeholder="Find a project" aria-label="Find a project" autocomplete="off" spellcheck="false"></label>
    <div class="seg"><button type="button" class="on" data-seg="orig">Original <span data-n="orig">${ nOrig }</span></button><button type="button" data-seg="fork">Forks <span data-n="fork">${ nFork }</span></button></div>
    <div class="rows" data-rows></div>
   </aside>
  </div>
  <div class="spin"><div class="top"><span class="lbl">Black hole spin</span><span class="val" data-spinval>a 0.94</span></div>
   <div class="track"><input type="range" min="0" max="0.998" step="0.001" value="0.94" data-spin aria-label="Black hole spin"></div>
   <div class="tk"><span>0</span><span>0.5</span><span>0.998</span></div></div>
 </div>
 <div class="lostscreen"><div class="lostc">
  <h3 data-losttitle>Past the event horizon</h3><p>Your ship clock stopped at</p><div class="clock" data-lostclock>00:00:00.00</div>
  <div class="sub">Outside, that moment never arrives.</div>
  <button type="button" class="btn pri" data-a="return">Return to the start orbit<kbd>Space</kbd></button>
  <div class="sub" style="margin-top:12px" data-lostcount>Returning in 5 s</div></div></div>
 <div class="chart" data-chart></div>
</div>
 <div class="reticle" aria-hidden="true"></div>
 <!-- outside the fade layer too: E works with the interface hidden. The pill is a tap target on touch; a polite live region says it once -->
 <div class="interact" data-interact data-show="off" aria-hidden="true"><button type="button" tabindex="-1" data-a="interact"><kbd>E</kbd><span class="t" data-ixt></span></button></div>
 <!-- free look ( F in the chase view ): a state pill, like the walking prompt; a tap target on touch -->
 <div class="interact freelook" data-freelook data-show="off" aria-hidden="true"><button type="button" tabindex="-1" data-a="freelook"><span class="t">Free look</span><kbd>F</kbd><span class="h">to return</span></button></div>
 <p class="sr" data-ixlive role="status" aria-live="polite" aria-atomic="true"></p>
 <!-- outside the fade layer: R works with the interface hidden -->
 <div class="panel confirm" data-confirm role="dialog" aria-modal="true" aria-labelledby="ru-cf-t" hidden>
  <h3 id="ru-cf-t">Reset to the start?</h3><p>The ship goes back to its starting orbit and the view to its opening pose.</p>
  <div class="acts"><button type="button" class="btn pri" data-a="resetok">Reset<kbd>Enter</kbd></button><button type="button" class="btn" data-a="resetno">Cancel<kbd>Esc</kbd></button></div></div>
 <aside class="panel snd" data-snd id="ru-snd" aria-label="Sound">
  <div class="srow"><span class="lbl">Sound</span><button type="button" class="tog" data-a="soundmute" aria-pressed="true">On</button></div>
  <div class="srow"><span class="lbl">Music</span><button type="button" class="tog" data-a="music" aria-pressed="true">On</button></div>
  <div class="tracks" role="group" aria-label="Lo-fi tracks">${ trackButtons( 'lofi' ) }</div>
  <div class="subhead">More</div>
  <div class="tracks" role="group" aria-label="More tracks">${ trackButtons( 'file' ) }</div>
  <div class="srow vol"><span class="lbl">Volume</span><div class="track"><input type="range" min="0" max="1" step="0.01" value="0.6" data-vol aria-label="Volume"></div></div>
  <p class="note" data-msnote hidden>Music could not load. Ambience still plays.</p>
 </aside>
 <div class="hotkeys" data-hotkeys aria-label="Keys"></div>
<div class="thrust" data-thrust role="group" aria-label="Flight controls">
 <button type="button" class="ctlbtn tbtn lookbtn" data-a="freelook" aria-pressed="false" aria-label="Free look">Look</button>
 <button type="button" class="ctlbtn tbtn" data-hold="boost" aria-pressed="false" aria-label="Boost">Boost</button>
 <button type="button" class="ctlbtn tbtn" data-hold="thrust" aria-pressed="false" aria-label="Thrust">Thrust</button>
 <button type="button" class="ctlbtn tbtn" data-hold="reverse" aria-pressed="false" aria-label="Reverse">Reverse</button>
</div>
<div class="dock">
 <button type="button" class="ctlbtn" data-a="controls" aria-pressed="true" aria-label="Controls">Controls<kbd>H</kbd></button>
 <button type="button" class="ctlbtn" data-a="sound" aria-pressed="true" aria-expanded="false" aria-controls="ru-snd">Sound</button>
 <div class="sndhost" data-sndhost aria-hidden="true"></div>
</div>`;
		root.appendChild( el );

		const q = ( s ) => el.querySelector( s );
		this.$ = { snd: q( '[data-snd]' ), soundmute: q( '[data-a=soundmute]' ), hotkeys: q( '[data-hotkeys]' ), ix: q( '[data-interact]' ), ixt: q( '[data-ixt]' ), ixlive: q( '[data-ixlive]' ), flk: q( '[data-freelook]' ), lookbtn: q( '.lookbtn' ), dist: q( '[data-r=dist]' ), clock: q( '[data-r=clock]' ), card: q( '[data-card]' ), rows: q( '[data-rows]' ), search: q( '[data-search]' ),
			count: q( '[data-count]' ), spin: q( '[data-spin]' ), spinval: q( '[data-spinval]' ), theme: q( '[data-a=theme]' ), lostclock: q( '[data-lostclock]' ), losttitle: q( '[data-losttitle]' ),
			lostcount: q( '[data-lostcount]' ), controls: q( '[data-a=controls]' ), sound: q( '[data-a=sound]' ), sndhost: q( '[data-sndhost]' ), music: q( '[data-a=music]' ), vol: q( '[data-vol]' ), msnote: q( '[data-msnote]' ), nOrig: q( '[data-n=orig]' ), nFork: q( '[data-n=fork]' ), home: q( '[data-a=home]' ), verr: q( '[data-verr]' ), mark: q( '[data-mark]' ), bodies: q( '[data-bodies]' ), lbl: q( '[data-listlbl]' ), fold: q( '[data-a=fold]' ), modename: q( '[data-modename]' ) };

		this.chart = new GalaxyChart( {
			el: q( '[data-chart]' ), galaxy, home,
			callbacks: { onTravel: ( l ) => { this._toggleGalaxy( false ); if ( this.cb.onTravel ) this.cb.onTravel( l ); }, onClose: () => this._toggleGalaxy( false ) },
		} );

		this.frameMeter = new FrameMeter( q( '[data-fpsm]' ) );

		// theme: the stored choice, else dark
		let theme = null;
		try { theme = localStorage.getItem( THEME_KEY ); } catch { /* storage blocked */ }
		if ( theme !== 'light' && theme !== 'dark' ) theme = 'dark'; // the near-black glass is the look; light is an explicit choice
		this._applyTheme( theme );

		el.addEventListener( 'click', ( e ) => this._click( e ) );
		this.$.search.addEventListener( 'input', () => { this.query = this.$.search.value; this._renderList(); } );
		this.$.search.addEventListener( 'keydown', ( e ) => { if ( e.key === 'Escape' ) { this.$.search.blur(); e.stopPropagation(); } } );
		this.$.spin.addEventListener( 'input', () => this._setSpin( parseFloat( this.$.spin.value ), true ) );
		this._setSpin( this.spin, false );
		this.$.vol.addEventListener( 'input', () => this._setVol( parseFloat( this.$.vol.value ), true ) );
		this._setVol( parseFloat( this.$.vol.value ), false );
		this._key = ( e ) => this._onKey( e );
		window.addEventListener( 'keydown', this._key );
		this._bindHold();
		this.setTouch( this._touch );
		this.setLabels( true );
		let keysOn = true;
		try { keysOn = localStorage.getItem( 'ru.keys' ) !== '0'; } catch { /* default shown */ }
		this.setKeys( keysOn );
		let listOpen = true;
		try { listOpen = localStorage.getItem( 'ru.list' ) !== '0'; } catch { /* default open */ }
		this.setListOpen( listOpen );
		this._renderMode();
		// the project list stops above the hotkey legend, whatever its length in this view ( or none, with K )
		this._keysRO = new ResizeObserver( () => this.el.style.setProperty( '--keys-h', this.$.hotkeys.offsetHeight + 'px' ) );
		this._keysRO.observe( this.$.hotkeys );
		this._out = ( e ) => { if ( this.$.snd.classList.contains( 'open' ) && ! this.$.snd.contains( e.target ) && ! this.$.sound.contains( e.target ) ) this.setSoundPanel( false, false ); };
		window.addEventListener( 'pointerdown', this._out, true );
		this._renderList();
		if ( document.fonts ) document.fonts.ready.then( () => this.chart.redraw() );

	}

	// a touch device: the legend shows gestures, the ship views get the thrust buttons
	setTouch( on ) {

		this._touch = !! on;
		this.el.dataset.touch = on ? 'on' : 'off';
		if ( ! on ) this._releaseAll();
		this._renderKeys();

	}

	// the thrust buttons hold keys in the Input while a finger is down: Thrust = W, Boost = W + Shift, Reverse = S. Never left stuck.
	_bindHold() {

		const CODES = { thrust: [ 'KeyW' ], boost: [ 'KeyW', 'ShiftLeft' ], reverse: [ 'KeyS' ] };
		const box = this.el.querySelector( '[data-thrust]' );
		this.$.thrust = box;
		const hold = ( b, id ) => {

			const name = b.dataset.hold;
			if ( this._held.has( name ) || ! this.input ) return;
			this._held.set( name, id );
			b.setAttribute( 'aria-pressed', 'true' );
			for ( const c of CODES[ name ] ) {

				const n = this._keyRefs.get( c ) || 0;
				this._keyRefs.set( c, n + 1 );
				if ( ! n ) this.input.keys.add( c );

			}

		};
		const release = ( b ) => {

			const name = b.dataset.hold;
			if ( ! this._held.has( name ) ) return;
			this._held.delete( name );
			b.setAttribute( 'aria-pressed', 'false' );
			for ( const c of CODES[ name ] ) {

				const n = ( this._keyRefs.get( c ) || 1 ) - 1;
				if ( n > 0 ) this._keyRefs.set( c, n );
				else { this._keyRefs.delete( c ); if ( this.input ) this.input.keys.delete( c ); }

			}

		};
		this._releaseAll = () => { for ( const b of box.querySelectorAll( '[data-hold]' ) ) release( b ); };
		for ( const b of box.querySelectorAll( '[data-hold]' ) ) {

			b.addEventListener( 'pointerdown', ( e ) => {

				e.preventDefault();
				try { b.setPointerCapture( e.pointerId ); } catch { /* a synthesized event has no active pointer */ }
				hold( b, e.pointerId );

			} );
			const up = ( e ) => { if ( this._held.get( b.dataset.hold ) === e.pointerId ) release( b ); };
			b.addEventListener( 'pointerup', up );
			b.addEventListener( 'pointercancel', up );
			b.addEventListener( 'lostpointercapture', up );
			b.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );

		}

		window.addEventListener( 'blur', () => this._releaseAll() );

	}

	// the hotkey legend ( bottom left ): the keys that work in the current view. [ [ keys ], label, id ]
	_renderKeys() {

		const v = this.view;
		const hk = this._hidden ? 'Show interface' : 'Hide interface';
		if ( this._touch ) {

			// gestures, not keys. The tap rule mirrors App._bindPointer: a tap opens a planet in the explore view with the planet list available
			const lines = this._nav && this._map ? [ 'Drag: orbit the map', 'Pinch: zoom', v === 'explore' ? null : 'Tap the path: add a node' ] : v === 'explore' ? [ 'Drag: look around', 'Pinch: fly forward or back', 'Two fingers: slide', this.mode === 'explore' ? 'Tap a planet: open it' : null ]
				: v === 'chase' && this._free ? [ 'Drag: orbit the ship', 'Pinch: zoom', 'Tap Look to return' ]
				: [ v === 'chase' ? 'Drag: steer' : 'Drag: look around', 'Hold Thrust, Boost or Reverse to fly' ];
			this.$.hotkeys.replaceChildren();
			for ( const t of lines.filter( Boolean ) ) {

				const l = document.createElement( 'span' );
				l.className = 'l g';
				l.textContent = t;
				this.$.hotkeys.appendChild( l );

			}

			return;

		}

		const nav = this._nav;
		const rows = ( nav && this._map ? [
			[ [ 'Drag' ], 'Orbit' ], [ [ 'Wheel' ], 'Zoom' ], [ [ 'Tab' ], 'Next focus' ],
			...( v === 'explore' ? [] : [ [ [ 'Click' ], 'Path: add a node' ], [ [ 'Del' ], 'Delete the node' ] ] ), // nodes sit on the ship's path: the free camera has none
			[ [ 'M' ], 'Back to flight' ], [ [ 'H' ], hk ], [ [ 'K' ], 'Hide keys' ],
		] : this._walking && v === 'cockpit' ? [
			[ [ 'WASD' ], 'Walk' ], [ [ 'Shift' ], 'Run' ], [ [ 'Mouse' ], 'Look' ], [ [ 'E' ], 'Interact' ], [ [ 'F' ], 'Sit down' ],
			[ [ 'Esc' ], 'Free the mouse' ], [ [ 'G' ], 'Galaxy chart' ], [ [ 'R' ], 'Reset' ], [ [ 'H' ], hk ], [ [ 'K' ], 'Hide keys' ],
		] : v === 'explore' ? [
			[ [ 'WASD' ], 'Move' ], [ [ 'Q', 'E' ], 'Down and up' ], [ [ 'Drag' ], 'Look' ], [ [ 'F' ], 'Fly to selected' ],
			[ [ 'L' ], 'Labels', 'labels' ], nav ? [ [ 'M' ], 'Map' ] : null, [ [ 'C' ], 'Board the ship' ], [ [ 'G' ], 'Galaxy chart' ], [ [ 'R' ], 'Reset' ], [ [ 'H' ], hk ], [ [ 'K' ], 'Hide keys' ],
		] : [
			[ [ 'W' ], 'Thrust' ], [ [ 'S' ], 'Reverse thrust' ], [ [ 'Shift' ], 'Afterburner' ],
			v === 'chase' ? [ [ 'Arrows', 'Mouse' ], 'Steer' ] : [ [ 'Arrows' ], 'Steer' ], v === 'cockpit' ? [ [ 'Drag' ], 'Look around' ] : null, v === 'cockpit' ? [ [ 'F' ], 'Stand up and walk' ] : null,
			v === 'chase' ? ( this._free ? [ [ 'F', 'Esc' ], 'Back to the ship' ] : [ [ 'F' ], 'Free look' ] ) : null, v === 'chase' && this._free ? [ [ 'Drag', 'Wheel' ], 'Orbit and zoom' ] : null,
			[ [ 'A', 'D' ], 'Roll' ], nav ? [ HOLDS.map( ( h ) => h.glyph ), 'Attitude holds' ] : null, nav ? [ [ 'M' ], 'Map' ] : null, nav ? [ [ ',', '.' ], 'Warp level (with W)' ] : null, [ [ 'L' ], 'Labels', 'labels' ], v === 'cockpit' ? null : [ [ '1', '2', '3' ], 'Views' ], [ [ 'G' ], 'Galaxy chart' ], [ [ 'R' ], 'Reset' ], [ [ 'H' ], hk ], [ [ 'K' ], 'Hide keys' ],
		] ).filter( Boolean );
		const el = this.$.hotkeys;
		el.replaceChildren();
		for ( const [ keys, label, id ] of rows ) {

			const k = document.createElement( 'span' );
			k.className = 'k';
			for ( const t of keys ) { const kb = document.createElement( 'kbd' ); kb.textContent = t; k.appendChild( kb ); }
			const l = document.createElement( 'span' );
			l.className = 'l';
			l.textContent = label;
			if ( id ) l.dataset.k = id;
			el.append( k, l );

		}

	}

	// the legend switch ( K ), kept in localStorage 'ru.keys'
	setKeys( on ) {

		this.el.dataset.keys = on ? 'on' : 'off';
		try { localStorage.setItem( 'ru.keys', on ? '1' : '0' ); } catch { /* private mode */ }

	}

	// the project list folds to its header ( desktop ); kept in localStorage 'ru.list'
	setListOpen( open ) {

		this.el.dataset.list = open ? 'open' : 'closed';
		this.$.fold.setAttribute( 'aria-expanded', open ? 'true' : 'false' );
		this.$.fold.setAttribute( 'aria-label', open ? 'Collapse the project list' : 'Expand the project list' );
		try { localStorage.setItem( 'ru.list', open ? '1' : '0' ); } catch { /* private mode */ }

	}

	// the sound panel: opened by the Sound button, closed by it, Escape or a press outside; focus goes in and comes back
	setSoundPanel( open, refocus = true ) {

		open = !! open;
		if ( open === this.$.snd.classList.contains( 'open' ) ) return;
		this.$.snd.classList.toggle( 'open', open );
		this.$.sound.setAttribute( 'aria-expanded', open ? 'true' : 'false' );
		if ( open ) this.$.soundmute.focus();
		else if ( refocus && this.$.snd.contains( document.activeElement ) ) this.$.sound.focus();

	}

	// the planet labels switch ( L ): the legend row dims when they are off
	setLabels( on ) {

		this.el.dataset.labels = on ? 'on' : 'off';

	}

	get hidden() {

		return this._hidden;

	}

	get theme() {

		return this.el.dataset.theme;

	}

	destroy() {

		window.removeEventListener( 'keydown', this._key );
		window.removeEventListener( 'pointerdown', this._out, true );
		clearInterval( this._lostTimer );
		this.chart.destroy();
		this.el.remove();

	}

	// ---------------------------------------------------------------- per-frame

	setReadouts( { distance, clockRate } ) {

		const d = distance.toFixed( 1 ), c = clockRate.toFixed( 3 );
		if ( d !== this._last.d ) { this._last.d = d; this.$.dist.textContent = d; }
		if ( c !== this._last.c ) { this._last.c = c; this.$.clock.textContent = c; }

	}

	// ---------------------------------------------------------------- selection and card

	select( name, phys ) {

		const repo = name ? this.byName.get( name ) : null;
		this.selected = repo ? repo.name : null;
		this.el.classList.toggle( 'has-sel', !! repo );
		if ( ! repo ) {

			this.$.card.hidden = true;
			this._markRows();
			if ( this._selReHide ) { this._selReHide = false; this.setHidden( true ); }
			return;

		}

		if ( !! repo.fork !== ( this.segment === 'fork' ) ) { this.segment = repo.fork ? 'fork' : 'orig'; this._renderList(); }
		const p = phys || {};
		const num = ( v, d ) => Number.isFinite( v ) ? v.toFixed( d ) : '-';
		const pushed = formatDate( repo.pushed || repo.pushed_at );
		const lang = repo.fork ? 'Fork' : repo.special ? 'Water world' : repo.language;
		const sub = [ lang, pushed ? `pushed ${ pushed }` : '' ].filter( Boolean ).join( ', ' );
		const url = repo.url || repo.html_url;
		const branches = repo.branches || [];
		this.$.card.innerHTML = `
<h2>${ esc( repo.name ) }</h2>
<div class="lang">${ esc( sub ) }</div>
<p class="d">${ esc( repo.description || 'No description on GitHub.' ) }</p>
<div class="grid">
 <div class="g1"><div class="lbl">Orbit radius</div><div class="val">${ num( p.orbitRadius, 1 ) }<small>M</small></div></div>
 <div class="g2"><div class="lbl">Clock rate there</div><div class="val">${ num( p.clockRate, 3 ) }</div></div>
 <div class="g3"><div class="lbl">Orbital speed</div><div class="val">${ num( p.orbitalSpeed, 3 ) }<small>c</small></div></div>
 ${ repo.special ? `<div class="g4"><div class="lbl">Time dilation</div><div class="val">${ num( p.dilation, 2 ) }<small>x slower</small></div></div>` : `<div class="g4"><div class="lbl">Stars</div><div class="val">${ repo.stars || 0 }</div></div>` }
</div>
${ branches.length ? `<div class="moons"><span class="lbl">Branches, shown as moons</span><ul>${ branches.map( ( b ) => `<li>${ esc( b ) }</li>` ).join( '' ) }</ul></div>` : '' }
<div class="acts">
 <button type="button" class="btn pri" data-a="fly">${ icon( 'nav' ) }<span class="long">Fly to ${ esc( repo.name ) }</span><span class="short">Fly to</span><kbd>F</kbd></button>
 ${ url ? `<a class="btn" href="${ esc( url ) }" target="_blank" rel="noopener">${ icon( 'ext' ) }<span class="long">Open on GitHub</span><span class="short">GitHub</span></a>` : '' }
 ${ repo.homepage ? `<a class="btn live" href="${ esc( repo.homepage ) }" target="_blank" rel="noopener">${ icon( 'ext' ) }Open live site</a>` : '' }
</div>`;
		this.$.card.hidden = false;
		this._markRows( true );

	}

	// ---------------------------------------------------------------- modes

	setMode( mode ) {

		if ( mode === this.mode ) return;
		if ( this.mode === 'galaxy' ) this.chart.setActive( false );
		if ( this.mode === 'lost' ) clearInterval( this._lostTimer );
		this.mode = mode;
		this.el.dataset.mode = mode;
		if ( mode !== 'ship' && this._releaseAll ) this._releaseAll();
		if ( this._touch && this.$ && this.$.hotkeys ) this._renderKeys();
		if ( mode === 'galaxy' ) this.chart.setActive( true );

	}

	// orbital navigation on or off: its keys join the legend only while it is on
	setNav( on ) {

		on = !! on;
		if ( on === this._nav ) return;
		this._nav = on;
		this._renderKeys();

	}

	// the map view open: its own legend rows
	setMapView( on ) {

		on = !! on;
		if ( on === this._map ) return;
		this._map = on;
		this.el.dataset.map = on ? 'on' : 'off';
		this._renderKeys();
		this._renderMode();

	}

	showLost( { shipClock, reason } ) {

		this.$.losttitle.textContent = reason || 'Past the event horizon';
		if ( this._hidden ) { this._lostReHide = true; this.setHidden( false ); } // the lost screen must be seen
		this.$.lostclock.textContent = formatClock( shipClock );
		this.setMode( 'lost' );
		clearInterval( this._lostTimer );
		let n = 5;
		this.$.lostcount.textContent = `Returning in ${ n } s`;
		this._lostTimer = setInterval( () => {

			n --;
			if ( n <= 0 ) { clearInterval( this._lostTimer ); this._return(); return; }
			this.$.lostcount.textContent = `Returning in ${ n } s`;

		}, 1000 );

	}

	// R: a confirmation before the ship and the view go back to the start ( Enter or the button resets, Esc or Cancel keeps flying )
	openReset() {

		const d = this.el.querySelector( '[data-confirm]' );
		if ( ! d.hidden ) return;
		this._resetFocus = document.activeElement;
		if ( document.pointerLockElement ) document.exitPointerLock(); // the chase view's locked mouse: free the cursor for the buttons
		d.hidden = false;
		d.querySelector( '[data-a=resetok]' ).focus( { preventScroll: true } );

	}

	get resetOpen() {

		return ! this.el.querySelector( '[data-confirm]' ).hidden;

	}

	closeReset( ok ) {

		const d = this.el.querySelector( '[data-confirm]' );
		if ( d.hidden ) return;
		d.hidden = true;
		const f = this._resetFocus;
		this._resetFocus = null;
		if ( f && f.focus && f !== document.body ) f.focus( { preventScroll: true } ); else document.activeElement?.blur?.();
		if ( ok && this.cb.onReset ) this.cb.onReset();

	}

	_return() {

		clearInterval( this._lostTimer );
		if ( this.cb.onReturn ) this.cb.onReturn();
		if ( this._lostReHide ) { this._lostReHide = false; this.setHidden( true ); }

	}

	setHidden( v ) {

		v = !! v;
		if ( v === this._hidden ) return;
		this._hidden = v;
		this.el.classList.toggle( 'is-hidden', v );
		if ( this.$.hotkeys ) this._renderKeys();
		this.$.controls.setAttribute( 'aria-pressed', v ? 'false' : 'true' );
		if ( v && document.activeElement && this.el.contains( document.activeElement ) ) document.activeElement.blur();
		if ( this.cb.onHiddenChange ) this.cb.onHiddenChange( v );

	}

	_setVol( v, emit ) {

		this.$.vol.parentElement.style.setProperty( '--p', ( v * 100 ).toFixed( 1 ) + '%' );
		if ( emit && this.cb.onVolume ) this.cb.onVolume( v );

	}

	setMusic( on ) {

		this.musicOn = !! on;
		this.$.music.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		this.$.music.textContent = on ? 'On' : 'Off';

	}

	setTrack( key ) {

		this.track = key;
		for ( const b of this.el.querySelectorAll( '[data-track]' ) ) b.setAttribute( 'aria-pressed', b.dataset.track === key ? 'true' : 'false' );

	}

	setMusicError( on ) {

		this.$.msnote.hidden = ! on;

	}

	// the Sound button: ambience and music together. The audio code listens through callbacks.onSound( pressed ) and mirrors state with setSound( on ): the audio code listens through callbacks.onSound( pressed ) and mirrors state with setSound( on )
	setSound( on ) {

		this.$.sound.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		this.$.soundmute.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		this.$.soundmute.textContent = on ? 'On' : 'Off';

	}

	// the current mode beside the mark: the map, the free camera, on foot in the cabin, or the ship's camera
	_renderMode() {

		const v = this.view;
		this.$.modename.textContent = this._map ? 'Map' : v === 'explore' ? 'Explore' : this._walking && v === 'cockpit' ? 'Walking' : v === 'cockpit' ? 'Cockpit' : 'Chase';

	}

	// the view switcher: the pressed one mirrors the App's camera mode
	setView( mode ) {

		this.view = mode;
		if ( mode !== 'chase' ) this.setFreeLook( false );
		this.el.dataset.camera = mode; // the cockpit legend gets a backing panel over the lit cabin
		if ( mode === 'explore' ) this._releaseAll();
		this._renderKeys();
		this._renderMode();
		for ( const b of this.el.querySelectorAll( '[data-view]' ) ) b.setAttribute( 'aria-pressed', b.dataset.view === mode ? 'true' : 'false' );

	}

	// on foot in the cabin ( F in the cockpit ): walking keys in the legend, the centre dot and the E prompt
	setWalking( on ) {

		on = !! on;
		if ( on === !! this._walking ) return;
		this._walking = on;
		this.el.dataset.walk = on ? 'on' : 'off';
		this._renderKeys();
		this._renderMode();

	}

	// free look on or off ( F in the chase view ): the state pill, the legend rows, the touch Look button
	setFreeLook( on ) {

		on = !! on;
		if ( on === !! this._free ) return;
		this._free = on;
		this.$.flk.dataset.show = on ? 'on' : 'off';
		this.$.lookbtn.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		this.el.dataset.look = on ? 'on' : 'off';
		this._renderKeys();

	}

	// the proximity prompt while walking ( a pill above the legend ): t = { key, text } for the nearest usable thing, or null.
	// Cheap to call every frame: it touches the DOM only when the target changes.
	setInteract( t ) {

		const key = t ? t.key : '';
		if ( key === this._ixKey ) return;
		this._ixKey = key;
		if ( t ) this.$.ixt.textContent = t.text; // on the way out the text stays, so the fade shows the pill it is fading
		this.$.ix.dataset.show = t ? 'on' : 'off';
		if ( t ) { // a loading pill has no key hint and cannot be acted on
			this.$.ix.dataset.state = t.loading ? 'loading' : 'ready';
			const b = this.$.ix.querySelector( 'button' );
			if ( b ) { b.disabled = !! t.loading; b.setAttribute( 'aria-disabled', t.loading ? 'true' : 'false' ); }
			const kb = b && b.querySelector( 'kbd' );
			if ( kb ) kb.textContent = t.loading || this._touch ? '' : 'E'; // no key cap while loading or on touch: not shown, and not in the pill's text either
		}

		this.$.ixlive.textContent = t ? ( t.loading ? t.text : this._touch ? t.text : t.text + ', press E' ) : '';

	}

	// the Home control shows only away from the home system
	setHomeVisible( v ) {

		this.$.home.hidden = ! v;

	}

	// a plain error line in the Controls area ( null clears it )
	setTravelError( msg ) {

		this.$.verr.textContent = msg || '';
		this.$.verr.hidden = ! msg;

	}

	// the interface follows the system the ship is in: its bodies in the list, the card's links to its repos
	setSystem( login, repos ) {

		this.login = login;
		this.repos = repos || [];
		this.byName = new Map( this.repos.map( ( r ) => [ r.name, r ] ) );
		this.selected = null;
		this.query = '';
		this.$.search.value = '';
		this.segment = 'orig';
		this.$.card.hidden = true;
		this.el.classList.remove( 'has-sel' );
		this.$.bodies.textContent = this.repos.length;
		this.$.mark.textContent = `The public work of ${ login }, in orbit around a spinning black hole.`;
		this._renderList();

	}

	// a planet picked in the scene while the interface is hidden: show it for the card, and put it back when the selection is cleared
	revealForSelection() {

		if ( this._hidden && this.selected ) { this._selReHide = true; this.setHidden( false ); }

	}

	// the galaxy chart, from anywhere ( the cockpit's galaxy screen ): shows the interface for the chart and puts it back on close
	openChart() {

		if ( this.mode === 'galaxy' || this.mode === 'lost' ) return;
		if ( this._hidden ) { this._reHide = true; this.setHidden( false ); }
		this._toggleGalaxy( true );

	}

	_toggleGalaxy( open ) {

		if ( open ) this._chartFrom = this.mode === 'ship' ? 'ship' : 'explore';
		this.setMode( open ? 'galaxy' : ( this._chartFrom || 'explore' ) );
		if ( this.cb.onGalaxyOpen ) this.cb.onGalaxyOpen( open );
		if ( ! open && this._reHide ) { this._reHide = false; this.setHidden( true ); }

	}

	_applyTheme( t ) {

		this.el.dataset.theme = t;
		this.$.theme.innerHTML = icon( t === 'light' ? 'moon' : 'sun' );
		this.$.theme.setAttribute( 'aria-label', t === 'light' ? 'Switch to dark theme' : 'Switch to light theme' );
		if ( this.frameMeter ) this.frameMeter.refreshTheme();

	}

	setTheme( t ) {

		this._applyTheme( t );
		try { localStorage.setItem( THEME_KEY, t ); } catch { /* storage blocked */ }
		if ( this.cb.onThemeChange ) this.cb.onThemeChange( t );

	}

	_setSpin( a, emit ) {

		this.spin = a;
		this.$.spin.value = a;
		this.$.spin.parentElement.style.setProperty( '--p', ( a / 0.998 * 100 ).toFixed( 2 ) + '%' );
		this.$.spinval.textContent = 'a ' + a.toFixed( 2 );
		if ( emit && this.cb.onSpin ) this.cb.onSpin( a );

	}

	setSpinValue( a ) {

		this._setSpin( a, false );

	}

	// ---------------------------------------------------------------- list

	_matches( r ) {

		const q = this.query.trim().toLowerCase();
		if ( ! q ) return true;
		return [ r.name, r.description, r.language, ...( r.topics || [] ) ].some( ( s ) => s && String( s ).toLowerCase().includes( q ) );

	}

	_visible() {

		return this.repos.filter( ( r ) => !! r.fork === ( this.segment === 'fork' ) && this._matches( r ) );

	}

	_renderList() {

		const all = this.repos.filter( ( r ) => this._matches( r ) );
		const nf = all.filter( ( r ) => r.fork ).length;
		this.$.nOrig.textContent = all.length - nf;
		this.$.nFork.textContent = nf;
		this.$.count.textContent = all.length;
		for ( const b of this.el.querySelectorAll( '[data-seg]' ) ) b.classList.toggle( 'on', b.dataset.seg === this.segment );
		const rows = this._visible();
		this.$.rows.innerHTML = rows.length ? rows.map( ( r ) =>
			`<button type="button" class="row${ r.fork ? ' fork' : '' }" data-name="${ esc( r.name ) }"><b>${ esc( r.name ) }</b><span>${ esc( r.language || '' ) }</span></button>` ).join( '' )
			: '<div class="empty">No project matches.</div>';
		this._markRows();

	}

	_markRows( scroll ) {

		for ( const b of this.$.rows.querySelectorAll( '.row' ) ) {

			const on = b.dataset.name === this.selected;
			b.classList.toggle( 'sel', on );
			if ( on ) b.setAttribute( 'aria-current', 'true' ); else b.removeAttribute( 'aria-current' );
			if ( on && scroll ) b.scrollIntoView( { block: 'nearest' } );

		}

	}

	_step( dir ) {

		const rows = this._visible();
		if ( ! rows.length ) return;
		let i = rows.findIndex( ( r ) => r.name === this.selected );
		i = i < 0 ? ( dir > 0 ? 0 : rows.length - 1 ) : Math.min( rows.length - 1, Math.max( 0, i + dir ) );
		if ( this.cb.onSelect ) this.cb.onSelect( rows[ i ].name );

	}

	// ---------------------------------------------------------------- events

	_click( e ) {

		const t = e.target.closest( '[data-a],[data-seg],[data-track],[data-view],.row' );
		if ( ! t ) return;
		if ( t.dataset.view ) { if ( this.cb.onView ) this.cb.onView( t.dataset.view ); return; }
		if ( t.classList.contains( 'row' ) ) { if ( this.cb.onSelect ) this.cb.onSelect( t.dataset.name ); return; }
		if ( t.dataset.track ) { this.setTrack( t.dataset.track ); if ( this.cb.onTrack ) this.cb.onTrack( t.dataset.track ); return; }
		if ( t.dataset.seg ) { this.segment = t.dataset.seg; this._renderList(); return; }
		switch ( t.dataset.a ) {

			case 'freelook': if ( this.cb.onFreeLook ) this.cb.onFreeLook( ! this._free ); break;
			case 'interact': if ( this.cb.onInteract ) this.cb.onInteract(); break;
			case 'hide': this.setHidden( true ); break;
			case 'show': this.setHidden( false ); break;
			case 'music': { const on = this.$.music.getAttribute( 'aria-pressed' ) !== 'true'; this.setMusic( on ); if ( this.cb.onMusic ) this.cb.onMusic( on ); break; }
			case 'controls': this._selReHide = false; this.setHidden( ! this._hidden ); break;
			case 'sound': this.setSoundPanel( ! this.$.snd.classList.contains( 'open' ) ); break;
			case 'soundmute': { const on = this.$.soundmute.getAttribute( 'aria-pressed' ) !== 'true'; this.setSound( on ); if ( this.cb.onSound ) this.cb.onSound( on ); break; }
			case 'fold': this.setListOpen( this.el.dataset.list === 'closed' ); break;
			case 'theme': this.setTheme( this.theme === 'light' ? 'dark' : 'light' ); break;
			case 'fly': if ( this.selected && this.cb.onFly ) this.cb.onFly( this.selected ); break;
			case 'return': this._return(); break;
			case 'resetok': this.closeReset( true ); break;
			case 'resetno': this.closeReset( false ); break;
			case 'home': if ( this.cb.onHome ) this.cb.onHome(); break;

		}

	}

	_onKey( e ) {

		if ( e.ctrlKey || e.metaKey || e.altKey ) return;
		const t = e.target;
		const tag = t && t.tagName;
		if ( tag === 'INPUT' && t.type !== 'range' ) return;
		if ( tag === 'TEXTAREA' || ( t && t.isContentEditable ) ) return;
		const k = e.key;
		const onRange = tag === 'INPUT' && t.type === 'range';
		const onButton = tag === 'BUTTON' || tag === 'A';

		if ( k === 'Escape' && this.$.snd.classList.contains( 'open' ) ) { this.setSoundPanel( false ); return; }

		if ( this.resetOpen ) {

			// the dialog owns the keyboard while it is open: Enter resets, Esc cancels, Tab moves between its two buttons
			if ( k === 'Enter' ) { e.preventDefault(); this.closeReset( ! ( onButton && t.dataset.a === 'resetno' ) ); } else if ( k === 'Escape' ) { e.preventDefault(); this.closeReset( false ); } else if ( k === 'Tab' ) {

				e.preventDefault();
				const b = [ ...this.el.querySelectorAll( '[data-confirm] .btn' ) ];
				b[ ( b.indexOf( document.activeElement ) + 1 ) % b.length ].focus();

			}

			e.stopImmediatePropagation();
			return;

		}

		if ( this.mode === 'lost' ) {

			if ( k === ' ' && ! onButton ) { e.preventDefault(); this._return(); }
			return;

		}

		if ( ( k === 'r' || k === 'R' ) && ! e.repeat && ( this.mode === 'explore' || this.mode === 'ship' ) ) { this.openReset(); return; }
		if ( ( k === 'k' || k === 'K' ) && ! e.repeat ) { this.setKeys( this.el.dataset.keys !== 'on' ); return; }
		if ( k === 'h' || k === 'H' ) { if ( ! e.repeat ) { this._selReHide = false; this.setHidden( ! this._hidden ); } return; }

		// hidden only hides the chrome: every action below works with the interface hidden ( the chart and the card show it while they are open )
		if ( ( k === 'g' || k === 'G' ) && ( this.mode === 'explore' || this.mode === 'ship' || this.mode === 'galaxy' ) ) { if ( ! e.repeat ) { if ( this.mode === 'galaxy' ) this._toggleGalaxy( false ); else this.openChart(); } return; }
		if ( this.mode !== 'explore' ) {

			if ( this.mode === 'galaxy' && k === 'Escape' ) this._toggleGalaxy( false );
			return;

		}

		if ( k === 'Escape' ) { if ( this.selected ) { this.select( null ); if ( this.cb.onSelect ) this.cb.onSelect( null ); } return; }
		if ( ( k === 'f' || k === 'F' ) && this.selected && ! e.repeat ) { if ( this.cb.onFly ) this.cb.onFly( this.selected ); return; }
		if ( k === 'Enter' && ! onButton && this.selected ) { if ( this.cb.onFly ) this.cb.onFly( this.selected ); return; }
		if ( ( k === 'ArrowDown' || k === 'ArrowUp' ) && ! onRange && ! this._hidden ) { e.preventDefault(); this._step( k === 'ArrowDown' ? 1 : - 1 ); }

	}

}
