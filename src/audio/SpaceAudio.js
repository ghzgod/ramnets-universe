// Ship sound: a synthesized hull rumble, ambient bed, creaks and thrust, plus a SoundCloud widget for
// the lo-fi theme. The audio graph is built lazily on the first user gesture (start()).

export const TRACKS = {
	main: 'https://soundcloud.com/chillastronaut/interstellar-main-theme-lofi-version',
	alt1: 'https://soundcloud.com/keirmcglashen/lofi-interstellar',
	alt2: 'https://soundcloud.com/joonglemusic/interstellarstay'
};

const WIDGET_API = 'https://w.soundcloud.com/player/api.js';
const EPS = 0.01;

function noiseBuffer( ctx, seconds, brown ) {

	const n = Math.floor( ctx.sampleRate * seconds );
	const buf = ctx.createBuffer( 1, n, ctx.sampleRate );
	const d = buf.getChannelData( 0 );
	let last = 0;

	for ( let i = 0; i < n; i ++ ) {

		const w = Math.random() * 2 - 1;

		if ( brown ) {

			last = ( last + 0.02 * w ) / 1.02;
			d[ i ] = last * 3.5;

		} else d[ i ] = w;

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
		this._timers = [];
		this._nodes = [];
		this._creakTimer = null;
		this._driftTimer = null;

		this._iframe = null;
		this._widget = null;
		this._widgetReady = false;
		this._musicPlaying = false;
		this._musicWanted = false;
		this._musicVolume = 0.5;
		this._trackUrl = TRACKS.main;
		this._errorCbs = [];
		this._errorFired = false;
		this._failed = new Set();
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

		// (a) hull rumble: brown noise through a lowpass, plus a sub sine with slow drift.
		const brown = ctx.createBufferSource();
		brown.buffer = noiseBuffer( ctx, 6, true );
		brown.loop = true;
		this._rumbleLp = ctx.createBiquadFilter();
		this._rumbleLp.type = 'lowpass';
		this._rumbleLp.frequency.value = 80;
		this._rumbleLp.Q.value = 0.7;
		this._rumbleGain = ctx.createGain();
		this._rumbleGain.gain.value = 0.5;
		brown.connect( this._rumbleLp ).connect( this._rumbleGain ).connect( comp );

		this._sub = ctx.createOscillator();
		this._sub.type = 'sine';
		this._sub.frequency.value = 36;
		this._subGain = ctx.createGain();
		this._subGain.gain.value = 0.22;
		this._sub.connect( this._subGain ).connect( comp );

		// (b) ambient bed: two detuned low triangles through a slowly sweeping lowpass.
		this._bedGain = ctx.createGain();
		this._bedGain.gain.value = 0.05;
		this._bedLp = ctx.createBiquadFilter();
		this._bedLp.type = 'lowpass';
		this._bedLp.frequency.value = 300;
		this._bedLp.Q.value = 2;
		this._bedA = ctx.createOscillator();
		this._bedB = ctx.createOscillator();
		this._bedA.type = this._bedB.type = 'triangle';
		this._bedA.frequency.value = 55;
		this._bedB.frequency.value = 55.7;
		this._bedA.connect( this._bedLp );
		this._bedB.connect( this._bedLp );
		this._bedLp.connect( this._bedGain ).connect( comp );

		const lfo = ctx.createOscillator();
		lfo.frequency.value = 0.045;
		const lfoGain = ctx.createGain();
		lfoGain.gain.value = 140;
		lfo.connect( lfoGain ).connect( this._bedLp.frequency );

		// (c) creaks reuse one white noise buffer; (d) thrust is band-passed noise.
		this._white = noiseBuffer( ctx, 2, false );
		const thrustSrc = ctx.createBufferSource();
		thrustSrc.buffer = this._white;
		thrustSrc.loop = true;
		const thrustBp = ctx.createBiquadFilter();
		thrustBp.type = 'bandpass';
		thrustBp.frequency.value = 420;
		thrustBp.Q.value = 0.8;
		this._thrustBp = thrustBp;
		this._thrustGain = ctx.createGain();
		this._thrustGain.gain.value = 0;
		thrustSrc.connect( thrustBp ).connect( this._thrustGain ).connect( comp );

		this._nodes = [ brown, this._sub, this._bedA, this._bedB, lfo, thrustSrc ];
		for ( const n of this._nodes ) n.start( t );

		this._scheduleDrift();
		this._scheduleCreak();
		this._apply( true );

	}

	_scheduleDrift() {

		const tick = () => {

			if ( ! this.ctx || this._disposed ) return;
			const s = this._state;
			const base = s.inside ? 36 - 8 : 36;
			const f = base + ( Math.random() * 4 - 1 );
			this._sub.frequency.setTargetAtTime( f, this.ctx.currentTime, 2.5 );
			this._driftTimer = setTimeout( tick, 3000 + Math.random() * 4000 );

		};

		this._driftTimer = setTimeout( tick, 2000 );

	}

	_scheduleCreak() {

		const next = () => {

			if ( this._disposed ) return;
			const k = this._state.stress;
			const wait = ( 9 + Math.random() * 16 ) * ( 1 - 0.6 * k ) * 1000;
			this._creakTimer = setTimeout( () => {

				this._creak();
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
		const { proximity: p, thrust, stress, inside } = this._state;
		const duck = this._musicPlaying ? 0.7 : 1;
		const inn = inside ? 1 : 0;

		this._set( 'rg', this._rumbleGain.gain, ( 0.35 + 0.65 * p ) * duck * ( 1 - 0.3 * inn ), 0.4 );
		this._set( 'rf', this._rumbleLp.frequency, ( 80 - 38 * p ) * ( 1 - 0.25 * inn ), 0.5 );
		this._set( 'sg', this._subGain.gain, ( 0.18 + 0.2 * p + 0.15 * stress ) * ( 1 + 0.4 * inn ), 0.5 );
		this._set( 'bg', this._bedGain.gain, 0.05 * ( 1 - inn ) * duck, inside ? 4 : 1.5 );
		this._set( 'bd', this._bedA.detune, - 700 * inn, 6 );
		this._set( 'bd2', this._bedB.detune, - 700 * inn, 6 );
		this._set( 'tg', this._thrustGain.gain, 0.22 * thrust * thrust, 0.12 );
		this._set( 'tf', this._thrustBp.frequency, 320 + 520 * thrust, 0.15 );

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

	// Music: SoundCloud widget iframe, controlled through the Widget API.

	mountMusic( parentEl ) {

		if ( this._iframe ) return this._iframe;
		const f = document.createElement( 'iframe' );
		f.title = 'Music player';
		f.allow = 'autoplay; encrypted-media'; // the widget streams protected HLS: without encrypted-media the browser refuses it and the widget errors
		f.setAttribute( 'scrolling', 'no' );
		f.setAttribute( 'frameborder', 'no' );
		f.src = widgetUrl( this._trackUrl );
		if ( parentEl ) parentEl.appendChild( f );
		this._iframe = f;
		return f;

	}

	_bindWidget() {

		if ( this._widget || ! this._iframe ) return Promise.resolve();

		return loadWidgetApi().then( () => {

			if ( this._disposed || this._widget ) return;
			const w = window.SC.Widget( this._iframe );
			this._widget = w;
			const E = window.SC.Widget.Events;
			w.bind( E.READY, () => {

				this._widgetReady = true;
				this._syncMusicVolume();
				if ( this._musicWanted ) w.play();

			} );
			w.bind( E.PLAY, () => { this._musicPlaying = true; this._apply( false ); } );
			w.bind( E.PAUSE, () => { this._musicPlaying = false; this._apply( false ); } );
			w.bind( E.FINISH, () => { this._musicPlaying = false; this._apply( false ); } );
			w.bind( E.ERROR, () => this._trackFailed() );

		} ).catch( ( e ) => this._fireError( e && e.message ) );

	}

	// a track that cannot play ( region, removed, a protected stream the browser refuses ) moves on to the next
	// track not yet tried; the error shows only when every track has failed
	_trackFailed() {

		this._failed.add( this._trackUrl );
		const next = Object.values( TRACKS ).find( ( u ) => ! this._failed.has( u ) );
		if ( next ) this.setTrack( next );
		else this._fireError( 'no track plays' );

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

	onMusicError( cb ) {

		if ( typeof cb !== 'function' ) return;
		this._errorCbs.push( cb );
		if ( this._errorFired ) cb( 'music unavailable' );

	}

	_syncMusicVolume() {

		if ( this._widget && this._widgetReady ) this._widget.setVolume( this._muted ? 0 : Math.round( this._musicVolume * 100 ) );

	}

	playMusic() {

		this._musicWanted = true;
		if ( ! this._iframe ) return;

		if ( this._widget && this._widgetReady ) this._widget.play();
		else this._bindWidget();

		// Optimistic state so duck and UI follow the click; the widget events correct it.
		this._musicPlaying = true;
		this._apply( false );

	}

	pauseMusic() {

		this._musicWanted = false;
		if ( this._widget && this._widgetReady ) this._widget.pause();
		this._musicPlaying = false;
		this._apply( false );

	}

	setMusicVolume( v ) {

		this._musicVolume = Math.min( 1, Math.max( 0, Number( v ) || 0 ) );
		this._syncMusicVolume();

	}

	setTrack( url ) {

		url = String( url );
		// the iframe already holds this track before the widget binds: reloading it would race the binding
		if ( url === this._trackUrl && ! this._widget ) return;
		this._trackUrl = url;
		this._widgetReady = false;
		if ( ! this._iframe ) return;

		if ( this._widget ) {

			this._widget.load( this._trackUrl, {
				auto_play: this._musicWanted, buying: false, sharing: false, download: false, show_artwork: false,
				show_comments: false, show_playcount: false, show_user: false, visual: false,
				callback: () => { this._widgetReady = true; this._syncMusicVolume(); }
			} );

		} else this._iframe.src = widgetUrl( this._trackUrl );

	}

	dispose() {

		this._disposed = true;
		clearTimeout( this._creakTimer );
		clearTimeout( this._driftTimer );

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

		if ( this._iframe && this._iframe.parentNode ) this._iframe.parentNode.removeChild( this._iframe );
		this._iframe = this._widget = null;
		this._musicPlaying = false;
		if ( this.ctx ) this.ctx.close().catch( () => {} );
		this.ctx = null;
		this._started = false;

	}

}
