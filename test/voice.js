// Mars voice, page part: the sanitizer, the real worker and model, routing through the master gain, ducking and the queue.
// Run through test/voice.mjs ( it adds the explore-mode network check and the offline check ).
import { SpaceAudio, TRACKS } from '../src/audio/SpaceAudio.js';
import { MarsVoice, DUCK_LEVEL } from '../src/audio/MarsVoice.js';
import { sanitizeForSpeech, MARS_LINES, MARS_GREETING, numberToWords } from '../src/audio/marsSpeech.js';
import { buildMarsChain, MARS_FX } from '../src/audio/marsChain.js';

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
		[ 'every Mars line survives unchanged in words', MARS_LINES.map( S ), ( o ) => o.every( ( l ) => l.split( /\s+/ ).length >= 3 && ! /\d/.test( l ) && ! /\n/.test( l ) ) ],
		[ 'numberToWords', [ numberToWords( 0 ), numberToWords( 75 ), numberToWords( 100 ), numberToWords( 2025 ) ].join( '|' ), ( o ) => o === 'zero|seventy five|one hundred|two thousand twenty five' ]
	];
	for ( const [ name, out, ok ] of cases ) check( 'sanitizer: ' + name, ok( out ), JSON.stringify( out ).slice( 0, 160 ) );
	check( 'about 20 original lines and a greeting, none longer than 160 chars', MARS_LINES.length >= 20 && MARS_LINES.every( ( l ) => l.length < 160 ) && MARS_GREETING.length < 100, MARS_LINES.length + ' lines' );

}

async function run() {

	sanitizerTests();

	const audio = new SpaceAudio();
	audio.mountMusic( document.getElementById( 'music-host' ) );
	audio.setTrack( TRACKS.immersed );
	await audio.start();
	audio.playMusic();
	await wait( 300 );
	const el = audio._el;
	const base = el ? el.volume : audio._musicVolume;
	check( 'music element volume at rest is the slider value', Math.abs( base - audio._musicVolume ) < 1e-6 && audio.musicDuck === 1, 'volume ' + base );

	// a fake Mars screen: what the voice touches is push and talk
	const mars = { lines: [], talk: 0, push( t ) { this.lines.push( t ); } };
	const voice = window.__voice = new MarsVoice( audio );
	voice.attach( mars );
	check( 'nothing loads at construction', voice.state === 'idle' && ! voice.worker, voice.state );

	const pcm = [];
	const orig = voice._onMessage.bind( voice );
	voice._onMessage = ( m ) => { if ( m.type === 'audio' ) { let s = 0, p = 0; for ( const v of m.pcm ) { s += v * v; p = Math.max( p, Math.abs( v ) ); } pcm.push( { n: m.pcm.length, sr: m.sampleRate, rms: Math.sqrt( s / m.pcm.length ), peak: p } ); } orig( m ); };

	const t0 = performance.now();
	voice.enter();
	check( 'first cockpit entry starts the load and queues the greeting', voice.state === 'loading' && !! voice.worker && voice.queue.length === 1, voice.state );
	check( 'loading line shown once while the model loads', mars.lines.filter( ( l ) => /Voice module loading/.test( l ) ).length === 1, JSON.stringify( mars.lines ) );
	voice.enter();
	check( 'the greeting plays once only', voice.queue.length + ( voice.pending ? 1 : 0 ) <= 1 && voice.greeted, 'queue ' + voice.queue.length );

	// the greeting plays when the model is ready ( the first run downloads about 90 MB: allow minutes )
	let sawDuck = 1, duckEl = 1, talk = 0, playing = false, swapped = false;
	let since = 0;
	const sampler = setInterval( () => { if ( voice._playing ) { if ( ! since ) since = Date.now(); if ( Date.now() - since < 1500 ) return; playing = true; sawDuck = Math.min( sawDuck, audio.musicDuck ); const live = audio._el; if ( live !== el ) swapped = true; duckEl = Math.min( duckEl, live ? live.volume : 0 ); talk = Math.max( talk, mars.talk ); } }, 40 );
	const spoke = await until( () => voice.spoken >= 1 || voice.state === 'failed', 1500000, 200 );
	await wait( 2500 );
	const firstMs = Math.round( performance.now() - t0 );
	check( 'model loaded and the greeting spoken', spoke && voice.state === 'ready' && voice.spoken >= 1, 'first load to first word ' + firstMs + ' ms, model load ' + voice.loadMs + ' ms, onnx bytes ' + voice.modelBytes );
	const p0 = pcm[ 0 ] || { n: 0, rms: 0, peak: 0, sr: 0 };
	check( 'the worker returns non-silent PCM at 24 kHz', p0.sr === 24000 && p0.n > 24000 * 1.5 && p0.rms > 0.02 && p0.peak > 0.5 && pcm.every( ( x ) => Number.isFinite( x.rms ) ), 'samples ' + p0.n + ' ( ' + ( p0.n / 24000 ).toFixed( 2 ) + ' s ), rms ' + p0.rms.toFixed( 3 ) + ', peak ' + p0.peak.toFixed( 3 ) );
	check( 'music ducked to about 35 % while speaking', playing && Math.abs( sawDuck - DUCK_LEVEL ) < 0.05 && Math.abs( duckEl - base * DUCK_LEVEL ) < 0.06, 'duck ' + sawDuck.toFixed( 2 ) + ', element volume ' + duckEl.toFixed( 3 ) + ' of ' + base + ( swapped ? ' ( music element was replaced since the first sample )' : '' ) );
	check( 'cue light talk time set from the audio', talk > 1.5, 'talk ' + talk.toFixed( 2 ) + ' s' );
	await until( () => ! voice._playing && voice.queue.length === 0 && ! voice.pending, 30000 );
	await wait( 900 );
	check( 'music restored after speaking', Math.abs( audio.musicDuck - 1 ) < 0.01 && Math.abs( ( el ? el.volume : base ) - base ) < 0.01, 'duck ' + audio.musicDuck.toFixed( 2 ) + ', volume ' + ( el ? el.volume.toFixed( 3 ) : 'n/a' ) );
	clearInterval( sampler );

	// routing: the speech reaches the master analyser, and Sound mute silences it
	audio.pauseMusic();
	let level = 0, mutedLevel = 1;
	voice.say( 'Routing check one. The disk is warm and the horizon is quiet.' );
	const t1 = Date.now();
	while ( Date.now() - t1 < 20000 && ! voice._playing ) await wait( 40 );
	level = await peak( audio, 12 );
	check( 'speech plays through the master gain', level > 0.01, 'analyser peak ' + level.toFixed( 3 ) );
	await until( () => ! voice._playing && ! voice.pending && ! voice.next && voice.queue.length === 0, 30000 );
	audio.setMuted( true );
	await wait( 300 );
	voice.say( 'Routing check two. The disk is warm and the horizon is quiet.' );
	const t2 = Date.now();
	while ( Date.now() - t2 < 20000 && ! voice._playing ) await wait( 40 );
	mutedLevel = await peak( audio, 12 );
	check( 'Sound mute silences the voice', voice.spoken >= 3 && mutedLevel < 1e-4, 'muted peak ' + mutedLevel.toExponential( 2 ) + ', lines played ' + voice.spoken );
	await until( () => ! voice._playing && ! voice.pending && ! voice.next && voice.queue.length === 0, 30000 );
	audio.setMuted( false );
	audio.setVolume( 0.4 );
	voice.say( 'Routing check one. The disk is warm and the horizon is quiet.' ); // the same line as at 0.8, so the two peaks compare like for like
	const t3 = Date.now();
	while ( Date.now() - t3 < 20000 && ! voice._playing ) await wait( 40 );
	const lowLevel = await peak( audio, 12 );
	const gainNow = audio.master.gain.value;
	check( 'the volume slider scales the voice', Math.abs( gainNow - 0.4 ) < 0.02 && lowLevel > 0.001 && lowLevel < level * 0.75, 'master gain ' + gainNow.toFixed( 3 ) + ', peak ' + lowLevel.toFixed( 3 ) + ' at 0.4 vs ' + level.toFixed( 3 ) + ' at 0.8, same line' );
	await until( () => ! voice._playing && ! voice.pending && ! voice.next && voice.queue.length === 0, 30000 );
	audio.setVolume( 0.8 );

	// the queue: lines never overlap, a click queues a line, a stale line is dropped
	const spokenBefore = voice.spoken;
	let active = 0, maxActive = 0;
	const starts = [];
	const mk = audio.ctx.createBufferSource.bind( audio.ctx );
	audio.ctx.createBufferSource = () => {

		const s = mk();
		const st = s.start.bind( s );
		let mine = false;
		s.start = ( ...a ) => {

			// only the voice's own lines ( 24 kHz buffers ); other page sounds are not part of the queue
			mine = !! s.buffer && s.buffer.sampleRate === 24000;
			starts.push( ( s.buffer ? s.buffer.sampleRate + ' Hz ' + s.buffer.duration.toFixed( 1 ) + ' s' : 'no buffer' ) + ( mine ? ' voice' : ' other' ) );
			if ( mine ) { active ++; maxActive = Math.max( maxActive, active ); }
			return st( ...a );

		};

		s.addEventListener( 'ended', () => { if ( mine ) active --; } );
		return s;

	};

	const line = voice.click();
	voice.say( 'Second queued line for the overlap check. Nothing should talk over anything.' );
	check( 'a Mars click queues one of his lines and shows it in the feed', MARS_LINES.includes( line ) && mars.lines.includes( line ) && voice.queue.length + ( voice.pending ? 1 : 0 ) + ( voice._playing ? 1 : 0 ) >= 1, line.slice( 0, 60 ) );
	const dropBefore = voice.dropped;
	const done2 = await until( () => voice.spoken + ( voice.dropped - dropBefore ) >= spokenBefore + 2 && ! voice._playing && ! voice.next && ! voice.pending, 90000 );
	check( 'queued lines play one after the other, no overlap', done2 && maxActive === 1, 'played ' + ( voice.spoken - spokenBefore ) + ' lines ( a line that waited over 8 s is dropped by design ), dropped ' + voice.dropped + ', sources started: ' + starts.join( '; ' ) + ', at most ' + maxActive + ' at once' );
	const stale = voice.dropped;
	voice.queue.push( { text: 'This stale line should be dropped by age.', t: performance.now() - 9000 } );
	voice._pump();
	await wait( 300 );
	check( 'a queued line older than 8 s is dropped', voice.dropped === stale + 1 && ! voice.pending, 'dropped ' + voice.dropped );
	check( 'the next click picks a different line', ( () => { const a = voice.click(); const b = voice.click(); return a !== b; } )(), 'ok' );
	await until( () => ! voice._playing && ! voice.pending && ! voice.next && voice.queue.length === 0, 60000 );

	// the filter chain: a fitted EQ, a comb and a compressor, ending in one output node
	const oc = new OfflineAudioContext( 1, 4800, 48000 );
	const ch = buildMarsChain( oc );
	check( 'the Mars chain builds with no comb: bands, shelf, two room taps under 10 ms at 0.08 or less, a gentle compressor', ch.nodes.length >= 10 && MARS_FX.bands.length === 3 && MARS_FX.room.length === 2 && MARS_FX.room.every( ( t ) => t.ms < 10 && t.mix <= 0.08 ) && MARS_FX.comp.ratio <= 3 && ! ( 'comb' in MARS_FX ), ch.nodes.length + ' nodes' );

	voice.dispose();

}

run().then( () => { window.__result = { checks }; } ).catch( ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
