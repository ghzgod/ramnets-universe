// Cockpit screen painter tests, run in headless Chrome by test/run.mjs (node test/run.mjs screens).
// With ?shots the page also exposes window.__shots = { name: dataURL } for visual review.
import { createScreens, ready, formatClock, formatTide } from '../src/cockpit/screens/index.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const SHOTS = location.search.includes( 'shots' );

const SIZES = { worlds: [ 1032, 480 ], nav: [ 1016, 296 ], flight: [ 616, 352 ], galaxy: [ 600, 344 ], clocks: [ 1192, 248 ], tars: [ 960, 320 ] };

function pixels( screen, x0, y0, w, h ) {

	return screen.ctx.getImageData( x0, y0, w, h ).data;

}

// count blue-dominant pixels (feed text color family) in a rect
function feedPixels( screen, x0, y0, w, h ) {

	const d = pixels( screen, x0, y0, w, h );
	let n = 0;
	for ( let i = 0; i < d.length; i += 4 ) if ( d[ i + 2 ] > d[ i + 1 ] + 40 && d[ i + 2 ] > d[ i ] + 40 && d[ i + 3 ] > 0 ) n ++;
	return n;

}

async function run() {

	const fontOk = await ready;
	check( 'font: Martian Mono loaded', fontOk === true && document.fonts.check( '12px "Martian Mono"' ), String( fontOk ) );

	const home = await fetch( '/data/home.json' ).then( ( r ) => r.json() );
	const list = home.repos.map( ( r, i ) => ( { name: r.name, language: r.language, fork: r.fork, description: r.description, pushed: r.pushed, url: r.url, orbitM: 3.6 + i * 0.4 } ) );

	const s = createScreens();
	s.worlds.setWorlds( list );
	s.nav.setBodies( list.slice( 0, 6 ).map( ( w, i ) => ( { name: w.name, angle: i * 1.05, r: 4 + i * 5 } ) ) );
	s.nav.setShip( { angle: 3.4, r: 12 } );
	s.flight.setFlight( { speedC: 0.21, radiusM: 14.2, tideGPerM: 0.002, hull: 'OK', spin: 0.94, proximity: 0.12, warn: false } );
	s.galaxy.setGalaxy( { systems: 1577, followed: 17 } );
	s.clocks.setClocks( 872, 11528 );
	s.tars.setFeed( [ 'quest-hud: new world', 'portfolio pushed', '  15 min ago', 'ghostwriter aboard', 'forge quiet 7d', '17 systems followed', 'karpathy shipped' ].map( ( t, i ) => ( { text: t, tone: i === 0 ? 'new' : 'info', at: i } ) ) );
	s.tars.setLastPoll( 7 );

	// every painter draws, sizes right, nothing blank
	for ( const [ k, scr ] of Object.entries( s ) ) {

		let ok = true, err = '';
		try { ok = scr.draw() === true; } catch ( e ) { ok = false; err = e.message; }
		const [ w, h ] = SIZES[ k ];
		check( `${ k }: draws without throwing`, ok, err || 'painted' );
		check( `${ k }: canvas ${ w }x${ h }`, scr.canvas.width === w && scr.canvas.height === h, `${ scr.canvas.width }x${ scr.canvas.height }` );
		check( `${ k }: draw is idempotent until dirty`, scr.draw() === false && scr.dirty === false, 'second draw skipped' );
		const d = pixels( scr, 0, 0, w, h );
		let lit = 0;
		for ( let i = 0; i < d.length; i += 4 * 37 ) if ( d[ i ] + d[ i + 1 ] + d[ i + 2 ] > 60 ) lit ++;
		check( `${ k }: has lit pixels`, lit > 20, `${ lit } samples` );

	}

	// dpr 2: the canvases hold twice the pixels per side ( crisp text on a dpr 2 display ), the same picture and the same hit map
	const s2 = createScreens( { dpr: 2 } );
	s2.worlds.setWorlds( list );
	s2.nav.setBodies( list.slice( 0, 6 ).map( ( w, i ) => ( { name: w.name, angle: i * 1.05, r: 4 + i * 5 } ) ) );
	s2.flight.setFlight( { speedC: 0.21, radiusM: 14.2, tideGPerM: 0.002, hull: 'OK', spin: 0.94, proximity: 0.12, warn: false } );
	s2.galaxy.setGalaxy( { systems: 1577, followed: 17 } );
	s2.clocks.setClocks( 872, 11528 );
	s2.tars.setFeed( [ 'quest-hud: new world', 'portfolio pushed' ].map( ( t, i ) => ( { text: t, tone: 'info', at: i } ) ) );
	for ( const [ k, scr ] of Object.entries( s2 ) ) {

		const [ w2, h2 ] = SIZES[ k ];
		scr.draw();
		check( `${ k } at dpr 2: canvas ${ w2 * 2 }x${ h2 * 2 }`, scr.canvas.width === w2 * 2 && scr.canvas.height === h2 * 2 && scr.dpr === 2, `${ scr.canvas.width }x${ scr.canvas.height }` );
		// the same picture, finer: lit pixels at about 4 times the count, and more distinct edge steps than at dpr 1
		const lit = ( sc ) => { const d = pixels( sc, 0, 0, sc.canvas.width, sc.canvas.height ); let n = 0; for ( let i = 0; i < d.length; i += 4 ) if ( d[ i ] + d[ i + 1 ] + d[ i + 2 ] > 60 ) n ++; return n; };
		const base = createScreens()[ k ];
		scr.draw();
		const l1 = ( () => { switch ( k ) { case 'worlds': base.setWorlds( list ); break; case 'galaxy': base.setGalaxy( { systems: 1577, followed: 17 } ); break; case 'clocks': base.setClocks( 872, 11528 ); break; default: break; } base.draw(); return lit( base ); } )();
		const l2 = lit( scr );
		if ( [ 'worlds', 'galaxy', 'clocks' ].includes( k ) ) check( `${ k } at dpr 2: about 4x the lit pixels of dpr 1`, l2 > l1 * 3 && l2 < l1 * 5, `${ l1 } -> ${ l2 }` );

	}

	// the hit map is in normalised coordinates: the same at dpr 2
	check( 'worlds at dpr 2: hit map unchanged', ( s2.worlds.hit( 150 / 1032, 89 / 480 ) || {} ).type === 'select', 'select' );

	// worlds
	const w = s.worlds;
	const first = list.find( ( x ) => ! x.fork ).name;
	const second = list.filter( ( x ) => ! x.fork )[ 1 ].name;
	let a = w.hit( 150 / 1032, 89 / 480 );
	check( 'worlds: hard-coded first row hit returns select', a && a.type === 'select' && a.name === first, JSON.stringify( a ) );
	const c = w.rowCenter( second );
	a = w.hit( c.u, c.v );
	check( 'worlds: row hit returns select with name', a && a.type === 'select' && a.name === second, JSON.stringify( a ) );
	check( 'worlds: hit marks dirty', w.dirty === true, String( w.dirty ) );
	const b = w.buttonCenter( 'fly' );
	a = w.hit( b.u, b.v );
	check( 'worlds: Fly there returns fly', a && a.type === 'fly' && a.name === second, JSON.stringify( a ) );
	const o = w.buttonCenter( 'open' );
	a = w.hit( o.u, o.v );
	check( 'worlds: Open returns open with url', a && a.type === 'open' && a.url === list.find( ( x ) => x.name === second ).url, JSON.stringify( a ) );
	check( 'worlds: group row hit is null', w.hit( 150 / 1032, 60 / 480 ) === null, 'null' );
	const before = w.scroll;
	w.wheel( 200 );
	check( 'worlds: wheel scrolls', w.scroll > before, `${ before } -> ${ w.scroll }`);
	w.hit( 484 / 1032, 436 / 480 );
	check( 'worlds: down arrow scrolls', w.scroll > 200, String( w.scroll ) );
	w.wheel( - 1e5 );
	check( 'worlds: scroll clamps at top', w.scroll === 0, String( w.scroll ) );
	w.select( list.filter( ( x ) => x.fork ).at( - 1 ).name );
	check( 'worlds: select() scrolls the row into view', w.scroll > 0 && w.rowCenter( list.filter( ( x ) => x.fork ).at( - 1 ).name ).v < 1, String( w.scroll ) );
	w.select( first );
	w.draw();

	// nav
	const n = s.nav;
	n.draw();
	n.setCourse( list[ 0 ].name );
	check( 'nav: setCourse dirties', n.dirty, 'dirty' );
	check( 'nav: draws with a course', n.draw() === true, 'painted' );
	n.setCourse( null );
	check( 'nav: clearing course dirties', n.dirty, 'dirty' );
	n.draw();

	// flight
	check( 'flight: tide formats', formatTide( 0.002 ) === '0.002' && formatTide( 123456 ) === '1.2e5' && formatTide( 1e-7 ) === '1.0e-7' && formatTide( 12.345 ) === '12.35', [ formatTide( 0.002 ), formatTide( 123456 ), formatTide( 1e-7 ), formatTide( 12.345 ) ].join( ' ' ) );
	s.flight.setFlight( { warn: true, hull: 'STRESS', tideGPerM: 4.2e9 } );
	check( 'flight: warn draws', s.flight.draw() === true, 'painted' );

	// galaxy
	const g = s.galaxy.hit( 0.5, 0.5 );
	check( 'galaxy: hit returns chart', g && g.type === 'chart', JSON.stringify( g ) );

	// clocks
	check( 'clocks: format', formatClock( 872 ) === '00:14:32' && formatClock( 11528, true ) === '+03:12:08' && formatClock( 274328, true ) === '+3d 04:12:08' && formatClock( 90061 ) === '1d 01:01:01', [ formatClock( 872 ), formatClock( 11528, true ), formatClock( 274328, true ) ].join( ' | ' ) );
	s.clocks.setClocks( 1.2, 2 ); s.clocks.draw();
	s.clocks.setClocks( 1.7, 2.3 );
	check( 'clocks: no repaint inside the same second', s.clocks.dirty === false, String( s.clocks.dirty ) );
	s.clocks.setClocks( 2.0, 2.3 );
	check( 'clocks: repaint when the second changes', s.clocks.dirty === true, String( s.clocks.dirty ) );
	s.clocks.setClocks( 46800, 46800, 1 ); s.clocks.draw();
	s.clocks.setClocks( 46800, 46800, 12.4 );
	check( 'clocks: a changed Earth ratio repaints and shows as "Earth x12.4"', s.clocks.dirty === true && s.clocks.ratio === 'x12.4' && s.clocks.ship === '13:00:00' && s.clocks.outside === '13:00:00', `${ s.clocks.ship } / ${ s.clocks.outside } ${ s.clocks.ratio }` );
	s.clocks.setClocks( 274328, 9999999 );
	check( 'clocks: long values draw', s.clocks.draw() === true, 'painted' );

	// clocks edge margin: no lit pixel within 72 canvas px ( 18 logical ) of the left or right edge, for short and long values
	for ( const [ a2, b2 ] of [ [ 23, 23 ], [ 274328, 9999999 ], [ 86400 * 999 + 86399, 86400 * 999 + 86399 ] ] ) {

		s.clocks.setClocks( a2, b2 );
		s.clocks.draw();
		const edge = [ pixels( s.clocks, 0, 0, 72, 248 ), pixels( s.clocks, 1192 - 72, 0, 72, 248 ) ];
		let bad = 0;
		for ( const d of edge ) for ( let i = 0; i < d.length; i += 4 ) if ( d[ i ] + d[ i + 1 ] + d[ i + 2 ] > 90 ) bad ++;
		check( `clocks: ${ formatClock( a2 ) } keeps a margin at both edges`, bad === 0, `${ bad } lit pixels in the edge bands` );

	}

	s.clocks.setClocks( 274328, 9999999 );
	s.clocks.draw();

	// tars clipping: a very long line must never reach the seam or the right pane
	const m = s.tars;
	for ( const truncate of [ true, false ] ) {

		m.truncate = truncate;
		m.setFeed( [] );
		m.say( 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', 'info' );
		m.say( 'iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii', 'new' );
		m.draw();
		const inside = feedPixels( m, 16, 20, 580, 290 );
		const outside = feedPixels( m, 600, 0, 360, 320 );
		check( `tars: long feed line stays in its pane (${ truncate ? 'truncated' : 'clip only' })`, inside > 100 && outside === 0, `${ inside } feed pixels inside, ${ outside } across seam/right pane` );
		const seam = pixels( m, 608, 16, 12, 288 );
		let seamBad = 0;
		for ( let i = 0; i < seam.length; i += 4 ) if ( Math.abs( seam[ i ] - 0x5f ) > 6 || Math.abs( seam[ i + 1 ] - 0x61 ) > 6 || Math.abs( seam[ i + 2 ] - 0x63 ) > 6 ) seamBad ++;
		check( `tars: seam stays divider gray (${ truncate ? 'truncated' : 'clip only' })`, seamBad === 0, `${ seamBad } off pixels` );

	}

	m.truncate = true;
	m.setFeed( Array.from( { length: 8 }, ( _, i ) => ( { text: 'line ' + i, tone: 'info', at: i } ) ) );
	check( 'tars: first 5 feed lines show at once', m.lines.length === 5, String( m.lines.length ) );
	m.draw();
	let repaints = 0, t = 0;
	for ( let i = 0; i < 100; i ++ ) { m.update( 0.1 ); t += 0.1; if ( m.draw() ) repaints ++; }
	check( 'tars: queue drains and repaints stay under 10/s', m.lines.length === 8 && repaints <= 100 && repaints >= 8, `${ repaints } repaints in 10 s, ${ m.lines.length } lines` );
	check( 'tars: poll counter advances', m.pollShown >= 16, String( m.pollShown ) );

	// idle painters do not repaint
	let idle = 0;
	for ( let i = 0; i < 50; i ++ ) { for ( const k of [ 'worlds', 'nav', 'flight', 'galaxy', 'clocks' ] ) { s[ k ].update( 0.1 ); if ( s[ k ].draw() ) idle ++; } }
	check( 'static screens do not repaint on update', idle <= 5, `${ idle } repaints` );

	if ( SHOTS ) {

		// reset to display states
		s.worlds.setWorlds( list ); s.worlds.select( first ); s.worlds.scroll = 0;
		s.nav.setCourse( list[ 1 ].name );
		s.flight.setFlight( { warn: false, hull: 'OK', tideGPerM: 0.002 } );
		s.clocks.setClocks( 872, 11528 );
		m.truncate = true;
		m.setFeed( [ 'quest-hud: new world', 'portfolio pushed', '  15 min ago', 'ghostwriter aboard', 'forge quiet 7d', '17 systems followed', 'karpathy shipped', '', 'slingshot: plenty', 'humor holding' ].map( ( t2 ) => ( { text: t2, tone: 'info' } ) ) );
		m.setLastPoll( 0 );
		window.__shots = {};
		for ( const [ k, scr ] of Object.entries( s ) ) { scr.dirty = true; scr.draw(); window.__shots[ k ] = scr.canvas.toDataURL( 'image/png' ); }

	}

}

run().then( () => { window.__result = { checks }; }, ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
