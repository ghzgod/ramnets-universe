// Tars voice, page part: the sanitizer, the real worker and model, routing through the master gain, ducking and the queue.
// Run through test/voice.mjs ( it adds the explore-mode network check and the offline check ).
import { SpaceAudio, TRACKS } from '../src/audio/SpaceAudio.js';
import { TarsVoice, DUCK_LEVEL } from '../src/audio/TarsVoice.js';
import { sanitizeForSpeech, TARS_LINES, TARS_GREETING, numberToWords } from '../src/audio/tarsSpeech.js';
import * as L from '../src/audio/tarsLines.js';
import { TarsRig } from '../src/cockpit/TarsRig.js';
import { TarsScreen } from '../src/cockpit/screens/TarsScreen.js';
import { buildTarsChain, TARS_FX } from '../src/audio/tarsChain.js';

const checks = window.__live = [];
const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail: String( detail ) } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const until = async ( fn, ms, step = 100 ) => { const t = Date.now(); while ( Date.now() - t < ms ) { if ( await fn() ) return true; await wait( step ); } return false; };

async function peak( audio, n = 8 ) {

	const buf = new Float32Array( audio.analyser.fftSize );
	let p = 0;
	for ( let i = 0; i < n; i ++ ) {

		await wait( 30 );
		audio.analyser.getFloatTimeDomainData( buf );
		for ( const v of buf ) p = Math.max( p, Math.abs( v ) );

	}

	return p;

}

function sanitizerTests() {

	const S = sanitizeForSpeech;
	const cases = [
		[ 'markdown and emoji stripped', S( '**Course** `laid` in for _Earth_ 🚀🔥 now' ), ( o ) => ! /[*`_#]/.test( o ) && ! /[\uD83C-\uDBFF]/.test( o ) && /Course laid in for Earth now\.$/.test( o ) ],
		[ 'newlines become sentence breaks', S( 'First line here\nSecond line here' ), ( o ) => ! /\n/.test( o ) && /here\. Second/.test( o ) ],
		[ 'percent and numbers to words', S( 'Honesty 90% and 3.5 hours' ), ( o ) => /ninety percent/.test( o ) && /three point five hours/.test( o ) && ! /\d/.test( o ) ],
		[ 'units to words', S( 'Tidal 1,204 km/s over 3 ms and 40 GB' ), ( o ) => /one thousand two hundred four kilometers per second/.test( o ) && /three milliseconds/.test( o ) && /forty gigabytes/.test( o ) ],
		[ 'M radii stay M', S( 'Horizon crossed at 6 M outward' ), ( o ) => /six M outward/.test( o ) ],
		[ 'c becomes light speed', S( 'Moving at 0.5c now' ), ( o ) => /zero point five times light speed/.test( o ) ],
		[ 'hyphen and underscore names split', S( 'Arrived at ramnet-lab_dev.' ), ( o ) => /ramnet lab dev/.test( o ) ],
		[ 'a url becomes a link', S( 'See https://example.org/a?b=1 for more' ), ( o ) => /a link/.test( o ) && ! /http/.test( o ) ],
		[ 'a short line is padded into a sentence', S( 'Done' ), ( o ) => o.split( /\s+/ ).length >= 3 && /[.!?]$/.test( o ) ],
		[ 'two words padded', S( 'Course set' ), ( o ) => o.split( /\s+/ ).length >= 3 ],
		[ 'empty and symbol only give empty', S( ' 🚀 *** ' ), ( o ) => o === '' ],
		[ 'always ends with punctuation', S( 'The disk is hot today' ), ( o ) => /[.!?]$/.test( o ) ],
		[ 'every TARS line survives unchanged in words', TARS_LINES.map( S ), ( o ) => o.every( ( l ) => l.split( /\s+/ ).length >= 3 && ! /\d/.test( l ) && ! /\n/.test( l ) ) ],
		[ 'numberToWords', [ numberToWords( 0 ), numberToWords( 75 ), numberToWords( 100 ), numberToWords( 2025 ) ].join( '|' ), ( o ) => o === 'zero|seventy five|one hundred|two thousand twenty five' ]
	];
	for ( const [ name, out, ok ] of cases ) check( 'sanitizer: ' + name, ok( out ), JSON.stringify( out ).slice( 0, 160 ) );
	check( 'about 25 original replies and a greeting, none longer than 160 chars', TARS_LINES.length >= 24 && TARS_LINES.every( ( l ) => l.length < 160 ) && TARS_GREETING.length < 100, TARS_LINES.length + ' lines' );

}

// a fake TARS screen: the voice touches beginSpeech, endSpeech, setLevel, showText, push, setOffline
function fakeTars( log ) {

	return { lines: [], speaking: false, shown: [], offline: false, begun: 0, push( t ) { this.lines.push( t ); }, beginSpeech( t ) { this.speaking = true; this.begun ++; this.text = t; log.push( 'begin' ); }, endSpeech() { this.speaking = false; }, setLevel() {}, showText( t ) { this.shown.push( t ); }, setOffline( v ) { this.offline = v; } };

}

async function run() {

	sanitizerTests();

	// the fixed lines: nothing banned, no dash, every repository has a line and its name
	const home = await ( await fetch( '/data/home.json' ) ).json();
	const mres = await fetch( '/voice/tars/manifest.json' );
	const manifest = await mres.json();
	const all = JSON.stringify( manifest ) + JSON.stringify( [ TARS_LINES, TARS_GREETING, L.TARS_SETTINGS_LINES, L.REPO_LINES.map( ( r ) => r[ 3 ] ) ] );
	check( 'no em dash and no vendor names in the lines or the manifest', ! /\u2014/.test( all ) && ! new RegExp( atob( 'Y2xhdWRlfGFudGhyb3BpY3xvcGVuYWl8Y2hhdGdwdHxjb3BpbG90fGdlbWluaXxcYmdwdFxifFxibGxtXGI=' ), 'i' ).test( all ), 'checked ' + all.length + ' chars' );
	const missing = home.repos.filter( ( r ) => L.repoIndex( r.name ) < 0 || ! manifest.clips[ L.repoLineId( L.repoIndex( r.name ) ) ] || ! manifest.clips[ L.repoNameId( L.repoIndex( r.name ) ) ] ).map( ( r ) => r.name );
	check( 'a pre-rendered line and a name clip for every repository in home.json', home.repos.length >= 30 && missing.length === 0, home.repos.length + ' repos, missing ' + missing.join( ',' ) );
	const frags = [ ...Object.keys( L.numberFragments() ), ...Object.keys( L.COURSE_FRAGMENTS ) ];
	check( 'fragments for numbers zero to nineteen, tens, hundred, thousand, point and the units', frags.every( ( id ) => manifest.clips[ id ] ) && Object.keys( manifest.clips ).length > 120, frags.length + ' fragments, ' + Object.keys( manifest.clips ).length + ' clips' );
	check( 'number assembly: 1204.5 and 12.5 and 0', L.numberFragmentIds( 1204.5 ).join( ' ' ) === 'n1 thousand n2 hundred n4 point n5' && L.numberFragmentIds( 12.5 ).join( ' ' ) === 'n12 point n5' && L.numberFragmentIds( 0 ).join( ' ' ) === 'n0' && L.numberFragmentIds( 7e6 ) === null, L.numberFragmentIds( 1204.5 ).join( ' ' ) );
	check( 'manifest records text, duration and both files, loudness near minus eighteen', Object.values( manifest.clips ).every( ( c ) => c.text && c.duration > 0.3 && c.files.webm && c.files.m4a ) && Object.entries( manifest.clips ).filter( ( [ id ] ) => id.startsWith( 'e_' ) || id === 'greeting' ).every( ( [ , c ] ) => Math.abs( c.lufs + 18 ) < 1.5 ), manifest.voice + ' speed ' + manifest.speed );
	check( 'the repository fallback builds a line from a name and a description', /^my new thing\. A tool for testing\./.test( L.repoFallback( 'my-new_thing', 'A tool for testing. Second sentence.' ) ) && /No description/.test( L.repoFallback( 'x', null ) ), L.repoFallback( 'my-new_thing', 'A tool for testing. Second sentence.' ) );

	// the rig: still at rest, shifts only while he speaks, eased
	const rig = new TarsRig();
	for ( let i = 0; i < 60; i ++ ) rig.update( 0.05, false, 0 );
	check( 'rig: no motion while silent', rig.pose.turn === 0 && rig.amp === 0, 'turn ' + rig.pose.turn );
	rig.update( 0.05, true, 0.5 );
	const first = rig.pose.turn;
	for ( let i = 0; i < 80; i ++ ) rig.update( 0.05, true, 0.5 );
	const full = rig.pose.turn;
	check( 'rig: eased in, a few degrees at most, centimetres of slide', first > 0 && first < full * 0.5 && full > Math.PI / 180 && full <= 3.3 * Math.PI / 180 && rig.pose.slide <= 0.02, `first ${ ( first * 180 / Math.PI ).toFixed( 2 ) } deg, full ${ ( full * 180 / Math.PI ).toFixed( 2 ) } deg, slide ${ rig.pose.slide.toFixed( 3 ) } m` );
	for ( let i = 0; i < 80; i ++ ) rig.update( 0.05, false, 0 );
	check( 'rig: settles when he stops', rig.pose.turn === 0, 'turn ' + rig.pose.turn );

	// the screen: a text push never starts talk state; beginSpeech does
	const scr = new TarsScreen();
	scr.push( 'a feed line' );
	scr.say( 'another feed line' );
	check( 'screen: a push does not set the talk state', ! scr.speaking && scr.level === 0, 'speaking ' + scr.speaking );
	scr.beginSpeech( 'Spoken text.' );
	scr.setLevel( 0.8 );
	for ( let i = 0; i < 20; i ++ ) scr.update( 0.05 );
	check( 'screen: speech shows the line and a level that follows the analyser', scr.speaking && scr.lineText === 'Spoken text.' && scr.level > 0.5, 'level ' + scr.level.toFixed( 2 ) );
	scr.endSpeech();
	scr.showText( 'text only line' );
	check( 'screen: a text-only line shows without the talk state', ! scr.speaking && scr.lineText === 'text only line' && scr.textLeft > 2, 'left ' + scr.textLeft.toFixed( 1 ) );

	const audio = new SpaceAudio();
	audio.setTrack( TRACKS.immersed );
	await audio.start();
	audio.playMusic();
	await wait( 300 );
	const el = audio._el;
	const base = el ? el.volume : audio._musicVolume;
	check( 'music element volume at rest is the slider value', Math.abs( base - audio._musicVolume ) < 1e-6 && audio.musicDuck === 1, 'volume ' + base );

	// readiness: the pill is Loading until the manifest and the greeting are decoded; E does nothing until then
	const log = [];
	const tars = fakeTars( log );
	const reqs = [];
	const voice = window.__voice = new TarsVoice( audio, { fetchFn: ( u, ...a ) => { reqs.push( String( u ) ); return fetch( u, ...a ); } } );
	voice.attach( tars );
	check( 'nothing loads at construction and the pill reads Loading', voice.assets === 'idle' && voice.loading && reqs.length === 0, voice.assets );
	const ret = voice.click();
	check( 'E while loading does nothing', ret === null && voice.queue.length === 0 && ! voice.busy && tars.lines.length === 0, 'queue ' + voice.queue.length );
	const tLoad = performance.now();
	voice.preload();
	check( 'preload fetches the manifest first', voice.assets === 'loading' && voice.loading, voice.assets );
	await until( () => ! voice.loading, 30000, 20 );
	check( 'ready once the manifest and the greeting are decoded', voice.assets === 'ready' && voice.clips.has( 'greeting' ) && reqs.some( ( u ) => /manifest\.json/.test( u ) ) && reqs.some( ( u ) => /greeting\.(webm|m4a)/.test( u ) ), 'ready in ' + Math.round( performance.now() - tLoad ) + ' ms, ' + voice.ext );
	check( 'no request leaves the origin', reqs.every( ( u ) => ! /^https?:\/\/(?!127\.0\.0\.1)/.test( u ) ), reqs.length + ' requests' );

	// no talk state and no motion before the audio start event; the start follows the source start
	const order = [];
	const mk = audio.ctx.createBufferSource.bind( audio.ctx );
	let active = 0, maxActive = 0;
	audio.ctx.createBufferSource = () => {

		const s = mk();
		const st = s.start.bind( s );
		let mine = false;
		s.start = ( ...a ) => { mine = !! s.buffer && s.buffer.sampleRate === 48000; if ( mine ) { order.push( 'source.start' ); active ++; maxActive = Math.max( maxActive, active ); } return st( ...a ); };
		s.addEventListener( 'ended', () => { if ( mine ) active --; } );
		return s;

	};

	voice.onAudioStart = () => order.push( 'audio-start' );
	voice.enter();
	check( 'enter queues the greeting once and nothing is talking yet', voice.greeted && ! tars.speaking && tars.begun === 0 && voice.started === 0, 'begun ' + tars.begun );
	voice.enter();
	const sawBefore = { speaking: tars.speaking, begun: tars.begun };
	await until( () => voice.started >= 1, 10000, 5 );
	check( 'the talk state starts only at the audio start, after the source started', order[ 0 ] === 'source.start' && order.includes( 'audio-start' ) && sawBefore.begun === 0 && tars.begun === 1 && tars.speaking, order.join( ' > ' ) );
	check( 'the display text is the spoken line', tars.text === L.TARS_GREETING, tars.text );
	await until( () => Math.abs( audio.musicDuck - DUCK_LEVEL ) < 0.05, 1500, 20 ); // the duck ramps over 200 ms
	check( 'music ducked to about 35 % while speaking', Math.abs( audio.musicDuck - DUCK_LEVEL ) < 0.05, 'duck ' + audio.musicDuck.toFixed( 2 ) );
	await until( () => ! voice.busy && ! tars.speaking, 30000 );
	await wait( 900 );
	check( 'the greeting played once and the music is restored', voice.spoken === 1 && Math.abs( audio.musicDuck - 1 ) < 0.01, 'spoken ' + voice.spoken + ', duck ' + audio.musicDuck.toFixed( 2 ) );

	// a pre-rendered line starts within 300 ms of E
	await until( () => voice.clips.size >= 20, 20000, 50 ); // the replies are prefetched in the background
	const lat = [];
	for ( let i = 0; i < 3; i ++ ) {

		const t = performance.now();
		const n = voice.started;
		voice.click();
		await until( () => voice.started > n, 5000, 2 );
		lat.push( Math.round( voice.lastStartMs - t ) );
		await until( () => ! voice.busy && ! tars.speaking, 30000 );

	}

	check( 'a pre-rendered line starts playing within 300 ms of E', lat.every( ( x ) => x >= 0 && x < 300 ), 'ms ' + lat.join( ', ' ) );

	// the settings gag: two lines in total, and only they mention the settings
	const mention = [ ...TARS_LINES, ...Object.values( L.TARS_CALLS ), L.TARS_GREETING, ...L.REPO_LINES.map( ( r ) => r[ 3 ] ) ].filter( ( l ) => /\b(humor|honesty)\b/i.test( l ) );
	check( 'the humour and honesty gag appears in exactly the two settings lines', L.TARS_SETTINGS_LINES.length === 2 && mention.length === 0 && /humor/i.test( L.TARS_SETTINGS_LINES[ 0 ] ) && /honesty/i.test( L.TARS_SETTINGS_LINES[ 1 ] ), mention.length + ' other mentions' );

	// routing: the speech reaches the master analyser, and Sound mute silences it
	audio.pauseMusic();
	const lineA = TARS_LINES[ 6 ];
	voice.say( lineA );
	await until( () => voice.speaking, 10000, 5 );
	const level = await peak( audio, 12 );
	check( 'speech plays through the master gain', level > 0.005, 'analyser peak ' + level.toFixed( 3 ) );
	await until( () => ! voice.busy, 30000 );
	audio.setMuted( true );
	await wait( 300 );
	voice.say( lineA );
	await until( () => voice.speaking, 10000, 5 );
	const mutedLevel = await peak( audio, 12 );
	check( 'Sound mute silences the voice', mutedLevel < 1e-3, 'muted peak ' + mutedLevel.toExponential( 2 ) );
	await until( () => ! voice.busy, 30000 );
	audio.setMuted( false );
	audio.setVolume( 0.4 );
	voice.say( lineA );
	await until( () => voice.speaking, 10000, 5 );
	const lowLevel = await peak( audio, 12 );
	check( 'the volume slider scales the voice', Math.abs( audio.master.gain.value - 0.4 ) < 0.02 && lowLevel > 0.0005 && lowLevel < level * 0.75, 'peak ' + lowLevel.toFixed( 3 ) + ' at 0.4 vs ' + level.toFixed( 3 ) + ' at the first level' );
	await until( () => ! voice.busy, 30000 );
	audio.setVolume( 0.8 );

	// the queue: lines never overlap and none is dropped
	const sp0 = voice.spoken;
	voice.say( TARS_LINES[ 1 ] ); voice.say( TARS_LINES[ 2 ] ); voice.say( TARS_LINES[ 3 ] );
	await until( () => voice.spoken >= sp0 + 3 && ! voice.busy, 60000 );
	check( 'queued lines play one after the other, no overlap, none dropped', voice.spoken === sp0 + 3 && maxActive === 1 && voice.dropped === 0, 'played ' + ( voice.spoken - sp0 ) + ', at most ' + maxActive + ' at once' );

	// an assembled course call: fragments in order, one audio start
	const sp1 = voice.spoken, d1 = [];
	voice.onAudioStart = ( it ) => d1.push( it.text );
	voice.sayCourse( 'quest-hud', 1204.5 );
	await until( () => voice.spoken > sp1 && ! voice.busy, 30000 );
	check( 'a course call is assembled from fragments with the live number', d1.length === 1 && /Course laid in for Quest HUD\. Distance 1205 gravitational radii\./.test( d1[ 0 ] ) && voice.current === null, d1[ 0 ] );
	const sp2 = voice.spoken;
	voice.sayCourse( 'planet-that-does-not-exist', 20 );
	await wait( 300 );
	check( 'a course call for an unknown name does not play pre-rendered audio', voice.spoken === sp2, 'spoken ' + voice.spoken );
	voice.onAudioStart = null;
	await until( () => ! voice.busy, 10000 );

	// a suspended context holds the line and plays it after the gesture resumes it
	await audio.ctx.suspend();
	// headless Chrome here may resume without a gesture: hold the resume until the simulated key press, as a real page would
	const realResume = audio.ctx.resume.bind( audio.ctx );
	let release = null;
	const held = new Promise( ( r ) => { release = r; } );
	audio.ctx.resume = () => held.then( () => realResume() );
	const tb = voice.started;
	voice.say( TARS_LINES[ 4 ] );
	await wait( 900 );
	check( 'a suspended context holds the line: no start, no talk state, nothing dropped', voice.started === tb && ! tars.speaking && voice.dropped === 0 && ( voice.queue.length + ( voice.busy ? 1 : 0 ) ) >= 1, 'started ' + voice.started );
	release();
	window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyE' } ) );
	await until( () => voice.started > tb, 10000, 10 );
	check( 'the gesture resumes the context and the held line plays', voice.started === tb + 1 && audio.ctx.state === 'running', 'state ' + audio.ctx.state + ', started ' + voice.started + ' vs ' + tb );
	await until( () => ! voice.busy, 30000 );

	// text that is not in the manifest, before the live voice is ready: text on the display only
	const novel = 'Fresh repository named zeta box, a tool for stacking boxes.';
	const sp4 = voice.spoken, to4 = voice.textOnly, sh4 = tars.shown.length;
	voice.say( novel );
	await until( () => tars.shown.length > sh4, 5000, 20 );
	check( 'a line outside the manifest shows as text only while the live voice is not ready', tars.shown[ sh4 ] === novel && voice.spoken === sp4 && ! tars.speaking && voice.textOnly === to4 + 1, 'textOnly ' + voice.textOnly + ' vs ' + to4 + ', shown ' + JSON.stringify( tars.shown.slice( sh4 ) ) + ', spoken ' + voice.spoken + ' vs ' + sp4 + ', speaking ' + tars.speaking );
	await until( () => ! voice.busy, 10000 );

	// the live voice: self hosted, loads on request, speaks the same text
	const t5 = performance.now();
	voice.warmLive();
	check( 'the live voice loads in a worker', voice.live === 'loading' && !! voice.worker, voice.live );
	await until( () => voice.live === 'ready' || voice.live === 'failed', 600000, 200 );
	check( 'the live model is ready from the local files', voice.live === 'ready', 'ready in ' + Math.round( performance.now() - t5 ) + ' ms' );
	const sp5 = voice.spoken;
	voice.say( novel );
	await until( () => voice.spoken > sp5, 120000, 50 );
	const lp = await peak( audio, 10 );
	check( 'the live voice speaks a line that is not in the manifest', voice.spoken === sp5 + 1 && tars.text === novel && lp > 0.005, 'peak ' + lp.toFixed( 3 ) );
	await until( () => ! voice.busy, 60000 );

	// failed state: Voice offline, one retry on the next E, then quiet
	const manifestHits = [];
	const bad = new TarsVoice( audio, { fetchFn: ( u ) => { manifestHits.push( String( u ) ); return Promise.resolve( { ok: false, status: 503 } ); } } );
	const t6 = fakeTars( [] );
	bad.attach( t6 );
	bad.preload();
	await until( () => bad.assets === 'failed', 5000, 20 );
	check( 'a failed load shows Voice offline and the pill stops reading Loading', bad.assets === 'failed' && ! bad.loading && t6.offline === true, 'offline ' + t6.offline );
	bad.click();
	await until( () => manifestHits.length >= 2 && bad.assets === 'failed', 5000, 20 );
	bad.click(); bad.click();
	await wait( 300 );
	check( 'the next E retries once, later presses do not', manifestHits.length === 2 && t6.offline, 'manifest requests ' + manifestHits.length );
	bad.dispose();

	// the filter chain still ends the pipeline: bands, shelf, two room taps, a gentle compressor
	const oc = new OfflineAudioContext( 1, 4800, 48000 );
	const ch = buildTarsChain( oc );
	check( 'the TARS chain builds: bands, shelf, two room taps under 10 ms, a gentle compressor', ch.nodes.length >= 10 && TARS_FX.bands.length === 3 && TARS_FX.room.length === 2 && TARS_FX.room.every( ( t ) => t.ms < 10 && t.mix <= 0.08 ) && TARS_FX.comp.ratio <= 3, ch.nodes.length + ' nodes' );
	check( 'the chain is applied at playback', !! voice.chain && voice.chain.nodes.length === ch.nodes.length, 'nodes ' + ( voice.chain && voice.chain.nodes.length ) );

	voice.dispose();

}

run().then( () => { window.__result = { checks }; } ).catch( ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
