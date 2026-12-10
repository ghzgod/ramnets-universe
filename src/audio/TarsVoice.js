// TARS speaks. Almost every line is pre-rendered ( public/voice/tars/, Kokoro am_onyx, Opus WebM with an AAC fallback ) and
// plays from a decoded buffer; a line that is not in the manifest ( a repository added by the live merge ) goes to the
// self-hosted Kokoro worker once it has loaded at idle, and until then it shows as text on his display only.
//
// Readiness: assets 'idle' -> 'loading' -> 'ready' | 'failed'. The pill reads Loading until the manifest and the greeting
// clip are fetched and decoded. A failed load shows "Voice offline" and is retried once, on the next E.
// Behaviour: the talk state ( display text, level meter, segment motion ) starts only at the audio start event, the moment the
// first AudioBufferSourceNode of a line is actually playing. A suspended context holds lines until a gesture resumes it.
import { sanitizeForSpeech } from './tarsSpeech.js';
import { buildTarsChain } from './tarsChain.js';
import * as L from './tarsLines.js';

export const DUCK_LEVEL = 0.35;
const MAX_QUEUE = 8;
const GAP_MS = 180; // between two lines
const FRAG_GAP = 0.03; // s between the fragments of one assembled line
const START_LEAD = 0.03; // s from scheduling to the first sample
const delay = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

function pickExt() {

	try {

		const el = document.createElement( 'audio' );
		const r = el.canPlayType ? el.canPlayType( 'audio/webm; codecs="opus"' ) : '';
		return r === 'probably' || r === 'maybe' ? 'webm' : 'm4a';

	} catch { return 'm4a'; }

}

export class TarsVoice {

	constructor( audio, { makeWorker, base, fetchFn } = {} ) {

		this.audio = audio;
		this.tars = null; // the TARS screen
		this.base = base || ( typeof document !== 'undefined' ? new URL( 'voice/', document.baseURI ).href : 'voice/' );
		this.fetch = fetchFn || ( ( ...a ) => fetch( ...a ) );
		this.assets = 'idle'; // idle, loading, ready, failed
		this.manifest = null;
		this.textIndex = new Map(); // display text -> clip id
		this.clips = new Map(); // id -> AudioBuffer
		this.clipLoads = new Map(); // id -> Promise
		this.ext = pickExt();
		this.retried = false;
		this._loadP = null;
		this.queue = []; // { text, ids, t }
		this.busy = false;
		this.greeted = false;
		this.lastReply = '';
		this.chain = null;
		this.analyser = null;
		this.current = null; // { sources, end }
		this.speaking = false;
		this._gestureWaiters = [];
		this._rafId = 0;
		this._lvl = null;
		// live voice ( the worker )
		this.live = 'idle'; // idle, loading, ready, failed
		this.worker = null;
		this.makeWorker = makeWorker || ( () => new Worker( new URL( './tarsVoice.worker.js', import.meta.url ), { type: 'module' } ) );
		this._liveId = 1;
		this._livePending = new Map();
		// counters and hooks for tests
		this.started = 0; // audio start events
		this.spoken = 0; // lines whose audio started
		this.textOnly = 0; // lines shown as text because no audio could play them
		this.dropped = 0;
		this.onAudioStart = null;
		this.lastStartMs = 0;
		this.loadMs = 0;
		if ( typeof window !== 'undefined' ) {

			const wake = () => { if ( this.queue.length || this.busy ) this._unlock(); const w = this._gestureWaiters; this._gestureWaiters = []; for ( const f of w ) f(); };
			for ( const ev of [ 'keydown', 'pointerdown', 'touchend', 'click' ] ) window.addEventListener( ev, wake, true );
			this._wakeOff = () => { for ( const ev of [ 'keydown', 'pointerdown', 'touchend', 'click' ] ) window.removeEventListener( ev, wake, true ); };

		}

	}

	attach( tars ) {

		this.tars = tars;
		if ( tars && this.assets === 'failed' ) tars.setOffline( true );

	}

	// the pill reads Loading while this is true
	get loading() {

		return this.assets === 'idle' || this.assets === 'loading';

	}

	// ---- the pre-rendered assets ------------------------------------------------------------------------

	preload() {

		if ( this._loadP ) return this._loadP;
		this.assets = 'loading';
		const t0 = performance.now();
		this._loadP = ( async () => {

			const res = await this.fetch( this.base + 'tars/manifest.json' );
			if ( ! res.ok ) throw new Error( 'manifest ' + res.status );
			const m = await res.json();
			this.manifest = m;
			this.textIndex.clear();
			for ( const id in m.clips ) if ( ! this.textIndex.has( m.clips[ id ].text ) ) this.textIndex.set( m.clips[ id ].text, id );
			await this._clip( 'greeting' );
			this.assets = 'ready';
			this.retried = false;
			this.loadMs = Math.round( performance.now() - t0 );
			if ( this.tars ) this.tars.setOffline( false );
			this._prefetch();
			this._pump();

		} )().catch( ( err ) => {

			this.assets = 'failed';
			this._loadP = null;
			console.info( 'TARS voice assets unavailable: ' + ( err && err.message || err ) );
			if ( this.tars ) this.tars.setOffline( true );

		} );
		return this._loadP;

	}

	// every reply and call clip, a few at a time, so E never waits on the network
	async _prefetch() {

		const ids = Object.keys( this.manifest.clips ).filter( ( id ) => /^(e_|s_|call_)/.test( id ) );
		for ( let i = 0; i < ids.length; i += 4 ) {

			await Promise.all( ids.slice( i, i + 4 ).map( ( id ) => this._clip( id ).catch( () => null ) ) );
			await delay( 40 );

		}

	}

	_clip( id ) {

		if ( this.clips.has( id ) ) return Promise.resolve( this.clips.get( id ) );
		if ( this.clipLoads.has( id ) ) return this.clipLoads.get( id );
		const c = this.manifest && this.manifest.clips[ id ];
		if ( ! c ) return Promise.reject( new Error( 'no clip ' + id ) );
		const p = ( async () => {

			let last = null;
			for ( const ext of [ this.ext, this.ext === 'webm' ? 'm4a' : 'webm' ] ) {

				try {

					const r = await this.fetch( this.base + 'tars/' + c.files[ ext ] );
					if ( ! r.ok ) throw new Error( c.files[ ext ] + ' ' + r.status );
					const buf = await new ( window.OfflineAudioContext || window.webkitOfflineAudioContext )( 1, 1, 48000 ).decodeAudioData( await r.arrayBuffer() );
					this.ext = ext;
					this.clips.set( id, buf );
					return buf;

				} catch ( e ) { last = e; }

			}

			throw last;

		} )();
		this.clipLoads.set( id, p );
		p.catch( () => this.clipLoads.delete( id ) );
		return p;

	}

	// ---- saying things ----------------------------------------------------------------------------------

	// first cockpit entry: load the assets and greet once
	enter() {

		this.preload();
		if ( this.greeted ) return;
		this.greeted = true;
		this.say( L.TARS_GREETING );

	}

	// the pre-rendered reply to E ( or a tap on his body ). Returns the line, or null when nothing was queued.
	click() {

		if ( this.loading ) return null; // the pill reads Loading and E does nothing
		this._unlock(); // inside the gesture: resume the context now
		if ( this.assets === 'failed' ) {

			if ( this.tars ) this.tars.setOffline( true );
			if ( ! this.retried ) { this.retried = true; this.preload().then( () => { if ( this.assets === 'ready' ) this._sayReply(); } ); }
			return null;

		}

		return this._sayReply();

	}

	_sayReply( rnd = Math.random ) {

		const r = rnd();
		let line;
		if ( r < 0.15 ) line = L.repoText( Math.floor( rnd() * L.REPO_LINES.length ) );
		else if ( r < 0.22 ) line = L.TARS_SETTINGS_LINES[ Math.floor( rnd() * L.TARS_SETTINGS_LINES.length ) ];
		else line = L.TARS_LINES[ Math.floor( rnd() * L.TARS_LINES.length ) ];
		if ( line === this.lastReply ) line = L.TARS_LINES[ ( L.TARS_LINES.indexOf( line ) + 1 ) % L.TARS_LINES.length ];
		this.lastReply = line;
		if ( this.tars ) this.tars.push( line, 'info' );
		this.say( line );
		return line;

	}

	// a course call: "Course laid in for <name>. Distance <n> gravitational radii." assembled from fragments, else live or text
	sayCourse( name, distance ) {

		const idx = L.repoIndex( name );
		const ids = [ 'course_for', L.repoNameId( idx ) ];
		let text = 'Course laid in for ' + ( idx >= 0 ? L.repoNameShown( idx ) : name ) + '.';
		const num = Number.isFinite( distance ) ? L.numberFragmentIds( distance >= 100 ? Math.round( distance ) : distance ) : null;
		if ( num ) {

			ids.push( 'dist_is', ...num, 'u_radii' );
			text += ' Distance ' + ( distance >= 100 ? Math.round( distance ) : Math.round( distance * 10 ) / 10 ) + ' gravitational radii.';

		}

		const have = idx >= 0 && this.manifest && ids.every( ( id ) => this.manifest.clips[ id ] );
		if ( ! have ) return this.say( 'Course laid in for ' + name + '.' );
		return this._enqueue( { text, ids } );

	}

	// the line for a repository: pre-rendered when the snapshot had it, else built from its name and description
	sayRepo( name, description ) {

		const idx = L.repoIndex( name );
		return this.say( idx >= 0 ? L.repoText( idx ) : L.repoFallback( name, description ) );

	}

	// queue a line: pre-rendered when the text is in the manifest, else live, else text only
	say( text ) {

		const raw = String( text === null || text === undefined ? '' : text ).replace( /\s+/g, ' ' ).trim();
		if ( ! raw ) return false;
		const id = this.textIndex.get( raw );
		return this._enqueue( { text: raw, ids: id ? [ id ] : null } );

	}

	_enqueue( item ) {

		item.t = performance.now();
		this.queue.push( item );
		while ( this.queue.length > MAX_QUEUE ) { this.queue.shift(); this.dropped ++; }
		this._pump();
		return true;

	}

	// ---- playback ---------------------------------------------------------------------------------------

	// inside a gesture: create the context and resume it right away
	_unlock() {

		const a = this.audio;
		if ( ! a ) return;
		try {

			a.prepare();
			if ( a.ctx && a.ctx.state === 'suspended' ) a.ctx.resume().catch( () => {} );
			a.start();

		} catch { /* the next gesture tries again */ }

	}

	async _running() {

		for ( ;; ) {

			const a = this.audio;
			if ( a ) {

				try { a.prepare(); } catch { /* retry */ } // start() belongs to a user gesture ( _unlock )
				const c = a.ctx;
				if ( c && c.state === 'suspended' ) { try { await Promise.race( [ c.resume(), delay( 300 ) ] ); } catch { /* needs a gesture */ } }
				if ( c && c.state === 'running' && a.master ) return c;

			}

			await Promise.race( [ new Promise( ( r ) => this._gestureWaiters.push( r ) ), delay( 1000 ) ] );

		}

	}

	_pump() {

		if ( this.busy || ! this.queue.length || this.loading ) return;
		this.busy = true;
		const item = this.queue.shift();
		if ( ! item.ids ) { const id = this.textIndex.get( item.text ); if ( id ) item.ids = [ id ]; } // queued before the manifest arrived: look it up now
		this._speak( item ).catch( ( e ) => console.info( 'TARS line skipped: ' + ( e && e.message || e ) ) ).then( async () => {

			await delay( GAP_MS );
			this.busy = false;
			if ( ! this.queue.length && this.audio && this.audio.duckMusic ) this.audio.duckMusic( 1, 500 );
			this._pump();

		} );

	}

	// the buffers of a line: pre-rendered clips, or live synthesis, or null ( text only )
	async _buffers( item ) {

		if ( item.ids ) {

			try { return await Promise.all( item.ids.map( ( id ) => this._clip( id ) ) ); } catch { /* fall through to live */ }

		}

		if ( this.live !== 'ready' ) return null;
		const clean = sanitizeForSpeech( L.respell( item.text ) );
		if ( ! clean ) return null;
		const pcm = await this._synthLive( clean );
		if ( ! pcm ) return null;
		const ctx = new ( window.OfflineAudioContext || window.webkitOfflineAudioContext )( 1, 1, 24000 );
		const b = ctx.createBuffer( 1, pcm.pcm.length, pcm.sampleRate );
		b.copyToChannel( pcm.pcm, 0 );
		return [ b ];

	}

	async _speak( item ) {

		const bufs = await this._buffers( item );
		if ( ! bufs ) { this.textOnly ++; if ( this.tars ) this.tars.showText( item.text ); return; }
		const ctx = await this._running();
		const a = this.audio;
		if ( ! this.chain ) {

			this.chain = buildTarsChain( ctx );
			this.chain.output.connect( a.master );
			this.analyser = ctx.createAnalyser();
			this.analyser.fftSize = 512;
			this.chain.output.connect( this.analyser );

		}

		const t0 = ctx.currentTime + START_LEAD;
		let at = t0;
		const sources = [];
		for ( const b of bufs ) {

			const src = ctx.createBufferSource();
			src.buffer = b;
			src.connect( this.chain.input );
			src.start( at );
			sources.push( src );
			at += b.duration + FRAG_GAP;

		}

		const last = sources[ sources.length - 1 ];
		const ended = new Promise( ( r ) => { last.onended = r; } );
		this.current = { sources, t0, end: at };
		a.duckMusic( DUCK_LEVEL, 200 );
		// the audio start event: the first sample is playing once the context clock passes t0
		await new Promise( ( resolve ) => {

			const check = () => { if ( ctx.currentTime >= t0 || ctx.state !== 'running' ) { resolve(); return true; } return false; };
			if ( check() ) return;
			const iv = setInterval( () => { if ( check() ) clearInterval( iv ); }, 5 );

		} );
		this._audioStart( item, at - t0 - FRAG_GAP, this._playedAt( ctx, t0 ) );
		await Promise.race( [ ended, delay( ( at - ctx.currentTime ) * 1000 + 600 ) ] );
		this.current = null;
		this._audioEnd();

	}

	// the page clock time at which context time t0 sounded: exact even when a busy main thread noticed it late
	_playedAt( ctx, t0 ) {

		try { const o = ctx.getOutputTimestamp(); if ( o && o.performanceTime > 0 ) return Math.min( performance.now(), o.performanceTime + ( t0 - o.contextTime ) * 1000 ); } catch { /* not supported */ }
		return performance.now();

	}

	_audioStart( item, dur, playedAt = performance.now() ) {

		this.started ++;
		this.spoken ++;
		this.lastStartMs = playedAt;
		this.speaking = true;
		if ( this.tars ) this.tars.beginSpeech( item.text, dur );
		this._levelLoop();
		if ( this.onAudioStart ) { try { this.onAudioStart( item ); } catch { /* a hook must not break playback */ } }

	}

	_audioEnd() {

		this.speaking = false;
		if ( this.tars ) this.tars.endSpeech();

	}

	_levelLoop() {

		if ( this._rafId || typeof requestAnimationFrame !== 'function' ) return;
		const step = () => {

			this._rafId = 0;
			if ( ! this.speaking ) { if ( this.tars ) this.tars.setLevel( 0 ); return; }
			const an = this.analyser;
			if ( an ) {

				if ( ! this._lvl ) this._lvl = new Float32Array( an.fftSize );
				an.getFloatTimeDomainData( this._lvl );
				let s = 0;
				for ( let i = 0; i < this._lvl.length; i ++ ) s += this._lvl[ i ] * this._lvl[ i ];
				if ( this.tars ) this.tars.setLevel( Math.min( 1, Math.sqrt( s / this._lvl.length ) * 4 ) );

			}

			this._rafId = requestAnimationFrame( step );

		};

		this._rafId = requestAnimationFrame( step );

	}

	// ---- the live voice ( only for text that is not in the manifest ) --------------------------------------

	// called at page idle, after the first frame
	warmLive() {

		if ( this.live !== 'idle' ) return;
		this.live = 'loading';
		try {

			this.worker = this.makeWorker();
			this.worker.onmessage = ( e ) => this._onWorker( e.data || {} );
			this.worker.onerror = () => this._liveFail( 'worker error' );
			this.worker.postMessage( { type: 'load', base: this.base } );

		} catch ( err ) { this._liveFail( String( err && err.message || err ) ); }

	}

	_onWorker( m ) {

		if ( m.type === 'ready' ) this.live = 'ready';
		else if ( m.type === 'error' ) this._liveFail( m.message );
		else if ( m.type === 'audio' || m.type === 'failed' ) {

			const p = this._livePending.get( m.id );
			if ( p ) { this._livePending.delete( m.id ); p( m.type === 'audio' ? { pcm: m.pcm, sampleRate: m.sampleRate } : null ); }

		}

	}

	_liveFail( message ) {

		this.live = 'failed';
		for ( const p of this._livePending.values() ) p( null );
		this._livePending.clear();
		try { if ( this.worker ) this.worker.terminate(); } catch { /* gone */ }
		this.worker = null;
		console.info( 'TARS live voice unavailable, new lines stay text: ' + message );

	}

	_synthLive( text ) {

		return new Promise( ( resolve ) => {

			const id = this._liveId ++;
			this._livePending.set( id, resolve );
			this.worker.postMessage( { type: 'speak', id, text } );

		} );

	}

	dispose() {

		this.queue.length = 0;
		try { if ( this.worker ) this.worker.terminate(); } catch { /* gone */ }
		this.worker = null;
		if ( this._wakeOff ) this._wakeOff();
		if ( this.current ) for ( const s of this.current.sources ) { try { s.stop(); } catch { /* ended */ } }
		this.current = null;
		if ( this.chain ) { for ( const n of this.chain.nodes ) { try { n.disconnect(); } catch { /* already */ } } this.chain = null; }
		if ( this.audio && this.audio.duckMusic ) this.audio.duckMusic( 1, 1 );
		this._audioEnd();
		this.assets = 'failed';

	}

}
