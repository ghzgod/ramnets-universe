// Wormhole travel: the dt-driven jump ( dive, throat, emerge ), the system swap, the interface that follows it, Home, the
// rate-limit error, the view keys and the cockpit's quiet in-frame HUD. Run: node test/run.mjs travel
const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const until = async ( fn, ms = 8000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { if ( await fn() ) return true; await wait( 30 ); } return false; };
const key = ( code, k ) => { window.dispatchEvent( new KeyboardEvent( 'keydown', { code, key: k, bubbles: true } ) ); window.dispatchEvent( new KeyboardEvent( 'keyup', { code, key: k, bubbles: true } ) ); };
const names = ( app ) => app.world.bodies.filter( ( b ) => b.kind === 'planet' || b.kind === 'fork' ).map( ( b ) => b.repo.name ).sort().join( ',' );
const LIMIT = ( reset ) => "GitHub's hourly limit is reached. Try this system again after " + new Date( reset * 1000 ).toLocaleTimeString( [], { hour: 'numeric', minute: '2-digit' } ) + '.';

// phases seen while a jump runs, sampled every 20 ms
async function jump( app, start ) {

	const seen = [];
	const t0 = performance.now();
	app.travelPhases = [];
	start();
	const poll = setInterval( () => { const p = app._travel ? app._travel.phase : 'none'; if ( seen[ seen.length - 1 ] !== p ) seen.push( p ); }, 20 );
	const ok = await until( () => ! app._travel && app.travelPhases.length > 1, 90000 );
	clearInterval( poll );
	return { ok, seen, secs: ( performance.now() - t0 ) / 1000, phases: app.travelPhases.slice() };

}

async function run() {

	try {

		// mocked GitHub API for the uncharted accounts
		const realFetch = window.fetch.bind( window );
		const api = { mode: 'ok', reset: 0, calls: [] };
		window.fetch = async ( url, opt ) => {

			const u = String( url );
			if ( ! u.startsWith( 'https://api.github.com/users/' ) || u.includes( '/events/' ) ) return realFetch( url, opt );
			api.calls.push( u );
			if ( api.mode !== 'ok' ) return new Response( '{"message":"API rate limit exceeded"}', { status: api.mode === '429' ? 429 : 403, headers: { 'X-RateLimit-Reset': String( api.reset ), 'Content-Type': 'application/json' } } );
			const login = decodeURIComponent( u.split( '/users/' )[ 1 ].split( '/' )[ 0 ] );
			if ( u.includes( '/repos' ) ) {

				const repos = [ 'alpha', 'beta', 'gamma' ].map( ( n ) => ( { name: n, full_name: login + '/' + n, stargazers_count: 7, language: 'Rust', description: 'a test world', owner: { login }, default_branch: 'main', html_url: 'https://github.com/' + login + '/' + n } ) );
				return new Response( JSON.stringify( repos ), { status: 200, headers: { 'Content-Type': 'application/json' } } );

			}

			return new Response( JSON.stringify( { login, name: login, bio: '', avatar_url: '', followers: 3, following: 1, public_repos: 3, type: 'User' } ), { status: 200, headers: { 'Content-Type': 'application/json' } } );

		};

		await import( '../src/main.js' );
		await until( () => window.__app && window.__app.engine.frame > 20, 90000 );
		await until( () => window.__app.revealed, 20000 );
		const app = window.__app;
		const ui = app.ui;
		const G = window.__gpu;
		app.adaptive = false;
		// the app boots in explore: this suite starts from the cockpit ( built on entering it )
		app.setMode( 'cockpit' );
		const ck = app.cockpit, sc = ck.screens;
		await wait( 300 );

		// the cockpit HUD: only the reticle ( and a course cue ), no shade
		ui.setHidden( false );
		await wait( 600 );
		const st = app._shipState( 1 / 60 );
		const textOps = () => ( app.hud._ops || [] ).filter( ( o ) => o.k === 'text' ).length;
		const lineOps = () => ( app.hud._ops || [] ).length;
		check( 'hud: in the cockpit the ship state is flagged and only the reticle is drawn', st.cockpit === true && app.hud._drawn && textOps() === 0 && lineOps() >= 3 && lineOps() <= 6, `cockpit ${ st.cockpit }, ${ lineOps() } ops, ${ textOps() } text` );
		check( 'hud: the shade is off in the cockpit', app.hud.params.shadeAmt.value === 0, `shadeAmt ${ app.hud.params.shadeAmt.value }` );
		const pick = app.world.bodies.find( ( b ) => b.kind === 'planet' );
		app.setCourse( pick.repo.name, true );
		await wait( 600 );
		check( 'hud: a course adds the heading cue and nothing else', app.hud._drawn && textOps() === 1 && lineOps() < 14, `${ lineOps() } ops, ${ textOps() } text` );
		app.setCourse( null, true );

		// the view switcher
		const pressed = () => [ ...ui.el.querySelectorAll( '[data-view]' ) ].filter( ( b ) => b.getAttribute( 'aria-pressed' ) === 'true' ).map( ( b ) => b.dataset.view ).join();
		check( 'views: three buttons, the cockpit pressed', ui.el.querySelectorAll( '[data-view]' ).length === 3 && pressed() === 'cockpit', pressed() );
		ui.el.querySelector( '[data-view=chase]' ).click();
		await wait( 300 );
		check( 'views: the Chase button switches the view', app.mode === 'chase' && pressed() === 'chase', `mode ${ app.mode }, pressed ${ pressed() }` );
		check( 'views: chase keeps the full HUD with its shade', app.hud.params.shadeAmt.value > 0.5 && textOps() > 6, `shadeAmt ${ app.hud.params.shadeAmt.value }, ${ textOps() } text ops` );
		key( 'Digit3', '3' );
		await wait( 300 );
		check( 'views: key 3 is Explore', app.mode === 'explore' && pressed() === 'explore', `mode ${ app.mode }` );
		key( 'Digit2', '2' );
		await wait( 200 );
		key( 'Digit1', '1' );
		await wait( 300 );
		check( 'views: keys 2 and 1 reach Chase and the Cockpit', app.mode === 'cockpit' && pressed() === 'cockpit', `mode ${ app.mode }` );
		ui.setHidden( true );

		// a snapshot jump
		const home0 = { login: app.world.login, names: names( app ), seed: app.starfield.seed, spin: ui.spin };
		const dest = app.world.bodies.find( ( b ) => b.kind === 'wormhole' && app.world.hasSystem( b.login ) ).login;
		check( 'travel: starts at home with Home hidden', home0.login === 'Ramnet-Lab' && ui.$.home.hidden, `${ home0.login }, home hidden ${ ui.$.home.hidden }` );
		const j1 = await jump( app, () => app.travel( dest ) );
		check( 'travel: the phases run in order, dive then throat then emerge then done', j1.ok && j1.phases.join() === 'dive,throat,emerge,done', j1.phases.join() );
		check( 'travel: it takes about 3.5 s of simulated time ( driven by dt )', j1.ok && j1.secs > 2.5 && j1.secs < 40, `${ j1.secs.toFixed( 1 ) } s wall` );
		check( 'travel: the system and the mode changed', app.world.login === dest && app.mode === 'cockpit' && app.camera.fov > 70, `${ app.world.login }, mode ${ app.mode }, fov ${ app.camera.fov.toFixed( 1 ) }` );
		check( 'travel: the bodies changed', names( app ) !== home0.names && app.world.bodies.some( ( b ) => b.kind === 'planet' ), `${ names( app ).slice( 0, 70 ) }` );
		check( 'travel: the sky seed follows the destination', app.starfield.seed === app.world.skySeed( dest ) && app.starfield.seed !== home0.seed, `${ home0.seed } -> ${ app.starfield.seed }` );
		check( 'travel: the spin comes from the account', Math.abs( ui.spin - home0.spin ) > 1e-3, `${ home0.spin } -> ${ ui.spin }` );
		await wait( 700 );
		const worldNames = sc.worlds.worlds.map( ( w ) => w.name ).sort().join( ',' );
		check( 'travel: the cockpit Worlds screen lists the new system', worldNames === names( app ), worldNames.slice( 0, 70 ) );
		const navNames = sc.nav.bodies.map( ( b ) => b.name ).sort().join( ',' );
		check( 'travel: the Nav screen plots the new bodies', navNames === names( app ), navNames.slice( 0, 70 ) );
		check( 'travel: Tars says Arrived and the feed holds one jumped line', sc.tars.lines.some( ( l ) => l.text === `Arrived at ${ dest }.` ) && sc.tars.lines.filter( ( l ) => l.text === `jumped to ${ dest }` ).length === 1, sc.tars.lines.slice( - 3 ).map( ( l ) => l.text ).join( ' | ' ) );
		check( 'travel: the explore list shows the new bodies and the card links go to that account', ui.repos.map( ( r ) => r.name ).sort().join( ',' ) === names( app ) && ui.repos.every( ( r ) => r.url.startsWith( 'https://github.com/' ) ), ui.repos.slice( 0, 2 ).map( ( r ) => r.url ).join( ' ' ) );
		const first = ui.repos[ 0 ];
		app.selectByName( first.name );
		const href = ui.$.card.querySelector( 'a.btn' );
		check( 'travel: the selected card opens that repo', ! ui.$.card.hidden && href && href.getAttribute( 'href' ) === first.url && ui.$.card.querySelector( 'h2' ).textContent === first.name, `${ href && href.getAttribute( 'href' ) }` );
		app.selectByName( null );
		ui.setHidden( false );
		await wait( 300 );
		check( 'travel: Home shows when away', ! ui.$.home.hidden, `hidden ${ ui.$.home.hidden }` );

		// Home
		const j2 = await jump( app, () => ui.$.home.click() );
		check( 'home: the Home control returns to Ramnet-Lab with the same phases', j2.ok && j2.phases.join() === 'dive,throat,emerge,done' && app.world.login === 'Ramnet-Lab' && names( app ) === home0.names, `${ app.world.login }, ${ j2.phases.join() }` );
		check( 'home: Home is hidden again, the sky is back, the Worlds screen is the home list', ui.$.home.hidden && app.starfield.seed === home0.seed && sc.worlds.worlds.length === app.home.repos.length, `seed ${ app.starfield.seed }, worlds ${ sc.worlds.worlds.length }` );
		ui.setHidden( true );

		// a key 0 jump from away
		const j3 = await jump( app, () => app.travel( dest ) );
		const j3b = await jump( app, () => key( 'Digit0', '0' ) );
		check( 'home: key 0 travels home from another system', j3.ok && j3b.ok && app.world.login === 'Ramnet-Lab', `${ app.world.login }` );

		// the chart: pick, then Travel through the wormhole
		ui.openChart();
		await wait( 300 );
		ui.chart.select( dest );
		const tb = ui.el.querySelector( '[data-travel]' );
		check( 'chart: the Travel through the wormhole button is there', !! tb && tb.textContent.includes( 'Travel through the wormhole' ), tb && tb.textContent );
		const j4 = await jump( app, () => tb.click() );
		check( 'chart: the button closes the chart and flies the jump', j4.ok && app.world.login === dest && ui.mode === 'ship' && ! app.clockPaused, `${ app.world.login }, ui ${ ui.mode }, paused ${ app.clockPaused }` );
		app.goHome();
		await until( () => ! app._travel, 90000 );

		// flying within 1.5 radii of a wormhole takes it
		const wb = app.world.bodies.find( ( b ) => b.kind === 'wormhole' && app.world.hasSystem( b.login ) );
		const L = wb.position.length(), toward = wb.position.clone().multiplyScalar( 1 - 1.2 * wb.radius / L );
		const j5 = await jump( app, () => app.flight.setPose( { world: [ toward.x, toward.y, toward.z ], beta: 0, dir: [ 0, 0, - 1 ] } ) );
		check( 'proximity: within 1.5 body radii of a wormhole the ship travels', j5.ok && app.world.login === wb.login && j5.phases[ 0 ] === 'dive', `${ app.world.login } (${ wb.login }), ${ j5.phases.join() }` );
		app.goHome();
		await until( () => ! app._travel, 90000 );

		// the API limit: a mocked 429 then 403 for an account missing from the snapshot
		for ( const mode of [ '429', '403' ] ) {

			api.mode = mode;
			api.reset = Math.floor( Date.now() / 1000 ) + 1800;
			const want = LIMIT( api.reset );
			const j6 = await jump( app, () => app.travel( 'zz-uncharted-' + mode ) );
			const tarsLast = sc.tars.lines.filter( ( l ) => l.text === want ).length;
			check( `limit ${ mode }: the plain error shows in the Controls area and as a Tars line`, j6.ok && ui.$.verr.textContent === want && ! ui.$.verr.hidden && tarsLast >= 1, `"${ ui.$.verr.textContent }" want "${ want }", tars ${ tarsLast }` );
			check( `limit ${ mode }: the jump aborts and the ship stays home with a normal field of view`, j6.phases.join() === 'dive,aborted' && app.world.login === 'Ramnet-Lab' && ! app._travel && app.camera.fov > 70, `${ j6.phases.join() }, ${ app.world.login }, fov ${ app.camera.fov.toFixed( 1 ) }` );

		}

		// an uncharted account loaded through the API
		api.mode = 'ok';
		ui.setTravelError( null );
		const j7 = await jump( app, () => app.travel( 'zz-new-account' ) );
		check( 'uncharted: an account missing from the snapshot loads and the jump completes', j7.ok && j7.phases.join() === 'dive,throat,emerge,done' && app.world.login === 'zz-new-account' && names( app ) === 'alpha,beta,gamma' && ui.$.verr.hidden, `${ app.world.login }, ${ names( app ) }` );
		app.goHome();
		await until( () => ! app._travel, 90000 );

		check( 'end: no validation errors, no page errors', G.errors.length === 0 && G.page.length === 0, ( G.errors.concat( G.page ) ).slice( 0, 3 ).join( ' | ' ) || 'none' );
		window.fetch = realFetch;

	} catch ( e ) {

		window.__result = { checks, error: String( e && e.stack || e ) };
		return;

	}

	window.__result = { checks };

}

run();
