// Audio tests. Needs a user gesture: run with node test/audio-run.mjs (it clicks #go).
import { SpaceAudio, TRACKS, pickFormat, resetFormat } from '../src/audio/SpaceAudio.js';

const checks = window.__live = [];
const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail: String( detail ) } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

async function peak( audio ) {

	const buf = new Float32Array( audio.analyser.fftSize );
	let p = 0;
	for ( let i = 0; i < 8; i ++ ) {

		await wait( 40 );
		audio.analyser.getFloatTimeDomainData( buf );
		for ( const v of buf ) p = Math.max( p, Math.abs( v ) );

	}

	return p;

}

async function run() {

	const audio = new SpaceAudio();
	check( 'constructs without a context', ! audio.ctx && ! audio.started );
	const kinds = Object.values( TRACKS ).map( ( t ) => t.kind ).join( ',' );
	check( 'TRACKS ordered: six lo-fi covers then 3 hosted extras', kinds === 'lofi,lofi,lofi,lofi,lofi,lofi,file,file,file' && Object.keys( TRACKS ).join() === 'day_one,stay,mountains,no_time_for_caution,detach,cornfield_chase,immersed,mirage,eternal_hope' && Object.values( TRACKS ).every( ( t ) => t.label && t.url ), kinds );
	{

		// the hull groans only under tide stress: at rest the random creak never fires
		const cr = new SpaceAudio();
		let fired = 0, cb = null;
		cr._creak = () => { fired ++; };
		const realSet = window.setTimeout;
		window.setTimeout = ( f ) => { cb = f; return 1; };
		cr._scheduleCreak();
		cr._state.stress = 0;
		cb();
		cr._state.stress = 0.5;
		cb();
		window.setTimeout = realSet;
		cr.dispose();
		check( 'creak: silent at zero tide stress, sounds under stress', fired === 1, 'fired ' + fired );

	}
	const LOFI = [ 'Day One', 'Stay', 'Mountains', 'No Time for Caution', 'Detach', 'Cornfield Chase' ];
	check( 'default track is Day One, the first lo-fi cover', TRACKS.main === TRACKS.day_one && TRACKS.main.kind === 'lofi' && TRACKS.main.label === 'Day One' && audio._track === TRACKS.main, TRACKS.main.label );
	check( 'lo-fi playlist order and artist', Object.values( TRACKS ).filter( ( t ) => t.kind === 'lofi' ).map( ( t ) => t.label ).join( '|' ) === LOFI.join( '|' ) && Object.values( TRACKS ).filter( ( t ) => t.kind === 'lofi' ).every( ( t ) => t.artist === 'Chill Astronaut' ) );
	{

		// format pick: Opus WebM when canPlayType says probably or maybe, otherwise the m4a; probed once
		const proto = HTMLAudioElement.prototype;
		const real = proto.canPlayType;
		const asked = [];
		const pickWith = ( answer ) => {

			proto.canPlayType = function ( t ) { asked.push( t ); return answer; };
			resetFormat();
			const u = TRACKS.day_one.url;
			const again = TRACKS.stay.url;
			proto.canPlayType = real;
			return [ u, again ];

		};

		const [ pw ] = pickWith( 'probably' );
		const [ mw ] = pickWith( 'maybe' );
		const [ nm, nm2 ] = pickWith( '' );
		resetFormat();
		check( 'format pick: probably and maybe choose the Opus webm, empty chooses the m4a', /lofi\/day_one\.webm$/.test( pw ) && /lofi\/day_one\.webm$/.test( mw ) && /lofi\/day_one\.m4a$/.test( nm ) && /lofi\/stay\.m4a$/.test( nm2 ), [ pw, mw, nm ].map( ( u ) => u.split( '/' ).pop() ).join( ', ' ) );
		check( 'format probe asks about opus in webm', asked.every( ( t ) => t === 'audio/webm; codecs="opus"' ) && asked.length === 3, asked.length + ' probes' );
		check( 'pickFormat accepts a stub element', pickFormat( { canPlayType: () => 'maybe' } ) === 'webm' && pickFormat( { canPlayType: () => '' } ) === 'm4a' );

	}

	{

		// the end of a track advances through the playlist and wraps after Cornfield Chase; volume and ducking apply
		const pl = new SpaceAudio();
		pl._musicWanted = true;
		pl._playFile = () => {};
		const changes = [];
		pl.onTrackChange( ( t ) => changes.push( t.label ) );
		const seen = [ pl._track.label ];
		for ( let i = 0; i < 6; i ++ ) { pl._advance(); seen.push( pl._track.label ); }
		check( 'playlist advances in order and wraps after Cornfield Chase', seen.join( '|' ) === LOFI.concat( [ 'Day One' ] ).join( '|' ), seen.join( '|' ) );
		check( 'onTrackChange fires for each advance', changes.join( '|' ) === LOFI.slice( 1 ).concat( [ 'Day One' ] ).join( '|' ), changes.join( '|' ) );
		pl.setTrack( TRACKS.mountains );
		pl._advance();
		check( 'picking a track continues the loop from there', pl._track === TRACKS.no_time_for_caution, pl._track.label );
		pl._musicWanted = false;
		pl._advance();
		check( 'no advance while music is off', pl._track === TRACKS.no_time_for_caution );
		pl._musicWanted = true;
		pl._el = { volume: 1, pause() {}, removeAttribute() {}, load() {}, getAttribute() { return null; }, play() { return null; } };
		pl.setMusicVolume( 0.5 );
		pl._duck = 0.25;
		pl._syncMusicVolume();
		check( 'element volume follows the slider and the duck', Math.abs( pl._el.volume - 0.125 ) < 1e-6, String( pl._el.volume ) );
		pl._el = null;

		// an erroring track is skipped to the next untried one; the hosted files only take over after all six
		let fired = 0;
		pl.onMusicError( () => { fired ++; } );
		{

			// a webm that fails to play ( a false maybe ) retries the same track once as the m4a, no skip
			const proto = HTMLAudioElement.prototype;
			const real = proto.canPlayType;
			proto.canPlayType = () => 'maybe';
			resetFormat();
			pl.setTrack( TRACKS.day_one );
			const wasWebm = /\.webm$/.test( TRACKS.day_one.url );
			proto.canPlayType = real;
			pl._trackFailed();
			check( 'a failed webm retries the same track as m4a', wasWebm && pl._track === TRACKS.day_one && /day_one\.m4a$/.test( pl._track.url ) && fired === 0, pl._track.url );

		}

		pl.setTrack( TRACKS.day_one );
		pl._trackFailed();
		check( 'a failing track skips to the next lo-fi track', pl._track === TRACKS.stay && fired === 0, pl._track.label );
		pl.setTrack( TRACKS.detach );
		pl._trackFailed();
		check( 'a failing track skips to the next untried one', pl._track === TRACKS.cornfield_chase, pl._track.label );
		pl._trackFailed();
		check( 'the skip wraps past a failed track to an untried one', pl._track === TRACKS.stay, pl._track.label );
		pl._trackFailed();
		check( 'then Mountains', pl._track === TRACKS.mountains, pl._track.label );
		pl._trackFailed();
		check( 'then No Time for Caution', pl._track === TRACKS.no_time_for_caution, pl._track.label );
		pl._trackFailed();
		check( 'all six lo-fi tracks failed: falls back to the hosted files, no error', pl._track.kind === 'file' && pl._track === TRACKS.immersed && fired === 0, pl._track.label );
		pl._trackFailed();
		pl._trackFailed();
		check( 'hosted files skip in order', pl._track === TRACKS.eternal_hope && fired === 0, pl._track.label );
		pl._trackFailed();
		check( 'every track failed: the error fires once', fired === 1 && ! pl.musicPlaying, 'fired ' + fired );
		pl.dispose();

	}

	{

		// no third-party player strings remain in the audio source
		const src = await ( await fetch( '/src/audio/SpaceAudio.js' ) ).text();
		const ui = await ( await fetch( '/src/ui/UI.js' ) ).text();
		const word = new RegExp( 'sound' + 'cloud|\\bSC\\.Widget|widget', 'i' );
		check( 'no streaming-widget strings in SpaceAudio.js or UI.js', ! word.test( src ) && ! word.test( ui ) );

	}

	await new Promise( ( r ) => document.getElementById( 'go' ).addEventListener( 'click', r, { once: true } ) );
	await audio.start();
	check( 'start() builds and runs the context', audio.started && audio.ctx.state === 'running', audio.ctx && audio.ctx.state );

	let threw = null;
	try {

		for ( const s of [ { proximity: 0, thrust: 0, stress: 0, inside: false }, { proximity: 0.5, thrust: 0.4, stress: 0.3, inside: false }, { proximity: 1, thrust: 1, stress: 1, inside: false }, { proximity: 1, thrust: 0, stress: 0.5, inside: true }, { proximity: - 3, thrust: 9, stress: NaN } ] ) {

			audio.update( s );
			audio._creak();
			await wait( 120 );

		}

	} catch ( e ) {

		threw = e;

	}

	check( 'update() across ranges does not throw', ! threw, threw && threw.message );
	audio.update( { proximity: 0.2, thrust: 0.1, stress: 0.1, inside: false } );
	await wait( 600 );
	let p = await peak( audio );
	for ( let i = 0; i < 10 && p <= 0.0005; i ++ ) p = await peak( audio );
	check( 'master output is non-silent', p > 0.0005, 'peak ' + p.toFixed( 5 ) );

	audio.update( { proximity: 0, thrust: 0, stress: 0, inside: false } );
	await wait( 1500 );
	const calm = await peak( audio );
	audio.update( { proximity: 1, thrust: 1, stress: 0, inside: false } );
	await wait( 1500 );
	const loud = await peak( audio );
	check( 'proximity and thrust raise level', loud > calm, calm.toFixed( 4 ) + ' -> ' + loud.toFixed( 4 ) );

	audio.setMuted( true );
	await wait( 600 );
	check( 'mute silences the master', audio.muted && audio.master.gain.value < 0.001, audio.master.gain.value.toFixed( 5 ) );
	audio.setMuted( false );
	audio.setVolume( 0.5 );

	audio.setTrack( TRACKS.immersed ); // the hosted-file checks below start from a hosted track
	check( 'no iframe or widget exists: music is an audio element', ! document.querySelector( 'iframe' ) && ! audio._el );
	check( 'not playing before a click', audio.musicPlaying === false );
	await wait( 800 );
	const musicReqs = () => performance.getEntriesByType( 'resource' ).filter( ( e ) => e.name.includes( '/music/' ) ).map( ( e ) => e.name );
	check( 'no request to /music/ before music starts', musicReqs().length === 0, musicReqs().length );

	let errors = 0;
	audio.onMusicError( () => { errors ++; } );
	audio.setMusicVolume( 0.4 );

	const files = Object.entries( TRACKS );
	let prevEl = null;
	for ( const [ key, t ] of files ) {

		audio.setTrack( t );
		if ( prevEl ) check( key + ': previous element source released', ! prevEl.hasAttribute( 'src' ) && prevEl !== audio._el );
		check( key + ': no fetch until play', ! musicReqs().some( ( u ) => u.endsWith( t.url.split( '/' ).pop() ) ) || key === files[ 0 ][ 0 ] && false );
		audio.playMusic();
		const el = audio._el;
		let n = 0;
		while ( n ++ < 100 && ! ( el.currentTime > 0.4 ) && ! el.error ) await wait( 100 );
		const t1 = el.currentTime;
		await wait( 700 );
		const t2 = el.currentTime;
		check( key + ': plays, currentTime advances', t1 > 0.3 && t2 > t1 + 0.4 && ! el.error && audio.musicPlaying, t1.toFixed( 2 ) + ' -> ' + t2.toFixed( 2 ) + ', dur ' + el.duration.toFixed( 0 ) + ' s' );
		check( key + ': volume follows music volume', Math.abs( el.volume - 0.4 ) < 0.001, el.volume );
		audio.pauseMusic();
		check( key + ': pause stops it', el.paused && ! audio.musicPlaying );
		prevEl = el;

	}

	check( 'music requested only after play', musicReqs().length >= 1, musicReqs().length + ' requests: ' + musicReqs().map( ( u ) => u.split( '/' ).pop() ).join( ', ' ) );

	audio.setMuted( true );
	check( 'mute silences the music element', audio._el.volume === 0 );
	audio.setMuted( false );
	check( 'unmute restores the music volume', Math.abs( audio._el.volume - 0.4 ) < 0.001 );

	// the end of a track advances to the next hosted one
	audio.setTrack( TRACKS.immersed );
	audio.playMusic();
	let el = audio._el;
	for ( let i = 0; i < 100 && ! ( el.currentTime > 0.3 ); i ++ ) await wait( 100 );
	el.currentTime = Math.max( 0, el.duration - 1 );
	for ( let i = 0; i < 80 && audio._track !== TRACKS.mirage; i ++ ) await wait( 100 );
	check( 'end of a hosted track advances to the next hosted track', audio._track === TRACKS.mirage, audio._track.label );
	el = audio._el;
	for ( let i = 0; i < 100 && ! ( el.currentTime > 0.3 ); i ++ ) await wait( 100 );
	check( 'the next track plays', el.currentTime > 0.3 && ! el.paused, el.currentTime.toFixed( 2 ) );

	// the end of the last lo-fi cover wraps to Day One and keeps playing
	audio.setTrack( TRACKS.cornfield_chase );
	audio.playMusic();
	el = audio._el;
	for ( let i = 0; i < 100 && ! ( el.currentTime > 0.3 ); i ++ ) await wait( 100 );
	el.currentTime = Math.max( 0, el.duration - 1 );
	for ( let i = 0; i < 80 && audio._track !== TRACKS.day_one; i ++ ) await wait( 100 );
	el = audio._el;
	for ( let i = 0; i < 100 && ! ( el.currentTime > 0.3 ); i ++ ) await wait( 100 );
	check( 'real playback: Cornfield Chase ends, wraps to Day One and plays', audio._track === TRACKS.day_one && el.currentTime > 0.3 && ! el.paused && errors === 0, audio._track.label + ' ' + el.currentTime.toFixed( 2 ) );

	// a lo-fi file that 404s is skipped to the next lo-fi track
	audio.setTrack( { label: 'missing', url: new URL( 'music/lofi/missing.webm', document.baseURI ).href, kind: 'lofi', slug: 'missing' } );
	for ( let i = 0; i < 80 && ! ( audio._track.label !== 'missing' && audio._el && audio._el.currentTime > 0.2 ); i ++ ) await wait( 100 );
	check( 'a missing lo-fi file moves on and plays', audio._track.label !== 'missing' && errors === 0 && audio.musicPlaying && audio._el.currentTime > 0.2, audio._track.label + ', playing ' + audio.musicPlaying + ', errors ' + errors );

	// a hosted file that 404s moves on to the next hosted file
	audio.setTrack( { label: 'missing', url: new URL( 'music/missing.mp3', document.baseURI ).href, kind: 'file' } );
	for ( let i = 0; i < 80 && ! ( audio._track.label !== 'missing' && audio._el && audio._el.currentTime > 0.2 ); i ++ ) await wait( 100 );
	check( 'a missing hosted file falls back to another hosted file', audio._track.kind === 'file' && audio._track.label !== 'missing' && errors === 0 && audio.musicPlaying && audio._el.currentTime > 0.2, audio._track.label + ', playing ' + audio.musicPlaying + ', errors ' + errors );

	// the error note shows only when hosted files fail too
	const hosted = Object.values( TRACKS );
	audio._failed.clear();
	for ( let i = 0; i < hosted.length - 1; i ++ ) audio._trackFailed();
	check( 'no error note while a hosted track is left', errors === 0, errors );
	audio._trackFailed();
	check( 'error note fires once every track failed', errors === 1, errors );
	audio._fireError( 'y' );
	check( 'music error fires once', errors === 1, errors );
	audio.pauseMusic();
	audio.update( { proximity: 0, thrust: 0.6, stress: 0, inside: false } );
	await wait( 800 );
	check( 'engine sound survives a music error', ( await peak( audio ) ) > 0.0001 );
	audio.update( { proximity: 0, thrust: 0, stress: 0, inside: false } );

	audio.dispose();
	check( 'dispose releases the element and closes', ! audio.started && ! audio._el );

	await thrustTests();

}

// Thruster: rendered offline through the real graph, with the thrust profile 0 -> 0.55 ( 2 s ) -> 1 ( 2 s ) -> 0 ( 1.5 s ).

const SR = 44100;
const PROFILE = [ [ 0.5, 0.55 ], [ 2.5, 1 ], [ 4.5, 0 ] ];
const LEN = 6;

async function render( mode, profile ) {

	const ctx = new OfflineAudioContext( 2, SR * LEN, SR );
	const a = new SpaceAudio();
	a.ctx = ctx;
	// the noise buffers come from Math.random: a fixed seed makes every render, and so every check, repeatable
	const rand = Math.random;
	let seed = 0x9e3779b9;
	Math.random = () => {

		seed = ( seed + 0x6d2b79f5 ) | 0;
		let t = Math.imul( seed ^ ( seed >>> 15 ), 1 | seed );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};
	a._build();
	Math.random = rand;
	a._apply( true );
	let old = null;

	if ( mode === 'old' ) {

		// the previous thrust: white noise through one bandpass at 420 Hz, gain 0.22 * thrust^2
		a._thrustBus.disconnect();
		const src = ctx.createBufferSource();
		src.buffer = a._white;
		src.loop = true;
		const bp = ctx.createBiquadFilter();
		bp.type = 'bandpass';
		bp.frequency.value = 420;
		bp.Q.value = 0.8;
		const g = ctx.createGain();
		g.gain.value = 0;
		src.connect( bp ).connect( g ).connect( a._comp );
		src.start( 0 );
		old = { g, bp };

	}

	for ( const [ t, v ] of profile ) {

		ctx.suspend( t ).then( () => {

			a.update( { proximity: 0, thrust: v, stress: 0, inside: false } );
			if ( old ) {

				old.g.gain.setTargetAtTime( 0.22 * v * v, ctx.currentTime, 0.12 );
				old.bp.frequency.setTargetAtTime( 320 + 520 * v, ctx.currentTime, 0.15 );

			}

			ctx.resume();

		} );

	}

	const buf = await ctx.startRendering();
	a.dispose();
	return buf.getChannelData( 0 );

}

function fftMag( x, off, n ) {

	const re = new Float32Array( n ), im = new Float32Array( n );
	for ( let i = 0; i < n; i ++ ) re[ i ] = x[ off + i ] * ( 0.5 - 0.5 * Math.cos( 2 * Math.PI * i / n ) );
	for ( let i = 1, j = 0; i < n; i ++ ) {

		let bit = n >> 1;
		for ( ; j & bit; bit >>= 1 ) j ^= bit;
		j ^= bit;
		if ( i < j ) { const t = re[ i ]; re[ i ] = re[ j ]; re[ j ] = t; }

	}

	for ( let len = 2; len <= n; len <<= 1 ) {

		const ang = - 2 * Math.PI / len;
		for ( let i = 0; i < n; i += len ) {

			for ( let k = 0; k < len / 2; k ++ ) {

				const wr = Math.cos( ang * k ), wi = Math.sin( ang * k );
				const a = i + k, b = i + k + len / 2;
				const tr = re[ b ] * wr - im[ b ] * wi, ti = re[ b ] * wi + im[ b ] * wr;
				re[ b ] = re[ a ] - tr; im[ b ] = im[ a ] - ti; re[ a ] += tr; im[ a ] += ti;

			}

		}

	}

	const m = new Float32Array( n / 2 );
	for ( let i = 0; i < n / 2; i ++ ) m[ i ] = re[ i ] * re[ i ] + im[ i ] * im[ i ];
	return m;

}

// mean power spectrum of a segment, then the power in [ f0, f1 ) Hz
function bandPowers( x, t0, t1, bands ) {

	const N = 4096, acc = new Float64Array( N / 2 );
	let frames = 0;
	for ( let off = Math.floor( t0 * SR ); off + N <= t1 * SR; off += N / 2 ) {

		const m = fftMag( x, off, N );
		for ( let i = 0; i < m.length; i ++ ) acc[ i ] += m[ i ];
		frames ++;

	}

	return bands.map( ( [ f0, f1 ] ) => {

		let p = 0;
		for ( let i = Math.floor( f0 * N / SR ); i < Math.floor( f1 * N / SR ); i ++ ) p += acc[ i ];
		return p / frames;

	} );

}

const rms = ( x, t0, t1 ) => { let s = 0; const a = Math.floor( t0 * SR ), b = Math.floor( t1 * SR ); for ( let i = a; i < b; i ++ ) s += x[ i ] * x[ i ]; return Math.sqrt( s / ( b - a ) ); };
const db = ( r ) => 10 * Math.log10( r );

function wavBase64( x ) {

	const n = x.length, bytes = new Uint8Array( 44 + n * 2 ), v = new DataView( bytes.buffer );
	const str = ( o, t ) => { for ( let i = 0; i < t.length; i ++ ) bytes[ o + i ] = t.charCodeAt( i ); };
	str( 0, 'RIFF' ); v.setUint32( 4, 36 + n * 2, true ); str( 8, 'WAVEfmt ' ); v.setUint32( 16, 16, true ); v.setUint16( 20, 1, true ); v.setUint16( 22, 1, true );
	v.setUint32( 24, SR, true ); v.setUint32( 28, SR * 2, true ); v.setUint16( 32, 2, true ); v.setUint16( 34, 16, true ); str( 36, 'data' ); v.setUint32( 40, n * 2, true );
	for ( let i = 0; i < n; i ++ ) v.setInt16( 44 + i * 2, Math.max( - 1, Math.min( 1, x[ i ] ) ) * 32767, true );
	let bin = '';
	for ( let i = 0; i < bytes.length; i += 8192 ) bin += String.fromCharCode.apply( null, bytes.subarray( i, i + 8192 ) );
	return btoa( bin );

}

function maxJump( x, t0, t1 ) {

	let m = 0;
	for ( let i = Math.floor( t0 * SR ) + 1; i < Math.floor( t1 * SR ); i ++ ) m = Math.max( m, Math.abs( x[ i ] - x[ i - 1 ] ) );
	return m;

}

async function thrustTests() {

	const amb = await render( 'new', [] ); // ambience only, thrust held at 0
	const x = await render( 'new', PROFILE );
	const o = await render( 'old', PROFILE );
	window.__wavs = { thrust: wavBase64( x ), thrust_old: wavBase64( o ), ambience: wavBase64( amb ) };

	let peak = 0;
	for ( const v of x ) peak = Math.max( peak, Math.abs( v ) );
	check( 'thrust render: no sample above 0.99', peak <= 0.99, 'peak ' + peak.toFixed( 3 ) );
	check( 'thrust render has no NaN', x.every( ( v ) => Number.isFinite( v ) ) );

	const jump = maxJump( x, 0, LEN ), jumpAmb = maxJump( amb, 0, LEN );
	check( 'no click: max sample-to-sample jump is small', jump < 0.2, 'thrust ' + jump.toFixed( 4 ) + ', ambience only ' + jumpAmb.toFixed( 4 ) );
	let worst = 0;
	for ( const t of [ 0.5, 2.5, 4.5 ] ) worst = Math.max( worst, maxJump( x, t - 0.05, t + 0.15 ) );
	check( 'no click at the thrust steps', worst < 0.08, 'worst ' + worst.toFixed( 4 ) );

	const ambR = rms( amb, 0, LEN );
	check( 'no constant rumble or drone: the idle output is silent', ambR < 1e-4, 'rms ' + ambR.toExponential( 2 ) );
	const quiet = rms( x, 5.5, 6 ), quiet0 = rms( x, 0.05, 0.45 );
	const fullR = rms( x, 4.3, 4.5 );
	check( 'silent at thrust 0 (tail under 3 % of full thrust 1 s after release)', quiet < 0.03 * fullR && quiet0 < 1e-4, 'tail rms ' + quiet.toExponential( 2 ) + ' vs full ' + fullR.toFixed( 3 ) + ', lead rms ' + quiet0.toExponential( 2 ) );

	const bands = [ [ 20, 100 ], [ 100, 300 ], [ 300, 700 ], [ 700, 3000 ] ];
	const pA = bandPowers( x, 1.2, 2.4, bands ), pB = bandPowers( x, 3.2, 4.4, bands ), pAmb = bandPowers( amb, 1.2, 2.4, bands );
	const hiShare = ( p ) => p[ 3 ] / ( p[ 0 ] + p[ 1 ] + p[ 2 ] + p[ 3 ] );
	check( 'afterburner shifts energy up (700 Hz to 3 kHz share rises)', hiShare( pB ) > hiShare( pA ) * 3 && db( pB[ 3 ] / pA[ 3 ] ) > 10, 'share ' + ( hiShare( pA ) * 100 ).toFixed( 2 ) + '% -> ' + ( hiShare( pB ) * 100 ).toFixed( 2 ) + '%, 700-3k +' + db( pB[ 3 ] / pA[ 3 ] ).toFixed( 1 ) + ' dB' );
	const midShare = pA[ 1 ] / ( pA[ 0 ] + pA[ 1 ] + pA[ 2 ] + pA[ 3 ] );
	check( 'energy at 100-300 Hz for laptop and phone speakers ( at least 3 % of the power )', midShare > 0.03, ( midShare * 100 ).toFixed( 1 ) + ' % of the 20 Hz to 3 kHz power at 0.55' );
	check( 'thrust 1 louder than 0.55', rms( x, 3.2, 4.4 ) > rms( x, 1.2, 2.4 ), rms( x, 1.2, 2.4 ).toFixed( 3 ) + ' -> ' + rms( x, 3.2, 4.4 ).toFixed( 3 ) );

	// ignition swell: no full level in the first 0.1 s, near it after 0.5 s; tail decays within about 0.8 s
	const r0 = rms( x, 0.5, 0.6 ), r1 = rms( x, 1.0, 1.2 );
	check( 'ignition swells in', r0 < r1 * 0.6, 'first 0.1 s ' + r0.toFixed( 3 ) + ', 0.5 s on ' + r1.toFixed( 3 ) );
	const tail = rms( x, 5.3, 5.5 ), full = rms( x, 4.3, 4.5 );
	check( 'release tail about 0.8 s', tail < full * 0.5 && rms( x, 4.5, 4.55 ) > tail, 'full ' + full.toFixed( 3 ) + ', 0.8 s after ' + tail.toFixed( 3 ) );
	window.__metrics = { peak, jump, worst, quiet, bands: { pA, pB, pAmb }, rmsOld: rms( o, 3.2, 4.4 ), rmsNew: rms( x, 3.2, 4.4 ), rmsAmb: rms( amb, 3.2, 4.4 ) };

}

run().then( () => { window.__result = { checks }; } ).catch( ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
