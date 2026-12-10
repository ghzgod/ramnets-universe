// Ship sound: creaks under tidal stress and a cinematic engine thrust, plus music ( no constant rumble or drone ).
// The default is a six-piece lo-fi playlist ( Chill Astronaut's covers of the Interstellar score: Day One, Stay, Mountains, No Time for Caution, Detach, Cornfield Chase ),
// looping; three hosted CC BY files ( Kevin MacLeod ) follow as extra picks and are the fallback when every lo-fi track fails. Everything plays through one
// HTMLAudioElement ( preload none, no bytes fetched until a track plays ). Each lo-fi track ships twice, Opus WebM and AAC M4A, and one probe per browser picks the format.
// The audio graph is built lazily on the first user gesture (start()).

function musicUrl( file ) {

	return typeof document !== 'undefined' ? new URL( 'music/' + file, document.baseURI ).href : './music/' + file;

}

// The format this browser plays: Opus WebM when canPlayType says probably or maybe, otherwise AAC M4A. Probed once, no bytes fetched.
let lofiExt = null;

export function pickFormat( probe ) {

	let ok = false;

	try {

		const el = probe || ( typeof Audio !== 'undefined' ? new Audio() : null );
		const r = el ? el.canPlayType( 'audio/webm; codecs="opus"' ) : '';
		ok = r === 'probably' || r === 'maybe';

	} catch { /* no audio element: the m4a */ }

	return ok ? 'webm' : 'm4a';

}

// forget the probed format ( tests )
export function resetFormat() {

	lofiExt = null;

}

function lofi( label, slug ) {

	return {
		label, slug, artist: 'Chill Astronaut', kind: 'lofi',
		get url() {

			if ( ! lofiExt ) lofiExt = pickFormat();
			return musicUrl( 'lofi/' + slug + '.' + lofiExt );

		}
	};

}

// Ordered: the lo-fi playlist ( the default loop, TRACKS.main first ), then the hosted CC BY extras. Credits: CREDITS.md.
export const TRACKS = {
	day_one: lofi( 'Day One', 'day_one' ),
	stay: lofi( 'Stay', 'stay' ),
	mountains: lofi( 'Mountains', 'mountains' ),
	no_time_for_caution: lofi( 'No Time for Caution', 'no_time_for_caution' ),
	detach: lofi( 'Detach', 'detach' ),
	cornfield_chase: lofi( 'Cornfield Chase', 'cornfield_chase' ),
	immersed: { label: 'Immersed', url: musicUrl( 'immersed.mp3' ), kind: 'file' },
	mirage: { label: 'Mirage', url: musicUrl( 'mirage.mp3' ), kind: 'file' },
	eternal_hope: { label: 'Eternal Hope', url: musicUrl( 'eternal_hope.mp3' ), kind: 'file' }
};

// Aliases for older callers ( TRACKS.main is the default track ); hidden from enumeration.
for ( const [ alias, key ] of [ [ 'main', 'day_one' ] ] ) {

	Object.defineProperty( TRACKS, alias, { value: TRACKS[ key ], enumerable: false } );

}

const LOFI_TRACKS = Object.values( TRACKS ).filter( ( t ) => t.kind === 'lofi' ); // the default playlist, in order
const FILE_TRACKS = Object.values( TRACKS ).filter( ( t ) => t.kind === 'file' );

function asTrack( t ) {

	if ( t && typeof t === 'object' && t.url ) return t;
	const url = String( t );
	return Object.values( TRACKS ).find( ( x ) => x.url === url ) || { label: url, url, kind: 'file' };

}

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

		this._musicPlaying = false;
		this._musicWanted = false;
		this._musicVolume = 0.5;
		this._duck = 1; // 0..1 multiplier on the music while Mars speaks
		this._duckTimer = null;
		this._track = TRACKS.main;
		this._trackUrl = TRACKS.main.url;
		this._el = null;
		this._parent = null;
		this._errorCbs = [];
		this._errorFired = false;
		this._failed = new Set();
		this._trackCbs = [];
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

	// Music: one HTMLAudioElement, created and given a src only when music plays ( preload none ), released on a switch.
	// The lo-fi tracks are the default loop; the hosted CC BY files are extras and the fallback.

	// a track that cannot play ( removed, a file that 404s ) is skipped: the next untried track of its own list plays ( wrapping
	// round ), and the hosted files only take over when every lo-fi track has failed; the error shows when none plays
	_trackFailed() {

		if ( this._disposed ) return;
		// canPlayType can say maybe for WebM Opus and still fail to play ( Safari, iOS ): retry the same track once as M4A
		if ( this._track.kind === 'lofi' && lofiExt === 'webm' && this._track.url.endsWith( '.webm' ) ) {

			lofiExt = 'm4a';
			this._switch( this._track );
			return;

		}

		this._failed.add( this._track.url );
		const own = this._track.kind === 'lofi' ? LOFI_TRACKS : FILE_TRACKS;
		const i = own.findIndex( ( t ) => t.url === this._track.url );
		const after = i < 0 ? own : [ ...own.slice( i + 1 ), ...own.slice( 0, i ) ];
		const next = [ ...after, ...LOFI_TRACKS, ...FILE_TRACKS ].find( ( t ) => ! this._failed.has( t.url ) );
		if ( next ) this._switch( next );
		else this._fireError( 'no track plays' );

	}

	// the end of a track: the next one in its own list ( the lo-fi playlist or the hosted files ), wrapping round
	_advance() {

		if ( ! this._musicWanted ) return;
		const list = ( this._track.kind === 'lofi' ? LOFI_TRACKS : FILE_TRACKS ).filter( ( t ) => ! this._failed.has( t.url ) || t.url === this._track.url );
		if ( ! list.length ) return;
		const i = list.findIndex( ( t ) => t.url === this._track.url );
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
			el.onerror = () => { if ( this._el === el ) this._trackFailed(); };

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

		this._releaseEl();
		if ( this._musicWanted ) this._playFile();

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

	}

	playMusic() {

		this._musicWanted = true;

		this._playFile();

		// Optimistic state so the UI follows the click; the element events correct it.
		this._musicPlaying = true;
		this._apply( false );

	}

	pauseMusic() {

		this._musicWanted = false;
		if ( this._el ) this._el.pause();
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
		this._releaseEl();
		this._musicPlaying = false;
		if ( this.ctx && typeof this.ctx.close === 'function' ) this.ctx.close().catch( () => {} );
		this.ctx = null;
		this._started = false;

	}

}
