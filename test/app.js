// App integration tests, run in headless Chrome by test/run.mjs (node test/run.mjs app). The real boot path
// ( src/main.js ) runs in this page; with ?probe=nogpu&nogpu=1 the page instead boots main.js and reports what
// the fallback created ( read by the parent page through an iframe ).
import { Texture } from '../src/engine/gpu/Texture.js';
import { GPU } from '../src/engine/gpu/GPU.js';
import { readTexture } from '../src/engine/gpu/Readback.js';
import { PerspectiveCamera } from '../src/engine/scene/Camera.js';
import { Vector3, Euler } from '../src/engine/math/index.js';
import * as K from '../src/physics/kerrCPU.js';
import { TagPass } from '../src/render/TagPass.js';
import { TARS } from '../src/cockpit/layout.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const frames = async ( n ) => { for ( let i = 0; i < n; i ++ ) await new Promise( ( r ) => requestAnimationFrame( r ) ); };
const until = async ( fn, ms = 8000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { if ( await fn() ) return true; await wait( 30 ); } return false; };
const params = new URLSearchParams( location.search );

// ------------------------------------------------------------------------------------ helpers

function lum( px, bgra, i ) {

	const r = px[ i + ( bgra ? 2 : 0 ) ], g = px[ i + 1 ], b = px[ i + ( bgra ? 0 : 2 ) ];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;

}

// max luminance around ( x, y ) device pixels
function around( px, w, bgra, x, y, r = 2 ) {

	let m = 0;
	for ( let dy = - r; dy <= r; dy ++ ) for ( let dx = - r; dx <= r; dx ++ ) m = Math.max( m, lum( px, bgra, ( ( Math.round( y ) + dy ) * w + Math.round( x ) + dx ) * 4 ) );
	return m;

}

// distance to the nearest probed pixel of body idx around ( x, y ), or -1
async function hitNear( app, x, y, idx ) {

	const offs = [ [ 0, 0 ] ];
	for ( const r of [ 2, 4, 6 ] ) for ( let k = 0; k < 8; k ++ ) offs.push( [ r * Math.cos( k * Math.PI / 4 ), r * Math.sin( k * Math.PI / 4 ) ] );
	// the pick answers with the previous frame's hit texture: a miss is retried after a couple of frames before it counts
	for ( let attempt = 0; attempt < 3; attempt ++ ) {

		for ( const [ dx, dy ] of offs ) if ( await app.pickAt( x + dx, y + dy ) === idx ) return Math.hypot( dx, dy );
		await new Promise( ( r ) => setTimeout( r, 60 ) );

	}

	return - 1;

}

function placeCamera( app, pos, target ) {

	const d = target.clone().sub( pos );
	app.fly.setPose( pos, Math.atan2( - d.x, - d.z ), Math.asin( d.y / d.length() ) );
	app.fly.velocity.set( 0, 0, 0 );

}

const projectCss = ( app, p ) => {

	app.camera.updateMatrixWorld();
	app.camera.matrixWorldInverse.copy( app.camera.matrixWorld ).invert();
	const n = p.clone().project( app.camera );
	return [ ( n.x * 0.5 + 0.5 ) * innerWidth, ( 0.5 - n.y * 0.5 ) * innerHeight ];

};

const pointer = ( app, type, x, y ) => app.engine.canvas.dispatchEvent( new PointerEvent( type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerdown' ? 1 : 0, bubbles: true, pointerId: 1 } ) );
const overlap = ( a, b ) => a[ 0 ] < b[ 2 ] && a[ 2 ] > b[ 0 ] && a[ 1 ] < b[ 3 ] && a[ 3 ] > b[ 1 ];

// ------------------------------------------------------------------------------------ TagPass on a synthetic hit texture

async function tagPassUnit() {

	const W = 200, H = 120, NONE = 0xffffffff;
	const data = new Uint32Array( W * H ).fill( NONE );
	const disc = ( id, cx, cy, r ) => { for ( let y = 0; y < H; y ++ ) for ( let x = 0; x < W; x ++ ) if ( ( x - cx ) ** 2 + ( y - cy ) ** 2 <= r * r ) data[ y * W + x ] = id; };
	disc( 3, 60, 70, 10 );
	disc( 5, 20, 60, 4 ); // a small second image
	disc( 5, 186, 60, 10 ); // the bigger image
	data[ 20 * W + 60 ] = 6; // 1 pixel: below the 3 pixel minimum
	const tex = new Texture( { label: 'test hit ids', width: W, height: H, format: 'r32uint', usage: [ 'sample', 'copyDst' ], data } );
	const tp = new TagPass();
	tp.setSource( tex );
	const cam = new PerspectiveCamera( 60, W / H, 0.05, 1000 );
	cam.position.set( 0, 0, 0 );
	cam.updateMatrixWorld();
	const mk = ( i ) => ( { index: i, kind: 'planet', radius: 1, position: new Vector3( 0, 0, - 100 ), params: { orbitRadius: 10 }, name: 'b' + i } );
	const bodies = [ 0, 1, 2, 3, 4, 5, 6, 7 ].map( mk );
	const ctx = { dt: 1 / 60, bodies, camera: cam, selected: 5, hover: 3, width: W, height: H, internal: [ W, H ], name: ( b ) => b.name, sub: () => '' };
	const round = async () => {

		GPU.beginFrame();
		tp.record( W, H, bodies.length );
		GPU.submit();
		const f = tp.readback.frame;
		await until( () => tp.readback.frame > f && tp.latest, 4000 );

	};

	await round();
	const s3 = tp._body( 3 );
	check( 'tagpass: disc stats', s3 && s3.halves.length === 1 && Math.abs( s3.halves[ 0 ].cx - 60 ) < 0.6 && Math.abs( s3.halves[ 0 ].cy - 70 ) < 0.6 && s3.halves[ 0 ].x1 - s3.halves[ 0 ].x0 === 20, s3 ? `n ${ s3.halves[ 0 ].n } centroid ${ s3.halves[ 0 ].cx.toFixed( 2 ) }, ${ s3.halves[ 0 ].cy.toFixed( 2 ) }` : 'none' );
	tp.update( ctx ); // sets the split of body 5 for the next dispatch
	await round();
	const s5 = tp._body( 5 );
	check( 'tagpass: two images are split in halves', s5 && s5.halves.length === 2, s5 ? s5.halves.map( ( h ) => h.n ).join( ' + ' ) + ' pixels' : 'none' );
	let tags = [];
	for ( let i = 0; i < 60; i ++ ) tags = tp.update( ctx );
	const t5 = tags.find( ( t ) => t.index === 5 ), t3 = tags.find( ( t ) => t.index === 3 );
	check( 'tagpass: the bigger of two images carries the tag', t5 && Math.abs( t5.x - 186 ) < 1.5 && Math.abs( t5.y - 60 ) < 1.5, t5 ? `${ t5.x.toFixed( 1 ) }, ${ t5.y.toFixed( 1 ) } r ${ t5.r.toFixed( 1 ) }` : 'no tag' );
	check( 'tagpass: ring radius clamps 8..60, a 1 pixel body is skipped', t3 && t3.r >= 8 && t3.r <= 60 && ! tp.tags.some( ( t ) => t.index === 6 ), t3 ? `r ${ t3.r.toFixed( 1 ) }` : 'no tag; tags ' + JSON.stringify( tags.map( ( t ) => [ t.index, +t.x.toFixed( 1 ), +t.y.toFixed( 1 ), +t.r.toFixed( 1 ) ] ) ) + ' kept ' + [ ...tp._kept ] );

	// snap: a target 40 px below the disc finds the nearest hit pixel of its body
	tp._targets.set( 3, [ 60, 110 ] );
	await round();
	const sn = tp._body( 3 ).snap;
	check( 'tagpass: snap finds the nearest hit pixel within 40 px', sn && Math.abs( sn.x - 60 ) <= 1 && Math.abs( sn.y - 80 ) <= 1, sn ? `${ sn.x }, ${ sn.y }` : 'none' );
	tp._targets.clear();

	// the craft: where the scene depth is nearer than the tracer's, the pixel is not the body's
	const dTrace = new Texture( { label: 'test trace depth', width: W, height: H, format: 'r32float', usage: [ 'sample', 'copyDst' ], data: new Float32Array( W * H ).fill( 0.5 ) } );
	const dScene = new Float32Array( W * H ).fill( 0.5 );
	for ( let y = 0; y < H; y ++ ) for ( let x = 0; x < 60; x ++ ) dScene[ y * W + x ] = 0.9;
	tp.setDepth( dTrace, new Texture( { label: 'test scene depth', width: W, height: H, format: 'r32float', usage: [ 'sample', 'copyDst' ], data: dScene } ) );
	await round();
	const m3 = tp._body( 3 ), m5 = tp._body( 5 );
	const n3 = ( b ) => b ? b.halves.reduce( ( a, h ) => a + h.n, 0 ) : 0, x0 = Math.min( ...m3.halves.map( ( h ) => h.x0 ) );
	check( 'tagpass: pixels under the craft are ignored', Math.abs( n3( m3 ) - n3( s3 ) / 2 ) < 0.1 * n3( s3 ) && x0 >= 60 && n3( m5 ) < n3( s5 ), `body 3: ${ n3( s3 ) } -> ${ n3( m3 ) } pixels, x from ${ x0 }; body 5: ${ n3( s5 ) } -> ${ n3( m5 ) }` );
	tp.setDepth( null, null );

	// labels: the lower priority of two overlapping tags is dropped; a tag on a panel is hidden
	const t = ( index, x, y, extra = {} ) => ( { index, x, y, r: 10, dist: 100 + index, name: 'alpha-' + index, sub: 'r 12.0 M', selected: false, dim: false, ...extra } );
	const dctx = { camera: cam, bodies, hover: - 1, avoid: [] };
	const kept = tp._declutter( [ t( 4, 100, 60 ), t( 3, 104, 62, { selected: true } ) ], dctx );
	check( 'tagpass: overlapping labels, the selected one stays and the other is dropped', kept.length === 1 && kept[ 0 ].index === 3, kept.map( ( k ) => k.index ).join( ',' ) );
	const far = tp._declutter( [ t( 4, 30, 100 ), t( 3, 150, 20 ) ], dctx );
	check( 'tagpass: separate tags are all kept', far.length === 2, `${ far.length } kept` );
	const onPanel = tp._declutter( [ t( 4, 100, 60 ) ], { ...dctx, avoid: [ [ 90, 50, 130, 80 ] ] } );
	check( 'tagpass: a tag on a DOM panel is hidden', onPanel.length === 0, `${ onPanel.length } kept` );

}

// ------------------------------------------------------------------------------------ the app

async function run() {

	try {

		history.replaceState( null, '', '?mode=explore&ui=1' ); // these checks start in the free-fly view with the interface up ( the app default is the cockpit, interface hidden )
		await import( '../src/main.js' );
		await until( () => window.__app && window.__app.engine.frame > 20, 90000 );
		const app = window.__app;
		app.adaptive = false;
		app.setRenderScale( 1 );
		app.clockPaused = true; // bodies hold still while the checks look at them
		await frames( 60 );

		// boot
		const G = window.__gpu;
		check( 'boot: no WebGPU validation errors', G.errors.length === 0, G.errors.length ? G.errors.slice( 0, 3 ).join( ' | ' ) : `${ G.devices } device` );
		check( 'boot: no uncaught page errors', G.page.length === 0, G.page.length ? G.page.slice( 0, 3 ).join( ' | ' ) : 'none' );
		check( 'boot: no debug text by default', ! app.fpsEl && ! document.querySelector( '[style*="monospace"]' ), 'no fps overlay' );
		check( 'boot: sky 2048, seed 0', app.starfield.seed === 0 && app.starfield.size === 2048, `seed ${ app.starfield.seed }, size ${ app.starfield.size }` );

		// bodies listed
		const ui = app.ui;
		const q = ( s ) => ui.el.querySelector( s );
		const nOrig = ui.el.querySelectorAll( '.row' ).length;
		q( '[data-seg=fork]' ).click();
		const nFork = ui.el.querySelectorAll( '.row' ).length;
		q( '[data-seg=orig]' ).click();
		const nHome = app.home.repos.length; // the snapshot plus any repo the live GitHub list adds
		check( `list: all ${ nHome } repos listed`, nHome >= 30 && nOrig + nFork === nHome && q( '[data-count]' ).textContent.trim() === String( nHome ), `${ nOrig } originals + ${ nFork } forks, count ${ q( '[data-count]' ).textContent }` );
		check( `list: ${ nHome } bodies in the world`, app.world.bodies.filter( ( b ) => b.repo ).length === nHome, `${ app.world.bodies.length } bodies` );

		await tagPassUnit();

		// picking
		const qi = app.world.bodies.findIndex( ( b ) => b.repo && b.repo.name === 'quest-hud' );
		const qb = app.world.bodies[ qi ];
		const out = qb.position.clone().normalize();
		const eye = qb.position.clone().addScaledVector( out, 8 ).add( new Vector3( 0, 1, 0 ) );
		placeCamera( app, eye, qb.position );
		await frames( 6 );
		const [ cx, cy ] = projectCss( app, qb.position );
		pointer( app, 'pointerdown', cx, cy );
		pointer( app, 'pointerup', cx, cy );
		const sel = await until( () => app.selected === qi && ! ui.$.card.hidden, 6000 );
		const cardText = ui.$.card.textContent;
		check( 'pick: a click at the projected centre selects quest-hud and opens the card', sel && cardText.includes( 'quest-hud' ) && cardText.includes( qb.params.orbitRadius.toFixed( 1 ) ) && cardText.includes( 'Orbit radius' ), `selected ${ app.selected } of ${ qi }, at ${ cx.toFixed( 0 ) }, ${ cy.toFixed( 0 ) }, card ${ JSON.stringify( cardText.replace( /\s+/g, ' ' ).slice( 0, 90 ) ) }` );
		const phys = [ ...ui.$.card.querySelectorAll( '.g1 .val, .g2 .val, .g3 .val' ) ].map( ( e ) => e.textContent );
		check( 'pick: card shows orbit radius, clock rate and orbital speed', phys.length === 3 && phys.every( ( t ) => /\d/.test( t ) ), phys.join( ' | ' ) );

		// a click on empty space deselects
		placeCamera( app, eye, qb.position.clone().addScaledVector( out, 60 ) );
		await frames( 6 );
		pointer( app, 'pointerdown', innerWidth / 2, innerHeight / 2 );
		pointer( app, 'pointerup', innerWidth / 2 + 2, innerHeight / 2 );
		const desel = await until( () => app.selected === - 1 && ui.$.card.hidden, 6000 );
		check( 'pick: a click on empty space deselects', desel, `selected ${ app.selected }` );

		// the interface hidden only hides the chrome: a click still selects, G still opens the chart ( and loads the full galaxy )
		ui.setHidden( true );
		placeCamera( app, eye, qb.position );
		await frames( 6 );
		const [ hx, hy ] = projectCss( app, qb.position );
		pointer( app, 'pointerdown', hx, hy );
		pointer( app, 'pointerup', hx, hy );
		const selHidden = await until( () => app.selected === qi, 6000 );
		check( 'hidden: a click selects a planet while the interface is hidden', selHidden, `selected ${ app.selected } of ${ qi }, ui.hidden ${ ui.hidden }` );
		app.selectByName( null );
		ui.setHidden( true );
		await frames( 4 );
		const slice0 = app.galaxy.full;
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'g', bubbles: true } ) );
		const chartOpen = await until( () => ui.mode === 'galaxy', 4000 );
		const fullLoaded = await until( () => app.galaxy.full === true && app.galaxy.accounts.size > 1000, 40000 );
		check( 'hidden: G opens the chart while hidden, and the chart loads the full galaxy on demand', chartOpen && fullLoaded && slice0 === false, `mode ${ ui.mode }, full before ${ slice0 }, systems ${ app.galaxy.accounts.size }` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Escape', bubbles: true } ) );
		await frames( 4 );
		check( 'hidden: closing the chart puts the hidden interface back', ui.mode !== 'galaxy' && ui.hidden, `mode ${ ui.mode }, hidden ${ ui.hidden }` );
		ui.setHidden( false );
		app.selectByName( null );
		await frames( 4 );

		// tags on the real images ( labels are off on a first visit: key L turns them on )
		check( 'labels: off on a first visit', app.labels === false, `labels ${ app.labels }` );
		app.clockPaused = true; app.timeM = 0; // closing the chart ( above ) restarted the world clock: the bodies' phases then depend on the wall time, and a planet behind the hole is a lensed arc with no pixel under its centroid
		app.setLabels( true );
		app.selectByName( 'quest-hud' );
		placeCamera( app, new Vector3( 0, 6, 38 ), new Vector3( 0, 0, 0 ) );
		await frames( 40 );
		const tags = app.tags.slice();
		const rows = [];
		for ( const t of tags ) rows.push( [ t, await hitNear( app, t.x, t.y, t.index ) ] );
		const good = rows.filter( ( r ) => r[ 1 ] >= 0 && r[ 1 ] <= 6 );
		check( 'tags: at least 4 tags, each within 6 px of a hit pixel of its body', tags.length >= 4 && good.length === rows.length, `${ tags.length } tags (${ app.tagPass.mode }): ` + rows.map( ( r ) => `${ r[ 0 ].name }@${ r[ 0 ].x.toFixed( 0 ) },${ r[ 0 ].y.toFixed( 0 ) } ${ r[ 1 ] < 0 ? 'MISS' : r[ 1 ].toFixed( 1 ) }` ).join( '; ' ) );
		check( 'tags: ring radius within 8..60 px, forks dim', tags.every( ( t ) => t.r >= 8 && t.r <= 60 ) && tags.filter( ( t ) => app.world.bodies[ t.index ].kind === 'fork' ).every( ( t ) => t.dim ), tags.map( ( t ) => t.r.toFixed( 0 ) ).join( ' ' ) );
		const rects = tags.map( ( t ) => app.tagPass._rects( t, t.dir || 1, t.dy || 0 ) );
		let clash = 0;
		const pairs = [];
		for ( let i = 0; i < rects.length; i ++ ) for ( let j = i + 1; j < rects.length; j ++ ) if ( rects[ i ].some( ( a ) => rects[ j ].some( ( b ) => overlap( a, b ) ) ) ) { clash ++; pairs.push( `${ tags[ i ].name }(${ tags[ i ].dir },${ tags[ i ].dy }) x ${ tags[ j ].name }(${ tags[ j ].dir },${ tags[ j ].dy }) ${ JSON.stringify( rects[ i ].map( ( r ) => r.map( Math.round ) ) ) } ${ JSON.stringify( rects[ j ].map( ( r ) => r.map( Math.round ) ) ) } r ${ tags[ i ].r.toFixed( 1 ) } ${ tags[ j ].r.toFixed( 1 ) }` ); }
		const panels = app._panelRects();
		const onPanels = rects.filter( ( rs ) => rs.some( ( r ) => panels.some( ( p ) => overlap( r, p ) ) ) ).length;
		check( 'tags: no two labels overlap and none sits on a panel', clash === 0 && onPanels === 0 && panels.length > 0, `${ clash } overlaps, ${ onPanels } on ${ panels.length } panels ${ pairs.join( '; ') }` );

		// spin
		const isco0 = K.cpuParams.rIsco;
		const sp = q( '[data-spin]' );
		sp.value = '0.5';
		sp.dispatchEvent( new Event( 'input', { bubbles: true } ) );
		await frames( 3 );
		const isco1 = K.cpuParams.rIsco, want = K.isco( 0.5 );
		check( 'spin: slider 0.5 changes the ISCO of the CPU mirror', Math.abs( isco1 - want ) < 1e-6 && Math.abs( isco1 - isco0 ) > 0.5, `${ isco0.toFixed( 3 ) } -> ${ isco1.toFixed( 3 ) } (a=0.5: ${ want.toFixed( 3 ) })` );
		sp.value = '0.94';
		sp.dispatchEvent( new Event( 'input', { bubbles: true } ) );

		// H hides the DOM and the HUD layer: the pixel on a tag ring before and after
		app.engine.stop();
		await wait( 100 );
		const w = app.engine.width, h = app.engine.height;
		const outTex = new Texture( { label: 'test output', width: w, height: h, format: app.post.outputFormat, usage: [ 'render', 'copySrc', 'sample' ] } );
		app.post.outputTexture = outTex;
		const bgra = app.post.outputFormat.startsWith( 'bgra' );
		const shot = async () => {

			for ( let i = 0; i < 3; i ++ ) { app._frame( 1 / 60 ); await wait( 20 ); }
			return new Uint8Array( ( await readTexture( outTex ) ).data );

		};

		const dpr = w / innerWidth;
		const before = await shot();
		const sel1 = app.tags.find( ( t ) => t.selected ) || app.tags[ 0 ];
		const px = ( sel1.x + sel1.r ) * dpr, py = sel1.y * dpr;
		const lumBefore = around( before, w, bgra, px, py );
		app.setLabels( false ); // H alone: the labels have their own key and stay up through H when on
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'h', bubbles: true } ) );
		await wait( 450 );
		const after = await shot();
		const lumAfter = around( after, w, bgra, px, py );
		const domHidden = ui.hidden && ui.el.classList.contains( 'is-hidden' ) && getComputedStyle( ui.el.querySelector( '.layer' ) ).opacity === '0';
		check( 'hide: H hides the DOM layer and the HUD layer', domHidden && app.hud.hidden === true && ! app.hud._drawn && !! sel1, `ui.hidden ${ ui.hidden }, hud.hidden ${ app.hud.hidden }, hud drawn ${ app.hud._drawn }` );
		check( 'hide: the pixel on the tag ring goes dark', lumBefore > lumAfter + 25, `luminance ${ lumBefore.toFixed( 0 ) } -> ${ lumAfter.toFixed( 0 ) } at ${ px.toFixed( 0 ) }, ${ py.toFixed( 0 ) }` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'h', bubbles: true } ) );
		await wait( 100 );
		app.setLabels( true );
		app.post.outputTexture = null;
		app.engine.start( ( dt ) => app._frame( dt ) );
		await frames( 10 );

		// fly: the explore camera glides to about 6 radii and keeps tracking
		app.selectByName( null );
		app.clockPaused = false;
		placeCamera( app, new Vector3( 0, 6, 38 ), new Vector3( 0, 0, 0 ) );
		await frames( 4 );
		const fi = app.world.bodies.findIndex( ( b ) => b.repo && b.repo.name === 'vLLMForge' );
		const fb = app.world.bodies[ fi ];
		const d0 = app.camera.position.distanceTo( fb.position );
		ui.cb.onFly( 'vLLMForge' );
		await wait( 3100 );
		const d3 = app.camera.position.distanceTo( fb.position );
		await wait( 1500 );
		const d45 = app.camera.position.distanceTo( fb.position );
		check( 'fly: within 10 body radii after 3 s', d3 < 10 * fb.radius, `start ${ d0.toFixed( 1 ) }, 3 s ${ d3.toFixed( 2 ) } = ${ ( d3 / fb.radius ).toFixed( 1 ) } radii` );
		check( 'fly: keeps tracking the moving body', d45 < 8 * fb.radius, `${ ( d45 / fb.radius ).toFixed( 1 ) } radii at 4.6 s` );
		app.clockPaused = true;

		// keys typed in the search field do not move the camera
		const search = q( '[data-search]' );
		app._fly = null;
		search.focus();
		const pos0 = app.camera.position.clone();
		for ( const code of [ 'KeyW', 'KeyA', 'KeyD', 'KeyE' ] ) window.dispatchEvent( new KeyboardEvent( 'keydown', { code, key: code.slice( 3 ).toLowerCase(), bubbles: true } ) );
		search.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyW', key: 'w', bubbles: true } ) );
		await wait( 500 );
		for ( const code of [ 'KeyW', 'KeyA', 'KeyD', 'KeyE' ] ) window.dispatchEvent( new KeyboardEvent( 'keyup', { code, bubbles: true } ) );
		const moved = app.camera.position.distanceTo( pos0 );
		search.blur();
		check( 'keys: a focused search field blocks camera keys', moved < 0.05, `moved ${ moved.toFixed( 4 ) }` );

		// ship mode and the lost state
		app.setMode( 'chase' );
		await frames( 20 );
		check( 'ship: UI in ship mode, HUD fed from the flight model', ui.mode === 'ship' && app.hud._drawn, `ui ${ ui.mode }, hud drawn ${ app.hud._drawn }` );
		app.flight.setPose( { world: [ 0, 0, 2.2 ], beta: 0.2, dir: [ 0, 0, - 1 ] } );
		const lost = await until( () => ui.mode === 'lost', 15000 );
		check( 'lost: the lost screen appears when the ship crosses', lost, `ui ${ ui.mode }, flight ${ app.flight.state }` );
		ui.el.querySelector( '[data-a=return]' ).click();
		await frames( 10 );
		check( 'lost: Return goes back to chase mode', app.mode === 'chase' && ui.mode === 'ship' && app.flight.state === 'flying', `mode ${ app.mode }, ui ${ ui.mode }, flight ${ app.flight.state }` );
		app.setMode( 'explore' );

		// planet labels ( key L ): explore, chase and cockpit; persisted; off hides them everywhere
		const keyEv = ( type, code ) => window.dispatchEvent( new KeyboardEvent( type, { code, key: code.replace( 'Key', '' ).toLowerCase(), bubbles: true } ) );
		const tap = async ( code ) => { keyEv( 'keydown', code ); await frames( 2 ); keyEv( 'keyup', code ); await frames( 2 ); };
		check( 'labels: on after L, persisted under ru.labels', app.labels === true && localStorage.getItem( 'ru.labels' ) === '1', `labels ${ app.labels }, stored ${ localStorage.getItem( 'ru.labels' ) }` );
		app.setMode( 'chase' );
		app.flight.setPose( { world: [ 0, 4, 40 ], beta: 0, dir: [ 0, 0, - 1 ] } );
		app.clockPaused = true;
		const chaseTags = await until( () => app.tags.length > 0, 8000 );
		check( 'labels: tags show in the chase view', chaseTags, `${ app.tags.length } tags` );
		const rgb = app.hud.tagLayer ? app.hud.tagLayer.count : 0;
		check( 'labels: the HUD draws the rings in the chase view', rgb > 0, `${ rgb } tag instances` );
		app.setMode( 'cockpit' );
		const ckTags = await until( () => app.tags.length > 0, 8000 );
		const screensPx = app._cockpitRects();
		let ckClash = 0;
		for ( const t of app.tags ) for ( const r of app.tagPass._rects( t, t.dir || 1, t.dy || 0 ) ) for ( const sr of screensPx ) if ( overlap( r, sr ) ) ckClash ++;
		check( 'labels: tags show in the cockpit and stay off the dashboard screens', ckTags && screensPx.length > 0 && ckClash === 0, `${ app.tags.length } tags, ${ screensPx.length } screen rects, ${ ckClash } overlaps` );
		await tap( 'KeyL' );
		check( 'labels: L switches them off in the cockpit and stores 0', app.labels === false && localStorage.getItem( 'ru.labels' ) === '0' && app.tags.length === 0, `labels ${ app.labels }, stored ${ localStorage.getItem( 'ru.labels' ) }, ${ app.tags.length } tags` );
		app.setMode( 'chase' );
		await frames( 20 );
		const offChase = app.tags.length;
		app.setMode( 'explore' );
		await frames( 20 );
		check( 'labels: off hides them in chase and explore too', offChase === 0 && app.tags.length === 0, `chase ${ offChase }, explore ${ app.tags.length }` );
		await tap( 'KeyL' );
		const backOn = await until( () => app.tags.length > 0, 8000 );
		check( 'labels: L again brings them back', app.labels === true && localStorage.getItem( 'ru.labels' ) === '1' && backOn, `labels ${ app.labels }, ${ app.tags.length } tags` );
		ui.setHidden( true );
		await frames( 10 );
		check( 'labels: they stay on while the interface is hidden ( L is the only switch )', app.tags.length > 0 && app.hud.tagLayer.count > 0 && app.hud.hidden === true, `${ app.tags.length } tags, tag layer ${ app.hud.tagLayer.count }` );
		ui.setHidden( false );

		// view switches keep the orientation: what is ahead stays ahead and the same way up ( 1 cockpit, 2 chase, 3 explore ), no frame turns over 30 degrees
		{

			const fu = () => { app.camera.updateMatrixWorld(); return [ new Vector3( 0, 0, - 1 ).applyQuaternion( app.camera.quaternion ), new Vector3( 0, 1, 0 ).applyQuaternion( app.camera.quaternion ) ]; };
			const deg = ( a, b ) => a.angleTo( b ) * 180 / Math.PI;
			const settle = async ( mode ) => { app.setMode( mode ); await frames( 8 ); };
			const pose = async ( mode, eu ) => {

				// a deliberate heading with pitch and roll in the view we start from
				if ( mode === 'explore' ) { await settle( 'explore' ); app.fly.setPose( new Vector3( 5, 3, 30 ), eu.y, eu.x, eu.z ); } else { await settle( mode ); app.ship.quaternion.setFromEuler( eu ); app.shipControl.omega.set( 0, 0, 0 ); }
				// the chase camera trails a sudden heading change ( a slerp ): start from the settled view
				let last = fu()[ 0 ];
				for ( let i = 0; i < 400; i ++ ) { await frames( 2 ); const f = fu()[ 0 ]; const moved = deg( last, f ); last = f; if ( moved < 0.01 && i > 3 ) break; }

			};

			const names = { cockpit: 1, chase: 2, explore: 3 };
			const pairs = [ [ 'cockpit', 'chase' ], [ 'chase', 'cockpit' ], [ 'chase', 'explore' ], [ 'explore', 'chase' ], [ 'cockpit', 'explore' ], [ 'explore', 'cockpit' ] ];
			const eus = [ new Euler( 0.3, 0.8, 0.5, 'YXZ' ), new Euler( - 0.4, - 2.4, 2.9, 'YXZ' ), new Euler( 0.1, 3.0, 0, 'YXZ' ) ];
			const rows = [];
			let worstF = 0, worstU = 0, worstStep = 0;
			for ( const [ a, b ] of pairs ) for ( const eu of eus ) {

				await pose( a, eu );
				const [ f0, u0 ] = fu();
				let prev = f0.clone();
				app.setMode( b );
				let step = 0;
				for ( let i = 0; i < 40; i ++ ) { await frames( 1 ); const [ f ] = fu(); step = Math.max( step, deg( prev, f ) ); prev.copy( f ); }
				const [ f1, u1 ] = fu();
				const df = deg( f0, f1 ), du = deg( u0, u1 );
				worstF = Math.max( worstF, df ); worstU = Math.max( worstU, du ); worstStep = Math.max( worstStep, step );
				rows.push( `${ names[ a ] }->${ names[ b ] } fwd ${ df.toFixed( 2 ) } up ${ du.toFixed( 2 ) } step ${ step.toFixed( 2 ) }` );

			}

			// C cycles explore -> chase -> cockpit -> explore: the orientation holds around the whole loop
			await pose( 'explore', eus[ 1 ] );
			const [ fc, uc ] = fu();
			let cycF = 0, cycU = 0, cycStep = 0, pf = fc.clone();
			for ( let k = 0; k < 3; k ++ ) {

				app.cycleMode();
				for ( let i = 0; i < 30; i ++ ) { await frames( 1 ); const [ f ] = fu(); cycStep = Math.max( cycStep, deg( pf, f ) ); pf.copy( f ); }
				if ( k === 2 ) { const [ f, u ] = fu(); cycF = deg( fc, f ); cycU = deg( uc, u ); }

			}

			check( 'views: every switch ( 1, 2, 3 in both directions ) keeps forward within 5 degrees and up within 10, no frame turns over 30', worstF < 5 && worstU < 10 && worstStep < 30 && cycF < 5 && cycU < 10 && cycStep < 30, `worst fwd ${ worstF.toFixed( 2 ) }, up ${ worstU.toFixed( 2 ) }, step ${ worstStep.toFixed( 2 ) }; C loop fwd ${ cycF.toFixed( 2 ) } up ${ cycU.toFixed( 2 ) } step ${ cycStep.toFixed( 2 ) }; ` + rows.join( '; ' ) );

		}

		// ship controls: arrows steer in every view, S is reverse thrust
		for ( const view of [ 'chase', 'cockpit' ] ) {

			app.setMode( view );
			app.flight.setPose( { world: [ 0, 4, 40 ], beta: 0, dir: [ 0, 0, - 1 ] } );
			await frames( 10 );
			const q0 = app.ship.quaternion.clone();
			keyEv( 'keydown', 'ArrowRight' );
			await until( () => Math.abs( app.shipControl.omega.y ) > 0.02, 40000 ); // the jets spool the rate up at about 4 deg/s^2 ( the frame loop may run slowly under load )
			const yawOmega = app.shipControl.omega.y;
			keyEv( 'keyup', 'ArrowRight' );
			await until( () => Math.abs( app.shipControl.omega.y ) < 1e-6, 90000 ); // the damper brings it back to rest
			keyEv( 'keydown', 'ArrowUp' );
			await until( () => Math.abs( app.shipControl.omega.x ) > 0.02, 40000 );
			const pitchOmega = app.shipControl.omega.x;
			keyEv( 'keyup', 'ArrowUp' );
			await until( () => Math.abs( app.shipControl.omega.x ) < 1e-6, 90000 );
			check( `ship: arrow keys pitch and yaw in the ${ view } view ( Up pushes the nose down ), rate-limited to 15 deg/s`, yawOmega < - 0.02 && pitchOmega < - 0.02 && Math.abs( yawOmega ) <= 15 * Math.PI / 180 + 1e-9 && Math.abs( pitchOmega ) <= 15 * Math.PI / 180 + 1e-9 && q0.angleTo( app.ship.quaternion ) > 0.003, `yaw rate ${ yawOmega.toFixed( 3 ) }, pitch rate ${ pitchOmega.toFixed( 3 ) }, turned ${ q0.angleTo( app.ship.quaternion ).toFixed( 3 ) } rad` );

		}

		const selBefore = app.selected;
		keyEv( 'keydown', 'KeyS' );
		await until( () => app._flightCtl.throttle < - 0.02, 40000 ); // the engine spools toward full over about 2 s
		const thr = app._flightCtl.throttle;
		const shiftOn = ( keyEv( 'keydown', 'ShiftLeft' ), await frames( 3 ), app._flightCtl.afterburner );
		keyEv( 'keyup', 'ShiftLeft' );
		keyEv( 'keyup', 'KeyS' );
		check( 'ship: S commands reverse thrust ( a spooled negative throttle ), Shift adds the afterburner', thr < 0 && thr >= - 1 && shiftOn === true, `throttle ${ thr }, afterburner ${ shiftOn }` );
		// walking: a proximity prompt near TARS, E talks ( not while the voice is Loading ), a click does not
		{

			app.setMode( 'cockpit' );
			app.flight.setPose( { world: [ 0, 4, 40 ], beta: 0, dir: [ 0, 0, - 1 ] } );
			await frames( 10 );
			const ck = app.cockpit;
			let talks = 0;
			const realTalk = ck.onTarsClick;
			ck.onTarsClick = () => { talks ++; };
			app.setWalking( true );
			const stand = ( dx, yaw ) => { ck.feet.set( TARS.base.x + dx, TARS.base.y, TARS.base.z ); ck.walkYaw = yaw; ck.walkPitch = 0; };
			const pill = () => ( { on: app.ui.$.ix.dataset.show === 'on', text: app.ui.$.ixt.textContent } );
			stand( - 1.0, - Math.PI / 2 ); // one metre in front of him, facing him
			await frames( 12 );
			const near = pill(), tgt = ck.interactTarget();
			check( 'interact: near Tars and facing him the pill appears, "Loading" until his voice is ready, then "Talk to TARS"', tgt && tgt.name === 'tars' && near.on && ( near.text === 'Talk to TARS' || near.text === 'Loading' ), `${ tgt && tgt.name } ${ tgt && tgt.dist.toFixed( 2 ) } m, pill ${ JSON.stringify( near ) }` );
			{

				// his model: public/tars/tars.glb, eight segments and a display; nothing turns, and the segments shift only while audio plays
				const deg = 180 / Math.PI, sc = ck.screens.tars;
				const model = await ck.loadTarsModel();
				const segs = ck.rig.segments, s0 = segs[ 0 ];
				sc.queue.length = 0;
				for ( let i = 0; i < 120; i ++ ) ck._tarsMotion( 0.05 );
				const rest = ck.rig.pose.turn * deg, restPos = s0 ? s0.mesh.position.clone() : null, restQ = s0 ? s0.mesh.quaternion.clone() : null;
				sc.push( 'a text push with no audio' );
				sc.say( 'another text push with no audio' );
				for ( let i = 0; i < 120; i ++ ) ck._tarsMotion( 0.05 );
				const pushed = ck.rig.amp, stillAfterPush = s0 && s0.mesh.position.distanceTo( restPos ) < 1e-9;
				sc.beginSpeech( 'audio is playing' ); sc.setLevel( 0.6 );
				let maxMove = 0, maxTurn = 0;
				for ( let i = 0; i < 120; i ++ ) { ck._tarsMotion( 0.05 ); maxMove = Math.max( maxMove, s0.mesh.position.distanceTo( restPos ) ); maxTurn = Math.max( maxTurn, s0.mesh.quaternion.angleTo( restQ ) * deg ); }
				const talkingAmp = ck.rig.amp;
				sc.endSpeech();
				for ( let i = 0; i < 160; i ++ ) ck._tarsMotion( 0.05 );
				const names = model ? model.meshes.map( ( m ) => m.node ) : [];
				check( 'tars: the glb is loaded, eight segment nodes and a display, no procedural robot left', !! model && new Set( segs.map( ( s ) => s.i + '' + s.sign ) ).size === 8 && !! model.display && names.includes( 'tars_display' ) && TARS.h === 1.83 && ! ck.tarsHead && ! ck.ship.parts.cockpit_tars && ! ck.meshes.tars, `segment meshes ${ segs.length }, meshes ${ names.length }` );
				check( 'tars: no motion at rest or on a text push, a few centimetres and degrees while audio plays, settles after', rest === 0 && pushed === 0 && stillAfterPush && talkingAmp > 0.99 && maxMove > 0.002 && maxMove <= 0.03 && maxTurn > 0.5 && maxTurn <= 5 && ck.rig.amp === 0 && s0.mesh.position.distanceTo( restPos ) < 1e-6, `rest ${ rest }, after push amp ${ pushed }, move ${ maxMove.toFixed( 4 ) } m, turn ${ maxTurn.toFixed( 2 ) } deg` );

			}

			const w = innerWidth / 2, h = innerHeight / 2;
			pointer( app, 'pointerdown', w, h );
			pointer( app, 'pointerup', w, h );
			await frames( 6 );
			check( 'interact: a click on the canvas does not talk to Tars', talks === 0, 'talks ' + talks );
			stand( - 1.0, - Math.PI / 2 + 1.2 ); // the same spot, turned 69 degrees away
			await frames( 12 );
			const turned = ck.interactTarget();
			check( 'interact: looking well away from him ( over 35 degrees ) hides the pill', ! turned && app.ui.$.ix.dataset.show === 'off', JSON.stringify( turned ) );
			stand( - 2.2, - Math.PI / 2 ); // 2.2 m back, facing him: out of reach
			await frames( 12 );
			const far = ck.interactTarget();
			check( 'interact: farther than 1.6 m the pill is gone', ! far && app.ui.$.ix.dataset.show === 'off', JSON.stringify( far ) );
			stand( - 1.0, - Math.PI / 2 );
			{

				// while his voice loads the pill reads Loading with no key hint, and E does nothing
				const realLoading = ck.tarsLoading;
				ck.tarsLoading = () => true;
				await frames( 12 );
				const lp = { text: app.ui.$.ixt.textContent, state: app.ui.$.ix.dataset.state, kbd: getComputedStyle( app.ui.$.ix.querySelector( 'kbd' ) ).display };
				await tap( 'KeyE' );
				check( 'interact: while the voice loads the pill reads Loading, shows no key hint, and E does nothing', lp.text === 'Loading' && lp.state === 'loading' && lp.kbd === 'none' && talks === 0, JSON.stringify( lp ) + ' talks ' + talks );
				ck.tarsLoading = realLoading;
				for ( let i = 0; i < 400 && app.tarsVoice && app.tarsVoice.loading; i ++ ) await frames( 3 );
				await frames( 12 );
				check( 'interact: once the manifest and greeting are decoded the pill reads Talk to TARS', app.ui.$.ixt.textContent === 'Talk to TARS' && app.ui.$.ix.dataset.state === 'ready', app.ui.$.ixt.textContent );

			}

			const kd = app.ui.$.ix.dataset.show === 'on';
			await tap( 'KeyE' );
			check( 'interact: E opens his conversation', kd && talks === 1, 'talks ' + talks );
			stand( - 2.2, - Math.PI / 2 );
			await frames( 12 );
			await tap( 'KeyE' );
			check( 'interact: E with nothing in reach does nothing', talks === 1, 'talks ' + talks );
			stand( - 1.0, - Math.PI / 2 );
			keyEv( 'keydown', 'KeyE' );
			await frames( 6 );
			const heldFly = app.fly.velocity.lengthSq();
			keyEv( 'keyup', 'KeyE' );
			app.setWalking( false );
			ck.onTarsClick = realTalk;
			app.setMode( 'explore' );
			await frames( 10 );
			const y0 = app.camera.position.y;
			keyEv( 'keydown', 'KeyE' );
			await frames( 30 );
			const y1 = app.camera.position.y;
			keyEv( 'keyup', 'KeyE' );
			check( 'interact: walking E is not the free camera\'s Up, and in explore E still lifts it', heldFly === 0 && y1 > y0 + 0.01, `walking E leaves the free camera at rest ( speed ${ heldFly } ), explore y ${ y0.toFixed( 3 ) } -> ${ y1.toFixed( 3 ) }` );

		}

		// regression: the map owns the pointer, and the reset dialog owns the keys; the mode label names every mode
		{

			const label = () => app.ui.$.modename.textContent;
			const seen = {};
			app.setMode( 'explore' ); await frames( 6 ); seen.explore = label();
			app.setMode( 'chase' ); await frames( 6 ); seen.chase = label();
			app.setMode( 'cockpit' ); await frames( 6 ); seen.cockpit = label();
			app.setWalking( true ); await frames( 6 ); seen.walking = label();
			const ck = app.cockpit;
			let locks = 0, ups = 0;
			const realLock = app.input.requestLock, realUp = ck.pointerUp;
			app.input.requestLock = () => { locks ++; };
			ck.pointerUp = ( ...a ) => { ups ++; return realUp.apply( ck, a ); };
			const canvas = app.engine.canvas;
			const mouse = ( type ) => canvas.dispatchEvent( new PointerEvent( type, { clientX: 200, clientY: 200, button: 0, pointerType: 'mouse', bubbles: true, pointerId: 7 } ) );
			mouse( 'pointerdown' ); mouse( 'pointerup' );
			const openLocks = locks, openUps = ups;
			app.nav.toggleMap(); await frames( 6 ); seen.map = label();
			locks = 0; ups = 0;
			mouse( 'pointerdown' ); mouse( 'pointerup' );
			check( 'map: cockpit pointer handlers are idle while the map is open ( no screen click, no pointer lock )', app.nav.map.active && locks === 0 && ups === 0 && openLocks === 1 && openUps === 1, `closed: ${ openLocks } lock, ${ openUps } up; map open: ${ locks } lock, ${ ups } up` );
			app.nav.toggleMap(); await frames( 6 );
			app.input.requestLock = realLock; ck.pointerUp = realUp;
			app.setWalking( false );
			check( 'mode label: Explore, Chase, Cockpit, Walking, Map', seen.explore === 'Explore' && seen.chase === 'Chase' && seen.cockpit === 'Cockpit' && seen.walking === 'Walking' && seen.map === 'Map', JSON.stringify( seen ) );
			app.setMode( 'chase' ); await frames( 6 );
			app.ui.openReset(); await frames( 2 );
			await tap( 'KeyM' ); await tap( 'KeyT' ); await tap( 'Period' );
			const under = { map: app.nav.map.active, hold: app.nav.hold.mode, warp: app.flight.warpLevel };
			app.ui.closeReset( false ); await frames( 2 );
			await tap( 'KeyM' );
			const after = app.nav.map.active;
			await tap( 'KeyM' );
			check( 'reset dialog: M, T and the warp keys are dead under it and live again after', ! under.map && under.hold === 'off' && under.warp === 1 && after === true && ! app.nav.map.active, `under ${ JSON.stringify( under ) }, M after close opens the map: ${ after }` );

		}

		// regression: no input for 30 s in the ship view means no throttle, no RCS, no growing plume and no thrust sound
		{

			app.setMode( 'chase' );
			app.flight.setPose( { world: [ 0, 4, 40 ], beta: 0, dir: [ 0, 0, - 1 ] } );
			await frames( 20 );
			const realAudio = app.audio, heard = [];
			app.audio = { started: true, update: ( st ) => heard.push( st.thrust ) }; // the real _audioFrame feeds this stand-in
			const rec = [], t0 = performance.now();
			while ( performance.now() - t0 < 30000 ) {

				await frames( 1 );
				const p = app.ship.plumes;
				rec.push( { t: ( performance.now() - t0 ) / 1000, thr: app.ship.throttle, rcs: Math.max( Math.abs( app.shipControl.rcs.x ), Math.abs( app.shipControl.rcs.y ), Math.abs( app.shipControl.rcs.z ) ), len: p.length ? Math.max( ...p.map( ( m ) => m.scale.z ) ) : 0, shown: p.filter( ( m ) => m.visible ).length + app.ship.throats.filter( ( m ) => m.visible ).length } );

			}

			app.audio = realAudio;
			const maxThr = Math.max( ...rec.map( ( r ) => r.thr ) ), maxRcs = Math.max( ...rec.map( ( r ) => r.rcs ) ), maxHeard = Math.max( ...heard );
			const lenEarly = Math.max( ...rec.filter( ( r ) => r.t < 5 ).map( ( r ) => r.len ) ), lenLate = Math.max( ...rec.filter( ( r ) => r.t > 25 ).map( ( r ) => r.len ) );
			check( 'ship idle: 30 s with no input shows zero throttle and no RCS firing', maxThr === 0 && maxRcs < 0.01, `max throttle ${ maxThr }, max rcs ${ maxRcs }, ${ rec.length } frames` );
			const maxShown = Math.max( ...rec.map( ( r ) => r.shown ) );
			check( 'ship idle: plumes and throat glow are hidden at zero throttle for the whole 30 s', maxShown === 0 && lenLate <= lenEarly * 1.02 + 1e-6, `${ maxShown } plume or throat meshes visible, length ${ lenEarly.toFixed( 4 ) } -> ${ lenLate.toFixed( 4 ) }` );
			check( 'ship idle: no thrust audio level is sent', heard.length > 100 && maxHeard === 0, `${ heard.length } audio frames, max thrust ${ maxHeard }` );

		}

		// regression: after a reset ( R, Enter ) the craft sits still in attitude and its motion reads as forward travel: the nose is along
		// the orbital velocity, no spin carried over, no hold left engaged, nothing yaws on its own
		{

			app.setMode( 'chase' );
			await frames( 10 );
			const sc = app.shipControl;
			sc.omega.set( 0.3, 0.4, 0.2 ); sc.stick.set( 0.6, - 0.6, 0 ); sc.engine = 0.7; app.nav.hold.mode = 'retrograde'; // a ship that was turning, firing and holding
			app.ui.openReset(); await frames( 2 );
			window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'Enter', key: 'Enter', bubbles: true } ) ); await frames( 2 ); // the real dialog path: Enter confirms
			await frames( 6 );
			const noseOf = () => new Vector3( 0, 0, - 1 ).applyQuaternion( app.ship.quaternion );
			const p0 = app.ship.position.clone(), n0 = noseOf();
			let maxOmega = 0, maxEngine = 0;
			const t0 = performance.now();
			let mid = null;
			while ( performance.now() - t0 < 5000 ) {

				await frames( 1 );
				maxOmega = Math.max( maxOmega, sc.omega.length() );
				maxEngine = Math.max( maxEngine, Math.abs( sc.engine ) );
				if ( ! mid && performance.now() - t0 > 600 ) mid = app.ship.position.clone();

			}

			const n1 = noseOf(), travel = mid.clone().sub( p0 ).normalize();
			const turned = n0.angleTo( n1 ) * 180 / Math.PI, offMotion = n0.angleTo( travel ) * 180 / Math.PI;
			check( 'reset: 5 s with no input, the nose does not turn and the angular rate stays zero', turned < 0.5 && maxOmega === 0 && maxEngine === 0 && app.nav.hold.mode === 'off', `nose turned ${ turned.toFixed( 3 ) } deg, max angular rate ${ maxOmega }, max engine ${ maxEngine }, hold ${ app.nav.hold.mode }` );
			check( 'reset: the nose points along the direction of travel ( the start reads as forward flight )', offMotion < 2, `${ offMotion.toFixed( 2 ) } deg between the nose and the motion over the first 0.6 s` );

		}

		// free look ( F in chase ): no engine, no speed change, no warp or hold keys, the craft does not turn while the camera orbits; F again gives the controls back
		{

			app.setMode( 'chase' );
			await frames( 20 );
			const key = ( type, code ) => window.dispatchEvent( new KeyboardEvent( type, { code, key: code.replace( 'Key', '' ).toLowerCase(), bubbles: true } ) );
			const tap = async ( code ) => { key( 'keydown', code ); await frames( 2 ); key( 'keyup', code ); await frames( 2 ); };
			const sc = app.shipControl, fl = app.shipCamera.free;
			app.flight.warpLevel = 1;
			sc.engine = 0.8; // a burn in progress when F is pressed
			await tap( 'KeyF' );
			const on = fl.on, engineAtOnce = sc.engine;
			const q0 = app.ship.quaternion.clone(), s0 = app.flight.speedC, hold0 = app.nav.hold.mode;
			key( 'keydown', 'KeyW' ); key( 'keydown', 'ShiftLeft' );
			let maxEngine = 0;
			for ( let i = 0; i < 90; i ++ ) { app.input.look.x += 6; app.input.look.y += 2; await frames( 1 ); maxEngine = Math.max( maxEngine, Math.abs( sc.engine ) ); }
			await tap( 'Period' ); await tap( 'Comma' ); await tap( 'Period' ); await tap( 'KeyY' ); // a hold key ( prograde )
			key( 'keyup', 'KeyW' ); key( 'keyup', 'ShiftLeft' );
			const turned = app.ship.quaternion.angleTo( q0 ) * 180 / Math.PI, dSpeed = Math.abs( app.flight.speedC - s0 );
			check( 'free look: W and the afterburner give no engine spool ( cut at once ), no speed change, the craft does not turn', on && engineAtOnce === 0 && maxEngine === 0 && dSpeed < 1e-4 && turned < 0.01, `on ${ on }, engine at F ${ engineAtOnce }, max ${ maxEngine }, speed change ${ dSpeed.toExponential( 2 ) } c, turned ${ turned.toFixed( 4 ) } deg` );
			check( 'free look: Period and Comma leave the warp level, a hold key leaves the hold', app.flight.warpLevel === 1 && app.nav.hold.mode === hold0, `warp ${ app.flight.warpLevel }, hold ${ app.nav.hold.mode }` );
			await tap( 'KeyF' );
			await frames( 20 );
			key( 'keydown', 'KeyW' );
			let spun = 0;
			for ( let i = 0; i < 60; i ++ ) { await frames( 1 ); spun = Math.max( spun, sc.engine ); }
			key( 'keyup', 'KeyW' );
			check( 'free look: F again gives the controls back ( W spools the engine )', ! fl.on && spun > 0.2, `free ${ fl.on }, engine reached ${ spun.toFixed( 2 ) }` );
			await frames( 150 ); // let the spool fall

		}

		// the same reset made in explore: the free camera looks elsewhere, and the first chase view still shows the nose along the orbital velocity
		{

			app.setMode( 'explore' );
			await frames( 10 );
			app.fly.setPose( new Vector3( 12, 9, - 20 ), 2.2, - 0.3 ); // a heading nowhere near the orbit
			await frames( 3 );
			app.ui.openReset(); await frames( 2 );
			window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'Enter', key: 'Enter', bubbles: true } ) ); await frames( 2 );
			await frames( 4 );
			app.fly.setPose( new Vector3( 12, 9, - 20 ), 2.2, - 0.3 ); // the free camera flies about after the reset, before the view switch
			await frames( 3 );
			app.setMode( 'chase' );
			await frames( 3 );
			const noseOf = () => new Vector3( 0, 0, - 1 ).applyQuaternion( app.ship.quaternion );
			const p0 = app.ship.position.clone(), n0 = noseOf();
			await new Promise( ( r ) => setTimeout( r, 700 ) );
			await frames( 2 );
			const travel = app.ship.position.clone().sub( p0 ).normalize();
			const off = n0.angleTo( travel ) * 180 / Math.PI;
			check( 'reset in explore, then chase: the nose is along the orbital velocity, not the free camera heading', app.mode === 'chase' && off < 2, `${ off.toFixed( 2 ) } deg between the nose and the motion; mode ${ app.mode }` );

		}

		app.setMode( 'explore' );
		app.clockPaused = true;
		await frames( 5 );

		// no WebGPU: the fallback in an iframe, with a device counter
		const frame = document.createElement( 'iframe' );
		frame.style.cssText = 'position:fixed;left:-2000px;width:1280px;height:800px';
		frame.src = '/test/app.html?probe=nogpu&nogpu=1';
		document.body.appendChild( frame );
		const got = await until( () => frame.contentWindow && frame.contentWindow.__probe, 30000 );
		const pr = got ? frame.contentWindow.__probe : null;
		check( 'nogpu: the fallback lists every repo and creates no GPUDevice', pr && pr.missing === 0 && pr.links >= pr.snap && pr.devices === 0 && pr.adapters === 0 && pr.canvases === 0, pr ? `${ pr.links } links (${ pr.snap } in the snapshot, ${ pr.missing } missing), ${ pr.devices } devices, ${ pr.adapters } adapter requests, ${ pr.canvases } canvases` : 'no result' );
		frame.remove();

		// the whole run
		check( 'end: still no validation errors or uncaught errors', G.errors.length === 0 && G.page.length === 0, `${ G.errors.length } validation, ${ G.page.length } page: ${ [ ...G.errors, ...G.page ].slice( 0, 3 ).join( ' | ' ) }` );
		window.__result = { checks };

	} catch ( e ) {

		console.error( e );
		window.__result = { checks, error: String( e && e.stack || e ) };

	}

}

if ( params.get( 'probe' ) === 'nogpu' ) {

	// location.search carries nogpu=1 for main.js
	await import( '../src/main.js' );
	await until( () => document.querySelectorAll( '.ru-fall a.it' ).length > 0, 15000 );
	// the live GitHub list can add repos past the snapshot, so every snapshot repo must be listed, not an exact count
	const names = new Set( [ ...document.querySelectorAll( '.ru-fall a.it b' ) ].map( ( b ) => b.textContent ) );
	const snap = await ( await fetch( './data/home.json' ) ).json();
	window.__probe = { links: names.size, snap: snap.repos.length, missing: snap.repos.filter( ( r ) => ! names.has( r.name ) ).length, devices: window.__gpu.devices, adapters: window.__gpu.adapters, canvases: document.querySelectorAll( 'canvas' ).length };

} else run();
