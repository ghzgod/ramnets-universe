// The DOM half of orbital navigation, inside the UI root so it hides with the interface: the dock toggle, the attitude hold buttons and the
// speed / warp readout around the ball, the maneuver node panel, and the map's marker labels. Text only changes when its string does.
import { HOLDS } from './hold.js';
import { ballLayout } from './NavBall.js';
import { formatSpan, formatDv } from './maneuver.js';

const el = ( tag, cls, text ) => { const e = document.createElement( tag ); if ( cls ) e.className = cls; if ( text !== undefined ) e.textContent = text; return e; };

export class NavPanel {

	constructor( nav ) {

		this.nav = nav;
		const root = nav.app.ui.el;
		this.root = root;

		this.toggle = el( 'button', 'ctlbtn' );
		this.toggle.innerHTML = '<span class="long">Orbit nav</span><span class="short">Nav</span>';
		this.toggle.type = 'button';
		this.toggle.dataset.a = 'orbitnav';
		this.toggle.setAttribute( 'aria-label', 'Orbital navigation' );
		this.toggle.addEventListener( 'click', () => nav.setEnabled( ! nav.enabled ) );
		const dock = root.querySelector( '.dock' );
		dock.insertBefore( this.toggle, dock.querySelector( '[data-sndhost]' ) );

		// around the ball: speed and warp above, the hold buttons on both sides
		this.hud = el( 'div', 'navhud' );
		this.hud.hidden = true;
		this.read = el( 'div', 'nb-read' );
		this.speed = el( 'span', 'nb-speed' );
		this.frame = el( 'span', 'nb-frame' );
		this.warp = el( 'span', 'nb-warp' );
		this.read.append( this.speed, this.frame, this.warp );
		this.left = el( 'div', 'nb-holds nb-l' );
		this.right = el( 'div', 'nb-holds nb-r' );
		this.spacer = el( 'div', 'nb-spacer' );
		this.buttons = new Map();
		HOLDS.forEach( ( h, i ) => {

			const b = el( 'button', 'nb-hold' );
			b.innerHTML = `<span class="long">${ h.label }</span><span class="short">${ h.short }</span>`;
			b.type = 'button';
			b.title = `${ h.title } (${ h.glyph })`;
			b.setAttribute( 'aria-label', h.title );
			b.setAttribute( 'aria-pressed', 'false' );
			b.addEventListener( 'click', () => nav.setHold( h.id ) );
			( i < 4 ? this.left : this.right ).appendChild( b );
			this.buttons.set( h.id, b );

		} );
		this.hud.append( this.read, this.left, this.spacer, this.right );

		// the maneuver node
		this.node = el( 'div', 'nodepanel' );
		this.node.hidden = true;
		this.node.innerHTML = '<header><span class="lbl">Maneuver node</span><button type="button" class="nd-del" aria-label="Delete the node" title="Delete (Del)">Delete</button></header>' +
			'<div class="nd-row"><span class="lbl">Delta-v</span><span class="nd-v" data-nd="dv"></span></div>' +
			'<div class="nd-row"><span class="lbl">Burn time</span><span class="nd-v" data-nd="burn"></span></div>' +
			'<div class="nd-row"><span class="lbl">Burn starts in</span><span class="nd-v" data-nd="start"></span></div>' +
			'<div class="nd-row" data-nd="remrow"><span class="lbl">Remaining</span><span class="nd-v" data-nd="rem"></span></div>';
		this.nd = {};
		for ( const k of [ 'dv', 'burn', 'start', 'rem', 'remrow' ] ) this.nd[ k ] = this.node.querySelector( `[data-nd=${ k }]` );
		this.node.querySelector( '.nd-del' ).addEventListener( 'click', () => nav.deleteNode() );

		this.labels = el( 'div', 'navlabels' );
		this.labels.hidden = true;
		this.pool = [];
		const layer = root.querySelector( '.layer' ) || root;
		layer.append( this.hud, this.node, this.labels );
		this._txt = new Map();
		this._R = 0;

	}

	_set( key, node, text ) {

		if ( this._txt.get( key ) === text ) return;
		this._txt.set( key, text );
		node.textContent = text;

	}

	setEnabled( on ) {

		this.toggle.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		this.root.dataset.nav = on ? 'on' : 'off';
		if ( ! on ) this.hide();

	}

	hide() {

		this.hud.hidden = true;
		this.node.hidden = true;
		this.labels.hidden = true;

	}

	// d: { ball ( bool ), compact ( bool ), speedText, frameText, warp, hold, node ( describe() record or null ), labels, map }
	update( d, W, H ) {

		// the chase view: the ball with its readout and the hold buttons around it; the cockpit: only the hold row and the warp ( the ball is on the dash )
		this.hud.hidden = ! ( d.ball || d.compact );
		this.hud.dataset.compact = d.compact ? '1' : '0';
		if ( d.ball || d.compact ) {

			const L = ballLayout( W, H );
			if ( L.R !== this._R ) {

				this._R = L.R;
				this.hud.style.setProperty( '--R', L.R + 'px' );
				this.hud.style.setProperty( '--s', String( L.s ) );

			}

			this._set( 'speed', this.speed, d.speedText );
			this._set( 'frame', this.frame, d.frameText );
			this._set( 'warp', this.warp, d.warp > 1 ? `x${ d.warp }` : 'x1' );
			this.warp.dataset.on = d.warp > 1 ? '1' : '0';
			for ( const [ id, b ] of this.buttons ) b.setAttribute( 'aria-pressed', id === d.hold ? 'true' : 'false' );

		}

		const n = d.node;
		this.node.hidden = ! n || ! d.nodeVisible;
		if ( n ) {

			this._set( 'dv', this.nd.dv, formatDv( n.total ) );
			this._set( 'burn', this.nd.burn, formatSpan( n.burnS ) );
			this._set( 'start', this.nd.start, n.burning ? 'burning' : n.startIn < 0 ? 'passed' : formatSpan( n.startIn ) );
			this.nd.remrow.hidden = ! n.burning; // the remaining delta-v counts down only while the burn runs
			this._set( 'rem', this.nd.rem, formatDv( n.remaining ) );

		}

		this._W = W;
		this.labels.hidden = ! d.map || d.labels.length === 0;
		if ( d.map ) this._labels( d.labels );

	}

	_labels( list ) {

		const pool = this.pool;
		while ( pool.length < list.length ) { const e = el( 'div', 'nav-lab' ); this.labels.appendChild( e ); pool.push( e ); }
		for ( let i = 0; i < pool.length; i ++ ) {

			const e = pool[ i ], l = list[ i ];
			if ( ! l ) { if ( ! e.hidden ) e.hidden = true; continue; }
			e.hidden = false;
			this._set( 'lab' + i, e, l.text );
			const flip = l.x + 12 + l.w > this._W - 8; // a label that would leave the screen hangs to the left of its marker
			e.style.transform = `translate(${ Math.round( flip ? l.x - 12 : l.x + 12 ) }px, ${ Math.round( l.y - 8 ) }px)${ flip ? ' translateX(-100%)' : '' }`;

		}

	}

}
