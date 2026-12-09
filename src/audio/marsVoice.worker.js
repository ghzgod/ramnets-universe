// Mars' voice, off the main thread: Kokoro-82M ( q8, wasm so it never competes with the renderer's GPU device ).
// Messages in: { type: 'load' }, { type: 'speak', id, text }. Out: progress, ready, error, audio ( Float32Array PCM ), failed.
import { KokoroTTS } from 'kokoro-js';
import { phonemize } from 'phonemizer';
import { Tensor, env } from '@huggingface/transformers';
import { toPhonemes, blendStyles, MARS_VOICE } from './marsPhonemes.js';
import { shapePitch } from './marsPitch.js';

env.backends.onnx.wasm.numThreads = 2; // never take the whole CPU
const REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null, loading = null, style = null, busy = Promise.resolve();

async function voiceBin( name ) {

	const url = `https://huggingface.co/${ REPO }/resolve/main/voices/${ name }.bin`;
	let cache = null;
	try {

		cache = await caches.open( 'kokoro-voices' );
		const hit = await cache.match( url );
		if ( hit ) return new Float32Array( await hit.arrayBuffer() );

	} catch { /* no Cache API: fetch every time */ }

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( 'voice ' + name + ' ' + res.status );
	const buf = await res.arrayBuffer();
	if ( cache ) { try { await cache.put( url, new Response( buf.slice( 0 ) ) ); } catch { /* quota */ } }
	return new Float32Array( buf );

}

function load() {

	if ( ! loading ) {

		loading = ( async () => {

			tts = await KokoroTTS.from_pretrained( REPO, {
				dtype: 'q8', device: 'wasm',
				progress_callback: ( p ) => { if ( p && p.status === 'progress' ) postMessage( { type: 'progress', file: p.file, loaded: p.loaded, total: p.total } ); }
			} );
			try {

				const bins = await Promise.all( MARS_VOICE.mix.map( ( [ name ] ) => voiceBin( name ) ) );
				style = blendStyles( bins, MARS_VOICE.mix.map( ( [ , w ] ) => w ) );

			} catch { style = null; } // falls back to the single voice
			postMessage( { type: 'ready' } );

		} )().catch( ( e ) => { loading = null; postMessage( { type: 'error', message: String( e && e.message || e ) } ); } );

	}

	return loading;

}

async function synth( text ) {

	if ( style ) {

		const ph = await toPhonemes( text, phonemize );
		const { input_ids } = tts.tokenizer( ph, { truncation: true } );
		const off = 256 * Math.min( Math.max( input_ids.dims.at( - 1 ) - 2, 0 ), 509 );
		const out = await tts.model( { input_ids, style: new Tensor( 'float32', style.slice( off, off + 256 ), [ 1, 256 ] ), speed: new Tensor( 'float32', [ MARS_VOICE.speed ], [ 1 ] ) } );
		return out.waveform.data;

	}

	const a = await tts.generate( text, { voice: MARS_VOICE.mix.reduce( ( a, b ) => ( b[ 1 ] > a[ 1 ] ? b : a ) )[ 0 ], speed: MARS_VOICE.speed } );
	return a.audio;

}

onmessage = ( e ) => {

	const m = e.data || {};
	if ( m.type === 'load' ) { load(); return; }
	if ( m.type !== 'speak' ) return;
	busy = busy.then( async () => {

		try {

			await load();
			if ( ! tts ) throw new Error( 'no model' );
			const pcm = Float32Array.from( shapePitch( await synth( m.text ), 24000, MARS_VOICE.pitch ) );
			let peak = 0;
			for ( let i = 0; i < pcm.length; i ++ ) peak = Math.max( peak, Math.abs( pcm[ i ] ) );
			if ( peak > 0 ) { const g = 0.9 / peak; for ( let i = 0; i < pcm.length; i ++ ) pcm[ i ] *= g; }
			postMessage( { type: 'audio', id: m.id, pcm, sampleRate: 24000 }, [ pcm.buffer ] );

		} catch ( err ) {

			postMessage( { type: 'failed', id: m.id, message: String( err && err.message || err ) } );

		}

	} );

};
