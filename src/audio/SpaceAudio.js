// Ship sound: creaks under tidal stress and a cinematic engine thrust, plus music ( no constant rumble or drone ).
// The default is a four-piece SoundCloud playlist of the film score ( main theme, Cornfield Chase, No Time for Caution, Day One ), looping; hosted CC BY files play through
// an HTMLAudioElement ( no bytes fetched until one plays ) and are the fallback when SoundCloud cannot play. The audio graph is built lazily on the first user gesture (start()).

function musicUrl( file ) {

	return typeof document !== 'undefined' ? new URL( 'music/' + file, document.baseURI ).href : './music/' + file;

}

// Ordered: hosted files first ( the fallback order ), then SoundCloud. The default is TRACKS.main. Credits: CREDITS.md.
export const TRACKS = {
	immersed: { label: 'Immersed', url: musicUrl( 'immersed.mp3' ), kind: 'file' },
	mirage: { label: 'Mirage', url: musicUrl( 'mirage.mp3' ), kind: 'file' },
	eternal_hope: { label: 'Eternal Hope', url: musicUrl( 'eternal_hope.mp3' ), kind: 'file' },
	sc_main: { label: 'Interstellar Main Theme', url: 'https://soundcloud.com/alexandr-kovalev/interstellar-ost-0-main-theme', kind: 'soundcloud' },
	sc_cornfield: { label: 'Cornfield Chase', url: 'https://soundcloud.com/hans-zimmer-official/cornfield-chase', kind: 'soundcloud' },
	sc_caution: { label: 'No Time for Caution', url: 'https://soundcloud.com/hans-zimmer-official/no-time-for-caution', kind: 'soundcloud' },
	sc_dayone: { label: 'Day One', url: 'https://soundcloud.com/hans-zimmer-official/day-one', kind: 'soundcloud' }
};

// Aliases for older callers ( TRACKS.main is the default track ); hidden from enumeration.
for ( const [ alias, key ] of [ [ 'main', 'sc_main' ] ] ) {

	Object.defineProperty( TRACKS, alias, { value: TRACKS[ key ], enumerable: false } );

}

const FILE_TRACKS = Object.values( TRACKS ).filter( ( t ) => t.kind === 'file' );
const SC_TRACKS = Object.values( TRACKS ).filter( ( t ) => t.kind === 'soundcloud' ); // the default playlist, in order

function asTrack( t ) {

	if ( t && typeof t === 'object' && t.url ) return t;
	const url = String( t );
	return Object.values( TRACKS ).find( ( x ) => x.url === url ) || { label: url, url, kind: /^https?:\/\/(w\.)?soundcloud\.com\//.test( url ) ? 'soundcloud' : 'file' };

}

const WIDGET_API = 'https://w.soundcloud.com/player/api.js';
const EPS = 0.01;
const CREAK_MIN_STRESS = 0.02; // below this tide stress the hull is silent
const BODY_GAIN = 0.9;
const SUB_GAIN = 0.45;
const ROAR_GAIN = 0.4;
const AB_GAIN = 0.3;
const CRACK_GAIN = 0.35;

function noiseBuffer( ctx, seconds, brown, pink ) {

	const n = Math.floor( ctx.sampleRate * seconds );
	const buf = ctx.createBuffer( 1, n, ctx.sampleRate );
	const d = buf.getChannelData( 0 );
	let last = 0;
	let b0 = 0, b1 = 0, b2 = 0;

	for ( let i = 0; i < n; i ++ ) {

		const w = Math.random() * 2 - 1;

		if ( pink ) {

			// three-pole pink approximation ( -3 dB per octave )
			b0 = 0.99765 * b0 + w * 0.0990460;
			b1 = 0.96300 * b1 + w * 0.2965164;
			b2 = 0.57000 * b2 + w * 1.0526913;
			d[ i ] = ( b0 + b1 + b2 + w * 0.1848 ) * 0.25;

		} else if ( brown ) {

			last = ( last + 0.02 * w ) / 1.02;
			d[ i ] = last * 3.5;

		} else d[ i ] = w;

	}

	return buf;

}

function crackleBuffer( ctx, seconds ) {

	const n = Math.floor( ctx.sampleRate * seconds );
	const buf = ctx.createBuffer( 1, n, ctx.sampleRate );
	const d = buf.getChannelData( 0 );
	let i = 0;

	// bursts about 2 to 9 ms with an exponential decay, 7 to 25 ms apart on average 11 per second at rate 1
	while ( i < n ) {

		i += Math.floor( ctx.sampleRate * ( 0.02 + Math.random() * 0.14 ) );
		const len = Math.floor( ctx.sampleRate * ( 0.002 + Math.random() * 0.007 ) );
		const amp = 0.3 + Math.random() * 0.7;

		for ( let k = 0; k < len && i + k < n; k ++ ) d[ i + k ] = ( Math.random() * 2 - 1 ) * amp * Math.exp( - 5 * k / len );

		i += len;

	}

	return buf;

}

function widgetUrl( trackUrl ) {

	return 'https://w.soundcloud.com/player/?url=' + encodeURIComponent( trackUrl )
		+ '&auto_play=false&buying=false&sharing=false&download=false&show_artwork=false'
		+ '&show_comments=false&show_playcount=false&show_user=false&visual=false';

}

let apiPromise = null;

function loadWidgetApi() {

	if ( typeof window !== 'undefined' && window.SC && window.SC.Widget ) return Promise.resolve();
	if ( apiPromise ) return apiPromise;

	apiPromise = new Promise( ( resolve, reject ) => {

		const s = document.createElement( 'script' );
		s.src = WIDGET_API;
		s.async = true;
		s.onload = () => ( window.SC && window.SC.Widget ? resolve() : reject( new Error( 'widget api missing' ) ) );
		s.onerror = () => reject( new Error( 'widget api blocked' ) );
		document.head.appendChild( s );

	} );

	apiPromise.catch( () => { apiPromise = null; } );
	return apiPromise;

}

export class SpaceAudio {

	constructor() {

		this.ctx = null;
		this.master = null;
		this.analyser = null;
		this._started = false;
		this._muted = false;
		this._volume = 0.8;
		this._state = { proximity: 0, thrust: 0, stress: 0, inside: false };
		this._applied = {};
		this._thrPrev = 0;
		this._timers = [];
		this._nodes = [];
		this._creakTimer = null;

		this._iframe = null;
		this._widget = null;
		this._widgetReady = false;
		this._musicPlaying = false;
		this._musicWanted = false;
		this._musicVolume = 0.5;
		this._duck = 1; // 0..1 multiplier on the music while Mars speaks
		this._duckTimer = null;
		this._track = TRACKS.main;
		this._trackUrl = TRACKS.main.url;
		this._iframeUrl = null;
		this._el = null;
		this._parent = null;
		this._errorCbs = [];
		this._errorFired = false;
		this._failed = new Set();
		this._trackCbs = [];
		this._widgetUrl = null; // the url the widget has loaded
		this._disposed = false;

	}

	get started() {

		return this._started;

	}

	get muted() {

		return this._muted;

	}

	get musicPlaying() {

		return this._musicPlaying;

	}

	// Creating the AudioContext opens the audio device, which blocks the main thread for a few hundred ms on some
	// systems. prepare() does that ahead of time ( the context waits suspended, which needs no gesture ), so the first
	// gesture only has to resume it.
	prepare() {

		if ( this._disposed || this.ctx ) return;
		const AC = window.AudioContext || window.webkitAudioContext;
		if ( ! AC ) return;
		this.ctx = new AC();
		this._build();

	}

	async start() {

		if ( this._disposed ) return;

		if ( ! this._started ) {

			this.prepare();
			if ( ! this.ctx ) return;
			this._started = true;

		}

		if ( this.ctx.state === 'suspended' ) {

			try {

				await this.ctx.resume();

			} catch { /* stays suspended until the next gesture */ }

		}

	}

	_build() {

		const ctx = this.ctx;
		const t = ctx.currentTime;

		const comp = ctx.createDynamicsCompressor();
		comp.threshold.value = - 18;
		comp.ratio.value = 4;
		comp.attack.value = 0.02;
		comp.release.value = 0.3;

		this.master = ctx.createGain();
		this.master.gain.value = this._muted ? 0 : this._volume;
		this.analyser = ctx.createAnalyser();
		this.analyser.fftSize = 1024;

		comp.connect( this.master );
		this.master.connect( this.analyser );
		this.master.connect( ctx.destination );
		this._comp = comp;

		// (a) creaks reuse one white noise buffer.
		this._white = noiseBuffer( ctx, 2, false );

		// (b) thrust: a cinematic engine. Body ( brown noise, low-passed, saturated ), sub ( two detuned sines ),
		// a roar band that flutters like turbulence, and above 0.8 an afterburner hiss with crackle. One bus.
		const bus = ctx.createGain();
		bus.connect( comp );
		this._thrustBus = bus;

		const sat = ctx.createWaveShaper();
		const curve = new Float32Array( 1024 );
		for ( let i = 0; i < curve.length; i ++ ) {

			const x = ( i / ( curve.length - 1 ) ) * 2 - 1;
			curve[ i ] = Math.tanh( 2.2 * x ) / 2.2; // unity gain for small signals, soft ceiling at 0.45
		}
		sat.curve = curve;
		sat.oversample = '2x';
		sat.connect( bus );

		const brown = ctx.createBufferSource();
		brown.buffer = noiseBuffer( ctx, 6, true );
		brown.loop = true;
		this._bodyLp = ctx.createBiquadFilter();
		this._bodyLp.type = 'lowpass';
		this._bodyLp.frequency.value = 60;
		this._bodyLp.Q.value = 0.8;
		this._bodyGain = ctx.createGain();
		this._bodyGain.gain.value = 0;
		brown.connect( this._bodyLp ).connect( this._bodyGain ).connect( sat );

		const subA = ctx.createOscillator();
		const subB = ctx.createOscillator();
		subA.frequency.value = 38;
		subB.frequency.value = 41;
		const subLp = ctx.createBiquadFilter();
		subLp.type = 'lowpass';
		subLp.frequency.value = 120;
		this._subThrustGain = ctx.createGain();
		this._subThrustGain.gain.value = 0;
		subA.connect( subLp );
		subB.connect( subLp );
		subLp.connect( this._subThrustGain ).connect( sat );

		const pink = ctx.createBufferSource();
		pink.buffer = noiseBuffer( ctx, 4, false, true );
		pink.loop = true;

		// turbulence: band-passed noise ( about 6 to 14 Hz ) modulates the roar band
		const lfoSrc = ctx.createBufferSource();
		lfoSrc.buffer = this._white;
		lfoSrc.loop = true;
		const lfoBp = ctx.createBiquadFilter();
		lfoBp.type = 'bandpass';
		lfoBp.frequency.value = 10;
		lfoBp.Q.value = 1;
		const lfoDepth = ctx.createGain();
		lfoDepth.gain.value = 22;
		const flutter = ctx.createGain();
		flutter.gain.value = 0.7;
		lfoSrc.connect( lfoBp ).connect( lfoDepth ).connect( flutter.gain );

		this._roarBp = ctx.createBiquadFilter();
		this._roarBp.type = 'bandpass';
		this._roarBp.frequency.value = 240;
		this._roarBp.Q.value = 0.6;
		this._roarGain = ctx.createGain();
		this._roarGain.gain.value = 0;
		pink.connect( this._roarBp ).connect( flutter ).connect( this._roarGain ).connect( bus );

		const abBp = ctx.createBiquadFilter();
		abBp.type = 'bandpass';
		abBp.frequency.value = 1500;
		abBp.Q.value = 0.5;
		const abLp = ctx.createBiquadFilter();
		abLp.type = 'lowpass';
		abLp.frequency.value = 2500;
		this._abGain = ctx.createGain();
		this._abGain.gain.value = 0;
		pink.connect( abBp ).connect( abLp ).connect( this._abGain ).connect( bus );

		// sparse crackle: a looped buffer of short noise bursts, density scaled through playbackRate
		const crackle = ctx.createBufferSource();
		crackle.buffer = crackleBuffer( ctx, 3 );
		crackle.loop = true;
		crackle.playbackRate.value = 0.7;
		const crackBp = ctx.createBiquadFilter();
		crackBp.type = 'bandpass';
		crackBp.frequency.value = 2200;
		crackBp.Q.value = 0.6;
		this._crackGain = ctx.createGain();
		this._crackGain.gain.value = 0;
		crackle.connect( crackBp ).connect( this._crackGain ).connect( bus );
		this._crackle = crackle;

		this._nodes = [ brown, subA, subB, pink, lfoSrc, crackle ];
		for ( const n of this._nodes ) n.start( t, n === lfoSrc ? 0.37 : 0 );

		this._scheduleCreak();
		this._apply( true );

	}

	_scheduleCreak() {

		const next = () => {

			if ( this._disposed ) return;
			const k = this._state.stress;
			const wait = ( 9 + Math.random() * 16 ) * ( 1 - 0.6 * k ) * 1000;
			this._creakTimer = setTimeout( () => {

				// the hull only groans while tide is working it: at rest ( stress ~ 0 ) a random falling groan reads as the
				// ship thrusting down on its own
				if ( this._state.stress >= CREAK_MIN_STRESS ) this._creak();
				next();

			}, wait );

		};

		next();

	}

	_creak() {

		if ( ! this.ctx || this.ctx.state !== 'running' ) return;
		const ctx = this.ctx;
		const t = ctx.currentTime;
		const k = this._state.stress;
		const src = ctx.createBufferSource();
		src.buffer = this._white;
		src.loop = true;
		const bp = ctx.createBiquadFilter();
		bp.type = 'bandpass';
		bp.Q.value = 14 + Math.random() * 10;
		const f0 = 120 + Math.random() * 260;
		bp.frequency.setValueAtTime( f0, t );
		bp.frequency.exponentialRampToValueAtTime( f0 * ( 0.55 + Math.random() * 0.4 ), t + 0.5 );
		const g = ctx.createGain();
		const dur = 0.25 + Math.random() * 0.45;
		const peak = 0.12 + 0.25 * k;
		g.gain.setValueAtTime( 0, t );
		g.gain.linearRampToValueAtTime( peak, t + 0.04 );
		g.gain.exponentialRampToValueAtTime( 0.0005, t + dur );
		src.connect( bp ).connect( g ).connect( this._comp );
		src.start( t, Math.random() );
		src.stop( t + dur + 0.05 );
		src.onended = () => { src.disconnect(); bp.disconnect(); g.disconnect(); };

	}

	_set( key, param, value, tc ) {

		const prev = this._applied[ key ];
		if ( prev !== undefined && Math.abs( prev - value ) <= EPS ) return;
		this._applied[ key ] = value;
		param.setTargetAtTime( value, this.ctx.currentTime, tc );

	}

	_apply( force ) {

		if ( ! this.ctx ) return;
		if ( force ) this._applied = {};
		const { thrust } = this._state;


		// engine: swell in over about 0.35 s ( tc 0.12 ), tail out over about 0.8 s ( tc 0.27 ), no ramps that can click
		const rising = thrust >= this._thrPrev;
		this._thrPrev = thrust;
		const tg = rising ? 0.12 : 0.27;
		const tf = rising ? 0.12 : 0.3;
		const ab = Math.min( 1, Math.max( 0, ( thrust - 0.8 ) / 0.2 ) );
		const abS = ab * ab * ( 3 - 2 * ab );
		this._set( 'tbg', this._bodyGain.gain, BODY_GAIN * Math.pow( thrust, 1.2 ), tg );
		this._set( 'tbf', this._bodyLp.frequency, thrust < 0.005 ? 60 : 90 + 310 * thrust, tf );
		this._set( 'tsg', this._subThrustGain.gain, SUB_GAIN * Math.pow( thrust, 0.8 ), tg );
		this._set( 'rg2', this._roarGain.gain, ROAR_GAIN * Math.pow( thrust, 1.4 ), tg );
		this._set( 'rf2', this._roarBp.frequency, 240 + 260 * thrust, tf );
		this._set( 'ag', this._abGain.gain, AB_GAIN * abS, tg );
		this._set( 'cg', this._crackGain.gain, CRACK_GAIN * abS, tg );
		this._set( 'cr', this._crackle.playbackRate, 0.7 + 0.9 * abS, tf );

	}

	update( { proximity = 0, thrust = 0, stress = 0, inside = false } = {} ) {

		const c = ( v ) => Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		const s = this._state;
		s.proximity = c( proximity );
		s.thrust = c( thrust );
		s.stress = c( stress );
		s.inside = !! inside;
		this._apply( false );

	}

	setMuted( m ) {

		this._muted = !! m;
		if ( this.master ) this.master.gain.setTargetAtTime( this._muted ? 0 : this._volume, this.ctx.currentTime, 0.05 );
		this._syncMusicVolume();

	}

	setVolume( v ) {

		this._volume = Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		if ( this.master && ! this._muted ) this.master.gain.setTargetAtTime( this._volume, this.ctx.currentTime, 0.05 );

	}

	// Music: hosted files through one HTMLAudioElement ( created and given a src only when music plays, released on a
	// switch ), or a SoundCloud widget iframe controlled through the Widget API. The iframe is created empty and
	// gets a src only when a SoundCloud track is wanted, so no widget bytes load while a hosted track is the choice.

	mountMusic( parentEl ) {

		if ( this._iframe ) return this._iframe;
		const f = document.createElement( 'iframe' );
		f.title = 'Music player';
		f.allow = 'autoplay; encrypted-media'; // the widget streams protected HLS: without encrypted-media the browser refuses it and the widget errors
		f.setAttribute( 'scrolling', 'no' );
		f.setAttribute( 'frameborder', 'no' );
		if ( parentEl ) parentEl.appendChild( f );
		this._iframe = f;
		if ( this._track.kind === 'soundcloud' ) this._scLoad();
		return f;

	}

	_scLoad() {

		if ( ! this._iframe ) return;
		const url = this._track.url;
		this._widgetUrl = url;

		if ( this._widget ) {

			this._widgetReady = false;
			this._widget.load( url, {
				auto_play: this._musicWanted, buying: false, sharing: false, download: false, show_artwork: false,
				show_comments: false, show_playcount: false, show_user: false, visual: false,
				callback: () => { this._widgetReady = true; this._syncMusicVolume(); }
			} );

		} else if ( this._iframeUrl !== url ) {

			this._iframeUrl = url;
			this._iframe.src = widgetUrl( url );

		}

	}

	_bindWidget() {

		if ( this._widget || ! this._iframe ) return Promise.resolve();

		return loadWidgetApi().then( () => {

			if ( this._disposed || this._widget ) return;
			const w = window.SC.Widget( this._iframe );
			this._widget = w;
			const E = window.SC.Widget.Events;
			const sc = () => this._track.kind === 'soundcloud';
			w.bind( E.READY, () => {

				if ( ! sc() ) return;
				this._widgetReady = true;
				this._syncMusicVolume();
				if ( this._musicWanted ) w.play();

			} );
			w.bind( E.PLAY, () => { if ( ! sc() ) return; this._musicPlaying = true; this._apply( false ); } );
			w.bind( E.PAUSE, () => { if ( ! sc() ) return; this._musicPlaying = false; this._apply( false ); } );
			w.bind( E.FINISH, () => { if ( ! sc() ) return; this._musicPlaying = false; this._apply( false ); this._advance(); } );
			w.bind( E.ERROR, () => { if ( sc() ) this._trackFailed(); } );

		} ).catch( () => {

			// the widget script is blocked: every SoundCloud track is out, fall back to a hosted one
			for ( const t of Object.values( TRACKS ) ) if ( t.kind === 'soundcloud' ) this._failed.add( t.url );
			if ( this._track.kind === 'soundcloud' ) this._trackFailed();

		} );

	}

	// a track that cannot play ( blocked, removed, a file that 404s ) is skipped: the next untried track of its own list
	// plays, and the other list only takes over when every track of this one has failed; the error shows when none plays
	_trackFailed() {

		if ( this._disposed ) return;
		this._failed.add( this._track.url );
		const own = this._track.kind === 'soundcloud' ? SC_TRACKS : FILE_TRACKS;
		const next = [ ...own, ...Object.values( TRACKS ) ].find( ( t ) => ! this._failed.has( t.url ) );
		if ( next ) this._switch( next );
		else this._fireError( 'no track plays' );

	}

	// the end of a track: the next one in its own list ( the SoundCloud playlist or the hosted files ), wrapping round
	_advance() {

		if ( ! this._musicWanted ) return;
		const list = ( this._track.kind === 'soundcloud' ? SC_TRACKS : FILE_TRACKS ).filter( ( t ) => ! this._failed.has( t.url ) || t === this._track );
		if ( ! list.length ) return;
		const i = list.indexOf( this._track );
		this._switch( list[ ( i + 1 ) % list.length ] );

	}

	_releaseEl() {

		const el = this._el;
		if ( ! el ) return;
		el.onended = el.onerror = el.onplaying = null;
		try {

			el.pause();
			el.removeAttribute( 'src' );
			el.load(); // drops the connection and the buffered bytes

		} catch { /* ignore */ }

		this._el = null;

	}

	_playFile() {

		const url = this._track.url;
		let el = this._el;

		if ( ! el ) {

			el = this._el = new Audio();
			el.preload = 'none';
			el.onplaying = () => { if ( this._el === el ) { this._musicPlaying = true; this._apply( false ); } };
			el.onended = () => { if ( this._el === el ) { this._musicPlaying = false; this._apply( false ); this._advance(); } };
			el.onerror = () => { if ( this._el === el && this._track.kind === 'file' ) this._trackFailed(); };

		}

		if ( ! el.getAttribute( 'src' ) ) el.src = url;
		this._syncMusicVolume();
		const pr = el.play();
		if ( pr && pr.catch ) {

			pr.catch( ( e ) => {

				if ( this._el !== el ) return;
				if ( e && e.name === 'NotAllowedError' ) { this._musicPlaying = false; this._apply( false ); } // needs a gesture: stays wanted
				else if ( e && e.name !== 'AbortError' ) this._trackFailed();

			} );

		}

	}

	// move to a track now; resumes if music is wanted
	_switch( track ) {

		this._track = track;
		this._trackUrl = track.url;
		for ( const cb of this._trackCbs ) cb( track );
		if ( this._musicWanted ) { this._musicPlaying = true; this._apply( false ); }

		if ( track.kind === 'file' ) {

			if ( this._widget && this._widgetReady ) { try { this._widget.pause(); } catch { /* ignore */ } }
			this._releaseEl();
			if ( this._musicWanted ) this._playFile();

		} else {

			this._releaseEl();
			if ( this._iframe ) {

				this._scLoad();
				if ( this._musicWanted && ! this._widget ) this._bindWidget();

			}

		}

	}

	_fireError( why ) {

		if ( this._errorFired ) return;
		this._errorFired = true;
		this._musicPlaying = false;
		for ( const cb of this._errorCbs ) {

			try {

				cb( why );

			} catch { /* ignore */ }

		}

	}

	// cb( track ) after every change of the playing track: a click, the end of a track, a skip past a failed one
	onTrackChange( cb ) {

		if ( typeof cb === 'function' ) this._trackCbs.push( cb );

	}

	onMusicError( cb ) {

		if ( typeof cb !== 'function' ) return;
		this._errorCbs.push( cb );
		if ( this._errorFired ) cb( 'music unavailable' );

	}

	_syncMusicVolume() {

		const v = this._muted ? 0 : this._musicVolume * this._duck;
		if ( this._el ) this._el.volume = v;
		if ( this._widget && this._widgetReady ) this._widget.setVolume( Math.round( v * 100 ) );

	}

	playMusic() {

		this._musicWanted = true;

		if ( this._track.kind === 'file' ) this._playFile();
		else {

			if ( ! this._iframe ) return;
			if ( this._widget && this._widgetReady && this._widgetUrl === this._track.url ) this._widget.play(); // the loaded track resumes
			else {

				this._scLoad();
				this._bindWidget();

			}

		}

		// Optimistic state so the UI follows the click; the element and widget events correct it.
		this._musicPlaying = true;
		this._apply( false );

	}

	pauseMusic() {

		this._musicWanted = false;
		if ( this._el ) this._el.pause();
		if ( this._widget && this._widgetReady ) this._widget.pause();
		this._musicPlaying = false;
		this._apply( false );

	}

	// music ducks to f ( 0..1 ) over ms, and back with duckMusic( 1 ); the slider and the mute keep working underneath
	duckMusic( f, ms = 250 ) {

		const to = Math.min( 1, Math.max( 0, Number( f ) ) );
		clearInterval( this._duckTimer );
		const from = this._duck, t0 = Date.now();
		this._duckTimer = setInterval( () => {

			const k = Math.min( 1, ( Date.now() - t0 ) / Math.max( 1, ms ) );
			this._duck = from + ( to - from ) * k;
			this._syncMusicVolume();
			if ( k >= 1 ) clearInterval( this._duckTimer );

		}, 30 );

	}

	get musicDuck() {

		return this._duck;

	}

	setMusicVolume( v ) {

		this._musicVolume = Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		this._syncMusicVolume();

	}

	// accepts a TRACKS entry or a url
	setTrack( track ) {

		const t = asTrack( track );
		if ( t.url === this._track.url ) return;
		this._failed.delete( t.url ); // an explicit choice gets another try
		this._switch( t );

	}

	dispose() {

		this._disposed = true;
		clearTimeout( this._creakTimer );
		clearInterval( this._duckTimer );

		for ( const n of this._nodes ) {

			try {

				n.stop();

			} catch { /* already stopped */ }

		}

		this._nodes = [];
		if ( this._widget ) {

			try {

				this._widget.pause();
				this._widget.unbind( window.SC.Widget.Events.PLAY );

			} catch { /* ignore */ }

		}

		this._releaseEl();
		if ( this._iframe && this._iframe.parentNode ) this._iframe.parentNode.removeChild( this._iframe );
		this._iframe = this._widget = null;
		this._musicPlaying = false;
		if ( this.ctx && typeof this.ctx.close === 'function' ) this.ctx.close().catch( () => {} );
		this.ctx = null;
		this._started = false;

	}

}
