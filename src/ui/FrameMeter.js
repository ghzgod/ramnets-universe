// Live frame-rate meter: fps number, a 90-sample frame-time sparkline, and the mean ms.
// One ring buffer, no per-frame allocation, DOM touched only by two text nodes and the canvas.

const N = 90;          // sparkline samples
const WIN = 0.5;       // seconds averaged for the numbers
const TEXT_EVERY = 0.25; // seconds between text updates
const MAX_MS = 50;     // fixed vertical scale, 0..50 ms
const SKIP_DT = 0.25;  // a resume after a pause is not a frame time

export class FrameMeter {

	constructor( el ) {

		this.el = el;
		this.fpsNode = el.querySelector( '[data-fps]' ).firstChild;
		this.msNode = el.querySelector( '[data-fpsms]' ).firstChild;
		this.canvas = el.querySelector( '[data-fpsspark]' );
		this.ctx = this.canvas.getContext( '2d' );
		this.ring = new Float32Array( N ); // ms
		this.win = new Float32Array( 128 ); // seconds, last WIN of intervals
		this.head = 0; this.count = 0;
		this.wHead = 0; this.wCount = 0;
		this.sum = 0;
		this.frame = 0;
		this.acc = 0;
		this._fps = 60;
		this._ms = 16.7;
		this.cw = 0; this.ch = 0; this.dpr = 0;
		this.colors = { ink: '#fff', ink2: '#bbb', hair: '#444' };
		this.refreshTheme();

	}

	get fps() {

		return this._fps;

	}

	refreshTheme() {

		const cs = getComputedStyle( this.el );
		const c = this.colors;
		c.ink = cs.getPropertyValue( '--ink' ).trim() || c.ink;
		c.ink2 = cs.getPropertyValue( '--ink2' ).trim() || c.ink2;
		c.hair = cs.getPropertyValue( '--hair' ).trim() || c.hair;
		this._draw();

	}

	push( dt ) {

		if ( ! ( dt > 0 ) || dt > SKIP_DT ) { this.acc = 0; return; }

		const ring = this.ring;
		ring[ this.head ] = dt * 1000;
		this.head = ( this.head + 1 ) % N;
		if ( this.count < N ) this.count ++;

		// mean over the last WIN seconds: a window of intervals trimmed from the old end
		const win = this.win, cap = win.length;
		if ( this.wCount === cap ) { this.sum -= win[ ( this.wHead - this.wCount + cap ) % cap ]; this.wCount --; }
		win[ this.wHead ] = dt; this.wHead = ( this.wHead + 1 ) % cap; this.wCount ++; this.sum += dt;
		while ( this.wCount > 1 && this.sum > WIN ) {

			this.sum -= win[ ( this.wHead - this.wCount + cap ) % cap ];
			this.wCount --;

		}

		const mean = this.sum / this.wCount;
		this._fps = 1 / Math.max( mean, 1e-4 );
		this._ms = mean * 1000;

		this.acc += dt;
		if ( this.acc >= TEXT_EVERY ) {

			this.acc = 0;
			this.fpsNode.nodeValue = String( Math.round( this._fps ) );
			this.msNode.nodeValue = this._ms.toFixed( 1 );

		}

		if ( ( ++ this.frame & 1 ) === 0 ) this._draw();

	}

	_size() {

		const cv = this.canvas;
		const dpr = window.devicePixelRatio || 1;
		const w = cv.clientWidth, h = cv.clientHeight;
		if ( ! w || ! h ) return false; // display:none on phones
		if ( w === this.cw && h === this.ch && dpr === this.dpr ) return true;
		this.cw = w; this.ch = h; this.dpr = dpr;
		cv.width = Math.round( w * dpr );
		cv.height = Math.round( h * dpr );
		return true;

	}

	_draw() {

		if ( ! this._size() ) return;
		const ctx = this.ctx, d = this.dpr, w = this.cw * d, h = this.ch * d;
		const pad = 2 * d;
		const yOf = ( ms ) => h - pad - ( Math.min( ms, MAX_MS ) / MAX_MS ) * ( h - pad * 2 );
		ctx.clearRect( 0, 0, w, h );

		ctx.lineWidth = Math.max( 1, d * 0.5 );
		ctx.strokeStyle = this.colors.hair;
		ctx.beginPath();
		const yr = Math.round( yOf( 16.7 ) ) + 0.5;
		ctx.moveTo( 0, yr ); ctx.lineTo( w, yr );
		ctx.stroke();

		const n = this.count;
		if ( n < 2 ) return;
		const step = ( w - pad * 2 ) / ( N - 1 );
		const x0 = w - pad - ( n - 1 ) * step;
		ctx.lineWidth = d;
		ctx.lineJoin = 'round';
		ctx.strokeStyle = this.colors.ink2;
		ctx.beginPath();
		let x = x0, y = 0;
		for ( let i = 0; i < n; i ++ ) {

			y = yOf( this.ring[ ( this.head - n + i + N ) % N ] );
			if ( i === 0 ) ctx.moveTo( x, y ); else ctx.lineTo( x, y );
			x += step;

		}
		ctx.stroke();

		ctx.fillStyle = this.colors.ink;
		ctx.beginPath();
		ctx.arc( w - pad, y, d * 2, 0, Math.PI * 2 ); // 2px dot
		ctx.fill();

	}

}
