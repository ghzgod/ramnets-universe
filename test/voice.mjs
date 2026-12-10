// TARS voice tests in headless Chrome. Heavy ( a wasm model ): run it through the shared lock, one at a time:
//   python3 -c "import fcntl,subprocess,sys;f=open('/tmp/ru_browser.lock','w');fcntl.flock(f,fcntl.LOCK_EX);sys.exit(subprocess.call(sys.argv[1:]))" nice -n 15 node test/voice.mjs
// Phase 1: test/voice.html ( sanitizer, manifest, readiness, audio start order, latency, suspended context, live model, failed
// state, routing, mute, ducking, queue ). Phase 2: the real app: explore and chase load no voice, the cockpit loads the clips and
// the live model from local files with no remote request, a click on TARS plays a reply. Phase 3: the manifest is blocked:
// Voice offline, one retry, no thrown errors.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.VOICE_PORT || 5231 );
const PROFILE = process.env.VOICE_PROFILE || '/tmp/mv_profile';
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } } );
await server.listen();
const ARGS = [ '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required' ];
let failed = 0;
const check = ( name, pass, detail ) => { console.log( `${ pass ? 'PASS' : 'FAIL' } ${ name }: ${ detail }` ); if ( ! pass ) failed ++; };
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const ONLY = process.env.VOICE_ONLY || '123';
const HF = /huggingface\.co/;

function watch( page, log ) {

	page.on( 'request', ( r ) => { if ( HF.test( r.url() ) ) log.hf.push( r.url() ); } );
	page.on( 'worker', ( w ) => log.workers.push( w.url() ) );
	page.on( 'pageerror', ( e ) => log.errors.push( e.message ) );

}

try {

	// ---------------------------------------------------------------- phase 1
	if ( ONLY.includes( '1' ) ) {

	console.log( '\n== voice page' );
	const ctx1 = await chromium.launchPersistentContext( PROFILE, { channel: 'chrome', headless: true, args: ARGS } );
	const p1 = await ctx1.newPage();
	const log1 = { hf: [], workers: [], errors: [] };
	watch( p1, log1 );
	await p1.goto( `http://127.0.0.1:${ PORT }/test/voice.html` );
	try { await p1.waitForFunction( () => window.__result, null, { timeout: 1800000 } ); } catch { console.log( 'no result; last: ' + JSON.stringify( await p1.evaluate( () => ( window.__live || [] ).slice( - 3 ) ) ) ); failed ++; }
	const r1 = await p1.evaluate( () => window.__result );
	if ( r1 ) {

		for ( const c of r1.checks ) check( c.name, c.pass, c.detail );
		if ( r1.error ) { console.log( 'ERROR ' + r1.error ); failed ++; }

	}

	check( 'no page exceptions in the voice page', log1.errors.length === 0, log1.errors.join( ' | ' ) || 'none' );
	await ctx1.close();

	}

	// ---------------------------------------------------------------- phase 2
	console.log( '\n== real app: explore loads no voice, the cockpit loads the clips, the live model starts at idle from local files' );
	const browser = await chromium.launch( { channel: 'chrome', headless: true, args: ARGS } );
	const c2 = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	const p2 = await c2.newPage();
	const log2 = { hf: [], workers: [], errors: [], remote: [], voiceReq: [] };
	watch( p2, log2 );
	p2.on( 'request', ( r ) => { const u = r.url(); if ( ! /^(http:\/\/127\.0\.0\.1|data:|blob:|https:\/\/api\.github\.com\/)/.test( u ) ) log2.remote.push( u ); if ( /\/voice\//.test( u ) ) log2.voiceReq.push( u ); } );
	await p2.goto( `http://127.0.0.1:${ PORT }/?mode=explore` );
	await p2.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 60, null, { timeout: 120000 } );
	await wait( 8000 );
	const ex = await p2.evaluate( () => ( { mode: __app.mode, voice: __app.tarsVoice ? __app.tarsVoice.assets : null, cockpit: !! __app.cockpit } ) );
	check( 'explore: no voice request, no voice worker, no voice object, no cockpit', log2.voiceReq.length === 0 && ! log2.workers.some( ( u ) => /tarsVoice/.test( u ) ) && ex.voice === null && ! ex.cockpit && ex.mode === 'explore', JSON.stringify( ex ) + ' ' + log2.voiceReq.length + ' voice requests' );
	await p2.evaluate( () => __app.setMode( 'chase' ) );
	await wait( 3000 );
	check( 'chase: still no voice request and no voice worker', log2.voiceReq.length === 0 && ! log2.workers.some( ( u ) => /tarsVoice/.test( u ) ), log2.voiceReq.length + ' requests' );
	await p2.evaluate( () => __app.setMode( 'cockpit' ) );
	await p2.waitForFunction( () => __app.tarsVoice && __app.tarsVoice.assets !== 'idle', null, { timeout: 30000 } );
	await p2.waitForFunction( () => __app.tarsVoice.assets === 'ready' || __app.tarsVoice.assets === 'failed', null, { timeout: 60000 } );
	const rd = await p2.evaluate( () => ( { a: __app.tarsVoice.assets, ms: __app.tarsVoice.loadMs, loading: __app.tarsVoice.loading, clips: __app.tarsVoice.clips.size } ) );
	check( 'cockpit: the manifest and the greeting load and decode', rd.a === 'ready' && ! rd.loading && log2.voiceReq.some( ( u ) => /manifest\.json/.test( u ) ) && log2.voiceReq.some( ( u ) => /greeting\.(webm|m4a)/.test( u ) ), `${ rd.ms } ms, ${ rd.clips } clips decoded` );
	await p2.waitForFunction( () => __app.tarsVoice.live !== 'idle', null, { timeout: 60000 } );
	check( 'the live model worker starts at idle, after the first frame', log2.workers.some( ( u ) => /tarsVoice/.test( u ) ), log2.workers.filter( ( u ) => /tarsVoice/.test( u ) ).length + ' worker' );
	await p2.waitForFunction( () => __app.tarsVoice.live === 'ready' || __app.tarsVoice.live === 'failed', null, { timeout: 600000 } );
	const liveState = await p2.evaluate( () => __app.tarsVoice.live );
	check( 'the live model loads from the local files', liveState === 'ready', liveState );
	check( 'no request to huggingface.co, jsdelivr or any other host at runtime', log2.hf.length === 0 && log2.remote.length === 0, log2.hf.length + ' hf, remote: ' + log2.remote.slice( 0, 3 ).join( ' ' ) );
	await p2.waitForFunction( () => __app.tarsVoice.spoken >= 1, null, { timeout: 120000 } ).catch( () => {} );
	const gr = await p2.evaluate( () => ( { spoken: __app.tarsVoice.spoken, queued: __app.tarsVoice.queue.length + ( __app.tarsVoice.busy ? 1 : 0 ), started: __app.tarsVoice.started } ) );
	check( 'the greeting plays or is held for the first gesture, never dropped', gr.spoken >= 1 || gr.queued >= 1, JSON.stringify( gr ) );

	// a click on TARS: a real pointer click with the pick forced onto his body ( the pick maths is the cockpit's own )
	await p2.waitForFunction( () => ! __app.tarsVoice.busy && __app.tarsVoice.queue.length === 0, null, { timeout: 60000 } );
	const before = await p2.evaluate( () => ( { lines: __app.cockpit.screens.tars.lines.length, started: __app.tarsVoice.started } ) );
	await p2.evaluate( () => { __app.cockpit._pick = () => ( { name: 'tars', u: - 1, v: - 1, t: 1, body: true } ); } );
	await p2.mouse.move( 640, 400 );
	const tClick = Date.now();
	await p2.mouse.down();
	await p2.mouse.up();
	await p2.waitForFunction( ( n ) => __app.tarsVoice.started > n, before.started, { timeout: 20000 } );
	const lag = Date.now() - tClick;
	const after = await p2.evaluate( () => ( { text: __app.cockpit.screens.tars.lines.slice( - 1 )[ 0 ].text, count: __app.cockpit.screens.tars.lines.length, last: __app.tarsVoice.lastReply, speaking: __app.cockpit.screens.tars.speaking, shown: __app.cockpit.screens.tars.lineText } ) );
	check( 'a click on TARS in the cockpit plays a pre-rendered reply and shows it on his display', after.text === after.last && after.count === before.lines + 1 && after.speaking && after.shown === after.last, after.last.slice( 0, 70 ) + ', ' + lag + ' ms from click' );
	await p2.waitForFunction( () => ! __app.tarsVoice.busy && __app.tarsVoice.queue.length === 0, null, { timeout: 60000 } );
	await p2.evaluate( () => { __app.cockpit.screens.tars.say( 'Horizon crossed. It is gentle here. It will not stay gentle.' ); } );
	check( 'a say() line in the cockpit is queued for speech', await p2.evaluate( () => __app.tarsVoice.queue.length + ( __app.tarsVoice.busy ? 1 : 0 ) >= 1 ), 'queued' );
	await p2.waitForFunction( () => ! __app.tarsVoice.busy && __app.tarsVoice.queue.length === 0, null, { timeout: 60000 } );
	await p2.evaluate( () => __app.setMode( 'chase' ) );
	await wait( 300 );
	const gate = await p2.evaluate( () => { const v = __app.tarsVoice, n = v.queue.length + ( v.busy ? 1 : 0 ); __app.cockpit.screens.tars.say( 'Chase view line that stays text only.' ); return v.queue.length + ( v.busy ? 1 : 0 ) - n; } );
	check( 'say() outside the cockpit stays text only', gate === 0, 'queued ' + gate );
	check( 'no page exceptions in the app', log2.errors.length === 0, log2.errors.join( ' | ' ) || 'none' );
	await c2.close();

	// ---------------------------------------------------------------- phase 3
	console.log( '\n== manifest blocked: Voice offline, one retry' );
	const c3 = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	let hits = 0;
	await c3.route( /voice\/tars\/manifest\.json/, ( r ) => { hits ++; r.abort(); } );
	const p3 = await c3.newPage();
	const log3 = { hf: [], workers: [], errors: [] };
	const infos = [];
	p3.on( 'console', ( m ) => { if ( /TARS voice/.test( m.text() ) ) infos.push( m.type() + ': ' + m.text() ); } );
	watch( p3, log3 );
	await p3.goto( `http://127.0.0.1:${ PORT }/?mode=cockpit` );
	await p3.waitForFunction( () => window.__app && window.__app.revealed && window.__app.tarsVoice, null, { timeout: 120000 } );
	await p3.waitForFunction( () => __app.tarsVoice.assets === 'failed', null, { timeout: 60000 } );
	const off = await p3.evaluate( () => ( { offline: __app.cockpit.screens.tars.offline, loading: __app.tarsVoice.loading } ) );
	check( 'a failed load shows Voice offline on the display and the pill is not stuck on Loading', off.offline === true && off.loading === false, JSON.stringify( off ) );
	await p3.evaluate( () => { __app.tarsVoice.click(); } );
	await wait( 800 );
	await p3.evaluate( () => { __app.tarsVoice.click(); __app.tarsVoice.click(); } );
	await wait( 800 );
	check( 'the next E retries once, no more', hits === 2, 'manifest requests ' + hits );
	check( 'quiet logs and no exceptions', log3.errors.length === 0 && infos.every( ( i ) => i.startsWith( 'info' ) ), infos.join( ' | ' ) + ' / errors ' + log3.errors.length );
	await c3.close();
	await browser.close();

} catch ( e ) {

	console.error( 'voice test crashed: ' + ( e && e.stack || e ) );
	failed ++;

} finally {

	await server.close();

}

console.log( failed ? `\n${ failed } FAILED` : '\nall passed' );
process.exit( failed ? 1 : 0 );
