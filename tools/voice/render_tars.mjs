// Pre-renders every fixed TARS line on a Kokoro TTS server (TTS_URL in tools/local.env, or --url), loudness-normalises to -18 LUFS, and encodes Opus WebM plus an
// AAC M4A fallback into public/voice/tars/ with manifest.json. Usage: node tools/voice/render_tars.mjs [--voice am_onyx] [--speed 0.92]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeForSpeech } from '../../src/audio/tarsSpeech.js';
import * as L from '../../src/audio/tarsLines.js';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '../..' );
const arg = ( k, d ) => { const i = process.argv.indexOf( '--' + k ); return i > 0 ? process.argv[ i + 1 ] : d; };
const VOICE = arg( 'voice', 'am_onyx' ), SPEED = Number( arg( 'speed', '0.92' ) );
const URL_ = arg( 'url', process.env.TTS_URL );
if ( ! URL_ ) throw new Error( 'set TTS_URL ( tools/local.env ) or pass --url' );
const out = join( root, 'public/voice/tars' );
const work = join( tmpdir(), 'tars_render_' + process.pid );
mkdirSync( out, { recursive: true } ); mkdirSync( work, { recursive: true } );

// id -> { text ( display ), spoken, frag }
const jobs = {};
const add = ( id, text, spoken, frag = false ) => { jobs[ id ] = { text, spoken: spoken || text, frag }; };
add( 'greeting', L.TARS_GREETING );
L.TARS_LINES.forEach( ( t, i ) => add( 'e_' + String( i + 1 ).padStart( 2, '0' ), t ) );
L.TARS_SETTINGS_LINES.forEach( ( t, i ) => add( 's_' + ( i + 1 ), t ) );
for ( const k in L.TARS_CALLS ) add( 'call_' + k, L.TARS_CALLS[ k ] );
L.REPO_LINES.forEach( ( _, i ) => { add( L.repoLineId( i ), L.repoText( i ), L.repoSpoken( i ) ); add( L.repoNameId( i ), L.repoNameShown( i ), L.repoNameSpoken( i ), true ); } );
for ( const [ id, t ] of Object.entries( L.COURSE_FRAGMENTS ) ) add( id, t, t, true );
for ( const [ id, t ] of Object.entries( L.numberFragments() ) ) add( id, t, t, true );

const run = ( cmd, args ) => execFileSync( cmd, args, { stdio: [ 'ignore', 'pipe', 'pipe' ], maxBuffer: 1 << 28 } );
const manifest = { voice: VOICE, speed: SPEED, lufs: - 18, clips: {} };
let n = 0;
for ( const [ id, j ] of Object.entries( jobs ) ) {

	const input = sanitizeForSpeech( L.respell( j.spoken ) ).replace( /\s*\n+\s*/g, ' ' );
	// a fragment is one to three words: sanitizeForSpeech pads it into a sentence, so use a plain clean there
	const text = j.frag ? L.respell( j.spoken ).replace( /[^\w\s.,'-]/g, ' ' ).replace( /\s+/g, ' ' ).trim() : input;
	const res = await fetch( URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( { model: 'kokoro', input: j.frag ? text + '.' : text, voice: VOICE, response_format: 'wav', speed: SPEED } ) } );
	if ( ! res.ok ) throw new Error( id + ' ' + res.status );
	const raw = join( work, id + '.wav' ), norm = join( work, id + '_n.wav' );
	writeFileSync( raw, Buffer.from( await res.arrayBuffer() ) );
	// fragments are trimmed tight so they join into a phrase; lines keep a short tail
	const trim = j.frag ? 'silenceremove=start_periods=1:start_threshold=-48dB:stop_periods=1:stop_threshold=-48dB:stop_duration=0.08,' : '';
	// measure integrated loudness on the trimmed clip, then apply a plain gain and a limiter
	const r = spawnSync( 'ffmpeg', [ '-hide_banner', '-nostats', '-i', raw, '-af', trim + ( j.frag ? 'aloop=loop=5:size=200000,' : '' ) + 'ebur128=peak=true', '-f', 'null', '-' ], { encoding: 'utf8' } ); // a very short clip is looped so the gate has enough signal
	const mI = /Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS/.exec( r.stderr );
	const lufs = mI ? Number( mI[ 1 ] ) : NaN;
	const gain = Number.isFinite( lufs ) && lufs > - 70 ? - 18 - lufs : 0;
	run( 'ffmpeg', [ '-y', '-i', raw, '-af', `${ trim }volume=${ gain.toFixed( 2 ) }dB,alimiter=limit=0.89:level=false`, '-ac', '1', '-ar', '48000', norm ] );
	const webm = join( out, id + '.webm' ), m4a = join( out, id + '.m4a' );
	run( 'ffmpeg', [ '-y', '-i', norm, '-c:a', 'libopus', '-b:a', '40k', '-vbr', 'on', '-application', 'voip', '-ac', '1', '-ar', '48000', webm ] );
	run( 'ffmpeg', [ '-y', '-i', norm, '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '48000', '-movflags', '+faststart', m4a ] );
	const dur = Number( run( 'ffprobe', [ '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', norm ] ).toString().trim() );
	const chk = spawnSync( 'ffmpeg', [ '-hide_banner', '-nostats', '-i', norm, '-af', 'ebur128=peak=true', '-f', 'null', '-' ], { encoding: 'utf8' } );
	const fin = /I:\s*(-?[\d.]+) LUFS/.exec( chk.stderr.split( 'Summary' )[ 1 ] || '' );
	manifest.clips[ id ] = { text: j.text, duration: Math.round( dur * 1000 ) / 1000, lufs: fin ? Number( fin[ 1 ] ) : null, files: { webm: id + '.webm', m4a: id + '.m4a' } };
	n ++;
	process.stdout.write( `${ id } ${ dur.toFixed( 2 ) }s ${ fin ? fin[ 1 ] : '?' } LUFS\n` );

}

writeFileSync( join( out, 'manifest.json' ), JSON.stringify( manifest, null, 1 ) );
rmSync( work, { recursive: true, force: true } );
console.log( 'clips', n );
