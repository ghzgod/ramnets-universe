// Mars voice tests in headless Chrome. Heavy ( a wasm model ): run it through the shared lock, one at a time:
//   python3 -c "import fcntl,subprocess,sys;f=open('/tmp/ru_browser.lock','w');fcntl.flock(f,fcntl.LOCK_EX);sys.exit(subprocess.call(sys.argv[1:]))" nice -n 15 node test/voice.mjs
// Phase 1: test/voice.html ( sanitizer, worker PCM, routing, mute, ducking, queue ) in a persistent profile so the ~90 MB model
// is fetched once ( VOICE_PROFILE, default /tmp/mv_profile ). Phase 2: the real app in a fresh profile: explore mode makes no
// huggingface request and starts no voice worker, the first cockpit entry does, a click on Mars queues a line. Phase 3: the
// model host is blocked: lines stay text, one loading line, no thrown errors.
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
	console.log( '\n== real app: explore never loads the model, cockpit does' );
	const browser = await chromium.launch( { channel: 'chrome', headless: true, args: ARGS } );
	const c2 = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	const p2 = await c2.newPage();
	const log2 = { hf: [], workers: [], errors: [] };
	watch( p2, log2 );
	await p2.goto( `http://127.0.0.1:${ PORT }/?mode=explore` );
	await p2.waitForFunction( () => window.__app && window.__app.revealed && window.__app.engine.frame > 60, null, { timeout: 120000 } );
	await wait( 12000 );
	const ex = await p2.evaluate( () => ( { mode: __app.mode, voice: __app.marsVoice ? __app.marsVoice.state : null, cockpit: !! __app.cockpit } ) );
	check( 'explore: no huggingface request after 12 s', log2.hf.length === 0, log2.hf.length + ' requests' );
	check( 'explore: no voice worker, no voice object, no cockpit', ! log2.workers.some( ( u ) => /marsVoice/.test( u ) ) && ex.voice === null && ! ex.cockpit && ex.mode === 'explore', JSON.stringify( ex ) );
	await p2.evaluate( () => __app.setMode( 'chase' ) );
	await wait( 4000 );
	check( 'chase: still no huggingface request and no voice worker', log2.hf.length === 0 && ! log2.workers.some( ( u ) => /marsVoice/.test( u ) ), log2.hf.length + ' requests' );
	await p2.evaluate( () => __app.setMode( 'cockpit' ) );
	await p2.waitForFunction( () => __app.marsVoice && __app.marsVoice.state !== 'idle', null, { timeout: 30000 } );
	await wait( 1500 );
	check( 'first cockpit entry starts the voice worker and the model fetch', log2.workers.some( ( u ) => /marsVoice/.test( u ) ) && log2.hf.length > 0, log2.workers.filter( ( u ) => /marsVoice/.test( u ) ).length + ' worker, ' + log2.hf.length + ' huggingface requests' );
	check( 'the loading line shows on the Mars screen', await p2.evaluate( () => __app.cockpit.screens.mars.lines.some( ( l ) => /Voice module loading/.test( l.text ) ) ), 'ok' );
	await p2.waitForFunction( () => __app.marsVoice.state === 'ready' || __app.marsVoice.state === 'failed', null, { timeout: 1500000 } );
	const loaded = await p2.evaluate( () => ( { s: __app.marsVoice.state, ms: __app.marsVoice.loadMs, bytes: __app.marsVoice.modelBytes } ) );
	check( 'model ready in the app', loaded.s === 'ready', `${ loaded.ms } ms, ${ loaded.bytes } onnx bytes` );
	await p2.waitForFunction( () => __app.marsVoice.spoken >= 1, null, { timeout: 120000 } );
	check( 'the greeting is spoken once the model is ready', true, 'spoken' );

	// click on Mars: a real pointer click with the pick forced onto Mars' body ( the pick maths is the cockpit's own )
	const before = await p2.evaluate( () => ( { lines: __app.cockpit.screens.mars.lines.length, spoken: __app.marsVoice.spoken } ) );
	await p2.evaluate( () => { __app.cockpit._pick = () => ( { name: 'mars', u: - 1, v: - 1, t: 1, body: true } ); } );
	await p2.mouse.move( 640, 400 );
	await p2.mouse.down();
	await p2.mouse.up();
	await wait( 400 );
	const after = await p2.evaluate( () => ( { text: __app.cockpit.screens.mars.lines.slice( - 1 )[ 0 ].text, count: __app.cockpit.screens.mars.lines.length, busy: __app.marsVoice.queue.length + ( __app.marsVoice.pending ? 1 : 0 ) + ( __app.marsVoice._playing ? 1 : 0 ), last: __app.marsVoice.lastLine } ) );
	check( 'a click on Mars in the cockpit queues a line', after.busy >= 1 && after.text === after.last && after.count === before.lines + 1, after.last.slice( 0, 70 ) );
	await p2.waitForFunction( ( n ) => __app.marsVoice.spoken > n, before.spoken, { timeout: 120000 } );
	check( 'the clicked line is spoken', true, 'spoken' );
	await p2.evaluate( () => { __app.cockpit.screens.mars.say( 'Course laid in for a test world.' ); } );
	check( 'a say() line in the cockpit is queued for speech', await p2.evaluate( () => __app.marsVoice.queue.length + ( __app.marsVoice.pending ? 1 : 0 ) + ( __app.marsVoice._playing ? 1 : 0 ) >= 1 ), 'queued' );
	await p2.waitForFunction( () => ! __app.marsVoice._playing && ! __app.marsVoice.pending && __app.marsVoice.queue.length === 0, null, { timeout: 120000 } );
	await p2.evaluate( () => __app.setMode( 'chase' ) );
	await wait( 300 );
	const gate = await p2.evaluate( () => { const v = __app.marsVoice, n = v.queue.length + ( v.pending ? 1 : 0 ); __app.cockpit.screens.mars.say( 'Chase view line that stays text only.' ); return v.queue.length + ( v.pending ? 1 : 0 ) - n; } );
	check( 'say() outside the cockpit stays text only', gate === 0, 'queued ' + gate );
	check( 'no page exceptions in the app', log2.errors.length === 0, log2.errors.join( ' | ' ) || 'none' );
	await c2.close();

	// ---------------------------------------------------------------- phase 3
	console.log( '\n== model host blocked: text only' );
	const c3 = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	await c3.route( HF, ( r ) => r.abort() );
	const p3 = await c3.newPage();
	const log3 = { hf: [], workers: [], errors: [] };
	const infos = [];
	p3.on( 'console', ( m ) => { if ( /Mars voice/.test( m.text() ) ) infos.push( m.type() + ': ' + m.text() ); } );
	watch( p3, log3 );
	await p3.goto( `http://127.0.0.1:${ PORT }/?mode=cockpit` );
	await p3.waitForFunction( () => window.__app && window.__app.revealed && window.__app.marsVoice, null, { timeout: 120000 } );
	await p3.waitForFunction( () => __app.marsVoice.state === 'failed', null, { timeout: 120000 } );
	await p3.evaluate( () => { __app.cockpit.screens.mars.say( 'Course laid in for another test world.' ); __app.cockpit.screens.mars.say( 'A second line, still text only.' ); } );
	const off = await p3.evaluate( () => ( { loading: __app.cockpit.screens.mars.lines.filter( ( l ) => /Voice module loading/.test( l.text ) ).length, said: __app.cockpit.screens.mars.lines.filter( ( l ) => /test world|still text only/.test( l.text ) ).length, q: __app.marsVoice.queue.length, st: __app.marsVoice.state } ) );
	check( 'offline: lines stay text, one loading line, queue empty', off.st === 'failed' && off.said === 2 && off.loading === 1 && off.q === 0, JSON.stringify( off ) );
	check( 'offline: one quiet info log and no exceptions', log3.errors.length === 0 && infos.length === 1 && infos[ 0 ].startsWith( 'info' ), infos.join( ' | ' ) + ' / errors ' + log3.errors.length );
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
