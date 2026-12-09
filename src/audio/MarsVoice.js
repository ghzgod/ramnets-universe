// Mars speaks. Kokoro runs in a module worker and is fetched only on the first cockpit entry or the first click on Mars.
// Lines queue ( no overlap, a queued line older than 8 s is dropped ), play through SpaceAudio's master gain ( so the Sound
// button and the volume slider apply ) after the Mars filter chain, and duck the music to 35 % while they play.
import { sanitizeForSpeech, MARS_GREETING, pickLine } from './marsSpeech.js';
import { buildMarsChain } from './marsChain.js';

export const MAX_AGE_MS = 8000;
export const DUCK_LEVEL = 0.35;
const MAX_QUEUE = 4;

export class MarsVoice {

	constructor( audio, { makeWorker } = {} ) {

		this.audio = audio;
		this.mars = null; // the Mars screen: talk ( cue light ) and push ( the loading line )
		this.state = 'idle'; // idle, loading, ready, failed
		this.queue = []; // { text, t }
		this.current = null;
		this.chain = null;
		this.worker = null;
		this.makeWorker = makeWorker || ( () => new Worker( new URL( './marsVoice.worker.js', import.meta.url ), { type: 'module' } ) );
		this.greeted = false;
		this.lastLine = '';
		this.loadingShown = false;
		this.pending = null; // { id, item }: a line being synthesized ( the next one is prepared while this one plays )
		this._starting = false;
		this.next = null; // { pcm, sampleRate }: synthesized, waiting for the current line to end
		this.nextId = 1;
		this.spoken = 0; // lines played, for tests
		this.dropped = 0;
		this.progress = 0;
		this.loadMs = 0;
		this.modelBytes = 0;
		this._loadStart = 0;
		this._playing = null;

	}

	attach( mars ) {

		this.mars = mars;

	}

	// the model and the worker load here and nowhere earlier
	warm() {

		if ( this.state !== 'idle' ) return;
		this.state = 'loading';
		this._loadStart = performance.now();
		try {

			this.worker = this.makeWorker();
			this.worker.onmessage = ( e ) => this._onMessage( e.data || {} );
			this.worker.onerror = () => this._fail( 'worker error' );
			this.worker.postMessage( { type: 'load' } );

		} catch ( err ) {

			this._fail( String( err && err.message || err ) );

		}

	}

	// first cockpit entry: start the load and greet once
	enter() {

		this.warm();
		if ( this.greeted ) return;
		this.greeted = true;
		this.say( MARS_GREETING );

	}

	// a click or tap on Mars' body: a line from his set, shown in his feed and spoken
	click() {

		this.warm();
		const line = pickLine( this.lastLine );
		this.lastLine = line;
		if ( this.mars ) this.mars.push( line, 'info' );
		this.say( line );
		return line;

	}

	// queue a line for speech ( the text is sanitized here )
	say( text ) {

		if ( this.state === 'failed' ) return false;
		const clean = sanitizeForSpeech( text );
		if ( ! clean ) return false;
		this.warm();
		this.queue.push( { text: clean, t: performance.now() } );
		while ( this.queue.length > MAX_QUEUE ) { this.queue.shift(); this.dropped ++; }
		if ( this.state === 'loading' && this.mars && ! this.loadingShown ) {

			this.loadingShown = true;
			this.mars.push( 'Voice module loading', 'info' );

		}

		this._pump();
		return true;

	}

	_onMessage( m ) {

		if ( m.type === 'progress' ) {

			if ( m.total ) { this.progress = m.loaded / m.total; if ( /\.onnx$/.test( m.file || '' ) ) this.modelBytes = m.total; }

		} else if ( m.type === 'ready' ) {

			this.state = 'ready';
			this.loadMs = Math.round( performance.now() - this._loadStart );
			// time spent waiting for the model does not count against a line's age
			const now = performance.now();
			for ( const q of this.queue ) q.t = now;
			this._pump();

		} else if ( m.type === 'error' ) this._fail( m.message );
		else if ( m.type === 'audio' ) {

			const p = this.pending;
			if ( p && p.id === m.id ) {

				this.pending = null;
				if ( this._playing || this._starting ) this.next = { pcm: m.pcm, sampleRate: m.sampleRate }; else this._play( m.pcm, m.sampleRate );
				this._pump(); // the line after this one is prepared while this one plays

			}

		} else if ( m.type === 'failed' ) {

			// one line failed to synthesize: skip it, keep the module
			if ( this.pending && this.pending.id === m.id ) { this.pending = null; this._pump(); }

		}

	}

	_fail( message ) {

		if ( this.state === 'failed' ) return;
		this.state = 'failed';
		this.queue.length = 0;
		this.pending = this.next = null;
		try { if ( this.worker ) this.worker.terminate(); } catch { /* gone */ }
		this.worker = null;
		console.info( 'Mars voice unavailable, lines stay text: ' + message );

	}

	_pump() {

		if ( this.state !== 'ready' || this.pending || this.next ) return;
		const now = performance.now();
		while ( this.queue.length ) {

			const item = this.queue.shift();
			if ( now - item.t > MAX_AGE_MS ) { this.dropped ++; continue; }
			const id = this.nextId ++;
			this.pending = { id, item };
			this.worker.postMessage( { type: 'speak', id, text: item.text } );
			return;

		}

	}

	async _play( pcm, sampleRate ) {

		const a = this.audio;
		let started = false;
		this._starting = true;
		try {

			a.prepare();
			await a.start();
			const ctx = a.ctx;
			if ( ctx && a.master && ctx.state !== 'closed' ) {

				if ( ctx.state === 'suspended' ) { try { await ctx.resume(); } catch { /* needs a gesture */ } }
				if ( ctx.state === 'running' ) {

					if ( ! this.chain ) { this.chain = buildMarsChain( ctx ); this.chain.output.connect( a.master ); }
					const buf = ctx.createBuffer( 1, pcm.length, sampleRate );
					buf.copyToChannel( pcm, 0 );
					const src = ctx.createBufferSource();
					src.buffer = buf;
					src.connect( this.chain.input );
					this._playing = src;
					const done = () => {

						if ( this._playing !== src ) return;
						this._playing = null;
						const nxt = this.next;
						this.next = null;
						if ( nxt ) { this._starting = true; setTimeout( () => this._play( nxt.pcm, nxt.sampleRate ), 180 ); this._pump(); return; } // the music stays ducked between lines
						a.duckMusic( 1, 500 );
						this._pump();

					};

					src.onended = done;
					a.duckMusic( DUCK_LEVEL, 200 );
					if ( this.mars ) this.mars.talk = buf.duration + 0.3;
					src.start();
					this.spoken ++;
					started = true;

				}

			}

		} catch ( err ) {

			console.info( 'Mars voice playback skipped: ' + ( err && err.message || err ) );

		}

		this._starting = false;
		if ( ! started ) {

			const nxt = this.next;
			this.next = null;
			if ( nxt ) this._play( nxt.pcm, nxt.sampleRate );
			this._pump();

		}

	}

	dispose() {

		this.queue.length = 0;
		this.next = null;
		try { if ( this.worker ) this.worker.terminate(); } catch { /* gone */ }
		this.worker = null;
		if ( this._playing ) { try { this._playing.stop(); } catch { /* ended */ } this._playing = null; }
		if ( this.chain ) { for ( const n of this.chain.nodes ) { try { n.disconnect(); } catch { /* already */ } } this.chain = null; }
		this.audio.duckMusic( 1, 1 );
		this.state = 'failed';

	}

}
