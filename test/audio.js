// Audio tests. Needs a user gesture: run with node test/audio-run.mjs (it clicks #go).
import { SpaceAudio, TRACKS } from '../src/audio/SpaceAudio.js';

const checks = [];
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
	check( 'TRACKS exported', TRACKS.main.includes( 'chillastronaut' ) && Object.keys( TRACKS ).length === 3 );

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

	const host = document.getElementById( 'music-host' );
	const f = audio.mountMusic( host );
	check( 'mountMusic creates an iframe', f && f.tagName === 'IFRAME' && host.contains( f ) );
	check( 'iframe title', f.title === 'Music player' );
	const want = 'https://w.soundcloud.com/player/?url=' + encodeURIComponent( TRACKS.main ) + '&auto_play=false&buying=false&sharing=false&download=false&show_artwork=false&show_comments=false&show_playcount=false&show_user=false&visual=false';
	check( 'iframe src matches', f.src === want, f.src.slice( 0, 90 ) );
	check( 'not playing before a click', audio.musicPlaying === false );

	let errors = 0;
	audio.onMusicError( () => { errors ++; } );
	audio.setMusicVolume( 0.4 );
	audio.setTrack( TRACKS.alt1 );
	check( 'setTrack swaps the src', f.src.includes( encodeURIComponent( TRACKS.alt1 ) ) );
	audio.playMusic();
	check( 'playMusic flips the state without throwing', audio.musicPlaying === true );
	audio.pauseMusic();
	check( 'pauseMusic', audio.musicPlaying === false );
	audio._fireError( 'x' );
	audio._fireError( 'y' );
	check( 'music error fires once', errors === 1, errors );
	await wait( 500 );
	check( 'ambience survives a music error', ( await peak( audio ) ) > 0.0001 );

	audio.dispose();
	check( 'dispose removes the iframe and closes', ! host.querySelector( 'iframe' ) && ! audio.started );

}

run().then( () => { window.__result = { checks }; } ).catch( ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
