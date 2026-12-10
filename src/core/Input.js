const TOUCH_LOOK = 1.2; // a one-finger drag turns the view this many times the pixels a mouse drag would

// Keyboard / mouse / touch input with pointer lock support. Touch and pen come in as pointer events: one finger drags the look like
// a left-mouse drag, two fingers pinch ( dolly: positive = spread = forward ) and slide ( pan ).
export class Input {

	constructor( dom ) {

		this.dom = dom;
		this.keys = new Set();
		this.pressed = new Set();
		this.look = { x: 0, y: 0 };
		this.lookT = { x: 0, y: 0 };
		this.wheel = 0;
		this.mouseDown = false;
		this.rightDown = false;
		this.locked = false;
		this.enabled = true;
		this.dolly = 0; // pinch distance change in px since the last consumeDolly ( positive = fingers spread )
		this.pan = { x: 0, y: 0 }; // two-finger midpoint movement in px since the last consumePan
		this.touch = !! ( window.matchMedia && window.matchMedia( '(pointer: coarse)' ).matches );
		this.onTouch = null; // optional: called once, when the first touch or pen event arrives
		this._touchSeen = false;
		this._pointers = new Map(); // active touch / pen pointers: id -> { x, y }
		dom.style.touchAction = 'none';

		window.addEventListener( 'keydown', ( e ) => {

			if ( e.target && ( e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA' ) ) return;
			if ( e.code === 'Tab' && e.target && e.target.closest && e.target.closest( '.ru-ui' ) ) return; // let Tab move focus through the panels
			if ( ! this.keys.has( e.code ) ) this.pressed.add( e.code );
			this.keys.add( e.code );
			if ( [ 'Space', 'ArrowUp', 'ArrowDown', 'Tab' ].includes( e.code ) ) e.preventDefault();

		} );
		window.addEventListener( 'keyup', ( e ) => this.keys.delete( e.code ) );
		window.addEventListener( 'blur', () => this.keys.clear() );

		dom.addEventListener( 'mousedown', ( e ) => {

			if ( e.button === 0 ) this.mouseDown = true;
			if ( e.button === 2 ) this.rightDown = true;

		} );
		window.addEventListener( 'mouseup', ( e ) => {

			if ( e.button === 0 ) this.mouseDown = false;
			if ( e.button === 2 ) this.rightDown = false;

		} );
		dom.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );
		window.addEventListener( 'mousemove', ( e ) => {

			if ( this.locked || this.mouseDown || this.rightDown ) {

				this.look.x += e.movementX;
				this.look.y += e.movementY;

			}

		} );
		dom.addEventListener( 'pointerdown', ( e ) => {

			if ( e.pointerType === 'mouse' ) return;
			this._noteTouch();
			this._pointers.set( e.pointerId, { x: e.clientX, y: e.clientY } );
			try { dom.setPointerCapture( e.pointerId ); } catch { /* a synthesized event has no active pointer */ }

		} );
		window.addEventListener( 'pointermove', ( e ) => {

			const p = this._pointers.get( e.pointerId );
			if ( ! p ) return;
			const n = this._pointers.size;
			if ( n === 1 ) {

				this.look.x += ( e.clientX - p.x ) * TOUCH_LOOK;
				this.look.y += ( e.clientY - p.y ) * TOUCH_LOOK;
				this.lookT.x += ( e.clientX - p.x ) * TOUCH_LOOK; // the touch share of look: the ship's stick gives it more gain
				this.lookT.y += ( e.clientY - p.y ) * TOUCH_LOOK;

			} else if ( n === 2 ) {

				let o = null;
				for ( const [ id, q ] of this._pointers ) if ( id !== e.pointerId ) o = q;
				const d0 = Math.hypot( p.x - o.x, p.y - o.y ), d1 = Math.hypot( e.clientX - o.x, e.clientY - o.y );
				this.dolly += d1 - d0;
				this.pan.x += ( e.clientX - p.x ) / 2;
				this.pan.y += ( e.clientY - p.y ) / 2;

			}

			p.x = e.clientX;
			p.y = e.clientY;

		} );
		const lift = ( e ) => { this._pointers.delete( e.pointerId ); };
		window.addEventListener( 'pointerup', lift );
		window.addEventListener( 'pointercancel', lift );
		dom.addEventListener( 'wheel', ( e ) => {

			this.wheel += Math.sign( e.deltaY );
			e.preventDefault();

		}, { passive: false } );

		document.addEventListener( 'pointerlockchange', () => {

			this.locked = document.pointerLockElement === dom;

		} );

	}

	_noteTouch() {

		this.touch = true;
		if ( this._touchSeen ) return;
		this._touchSeen = true;
		if ( this.onTouch ) this.onTouch();

	}

	requestLock() {

		if ( ! this.locked ) this.dom.requestPointerLock?.()?.catch?.( () => {} );

	}

	down( code ) {

		return this.enabled && this.keys.has( code );

	}

	// true once per physical key press
	hit( code ) {

		return this.enabled && this.pressed.has( code );

	}

	consumeLook() {

		const l = { x: this.look.x, y: this.look.y, tx: this.lookT.x, ty: this.lookT.y }; // tx, ty: the part of x, y that came from touch
		this.look.x = 0;
		this.look.y = 0;
		this.lookT.x = 0;
		this.lookT.y = 0;
		return l;

	}

	consumeDolly() {

		const d = this.dolly;
		this.dolly = 0;
		return d;

	}

	consumePan() {

		const p = { x: this.pan.x, y: this.pan.y };
		this.pan.x = 0;
		this.pan.y = 0;
		return p;

	}

	consumeWheel() {

		const w = this.wheel;
		this.wheel = 0;
		return w;

	}

	endFrame() {

		this.pressed.clear();

	}

}
