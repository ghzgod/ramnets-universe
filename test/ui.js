// Interface tests, run in headless Chrome by test/run.mjs (node test/run.mjs ui). With ?shots the page
// instead exposes window.__shots for test/ui-shot.mjs: the ship HUD composited over the fixture image
// through WebGPU, with the DOM interface on top.
import { GPU } from '../src/engine/gpu/GPU.js';
import { Texture, RenderTarget } from '../src/engine/gpu/Texture.js';
import { UniformBlock } from '../src/engine/gpu/Uniforms.js';
import { FullscreenPass } from '../src/engine/render/FullscreenPass.js';
import { readTexture } from '../src/engine/gpu/Readback.js';
import { fromHalfFloat } from '../src/engine/math/DataUtils.js';
import { indexGraph } from '../src/data/galaxy.js';
import { circularClockRate, zamoOrbitalSpeed, photonOrbitPrograde } from '../src/physics/orbits.js';
import { UI } from '../src/ui/UI.js';
import { HudLayer } from '../src/ui/HudLayer.js';
import { renderFallback } from '../src/ui/Fallback.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const key = ( k, target = window ) => target.dispatchEvent( new KeyboardEvent( 'keydown', { key: k, bubbles: true } ) );
const SHOTS = location.search.includes( 'shots' );

async function loadData() {

	const [ home, graph ] = await Promise.all( [ fetch( '/data/home.json' ).then( ( r ) => r.json() ), fetch( '/data/graph.json' ).then( ( r ) => r.json() ) ] );
	return { home, galaxy: indexGraph( graph ) };

}

const physFor = ( r, a = 0.94 ) => ( { orbitRadius: r, clockRate: circularClockRate( r, a ), orbitalSpeed: zamoOrbitalSpeed( r, a ) } );

// ------------------------------------------------------------------------------------ checks

async function runChecks() {

	const { home, galaxy } = await loadData();
	try { localStorage.removeItem( 'ru-theme' ); } catch { /* ignore */ }
	const events = [];
	const root = document.getElementById( 'ui-root' );
	const ui = new UI( { root, home, galaxy, callbacks: {
		onSelect: ( n ) => events.push( [ 'select', n ] ), onFly: ( n ) => events.push( [ 'fly', n ] ), onSpin: ( a ) => events.push( [ 'spin', a ] ),
		onHiddenChange: ( h ) => events.push( [ 'hidden', h ] ), onGalaxyOpen: ( o ) => events.push( [ 'galaxy', o ] ), onTravel: ( l ) => events.push( [ 'travel', l ] ), onView: ( m ) => events.push( [ 'view', m ] ), onHome: () => events.push( [ 'home' ] ),
		onReturn: () => events.push( [ 'return' ] ), onSound: ( o ) => events.push( [ 'sound', o ] ), onMusic: ( o ) => events.push( [ 'music', o ] ), onTrack: ( k ) => events.push( [ 'track', k ] ), onInteract: () => events.push( [ 'interact' ] ), onVolume: ( v ) => events.push( [ 'volume', v ] ), onThemeChange: ( t ) => events.push( [ 'theme', t ] ),
	} } );
	const $ = ( s ) => ui.el.querySelector( s );

	// orbit helpers
	const cr = circularClockRate( 16, 0.94 ), zs = zamoOrbitalSpeed( 16, 0.94 ), ph = photonOrbitPrograde( 0.94 );
	check( 'orbits: clock rate a=0.94 r=16', Math.abs( cr - 0.904 ) < 0.0005, cr.toFixed( 4 ) );
	check( 'orbits: ZAMO speed a=0.94 r=16', Math.abs( zs - 0.256 ) < 0.0005, zs.toFixed( 4 ) );
	check( 'orbits: photon orbit a=0.94', Math.abs( ph - 1.42 ) < 0.01, ph.toFixed( 4 ) );

	// list
	const nOrig = ui.el.querySelectorAll( '.row:not(.fork)' ).length;
	$( '[data-seg=fork]' ).click();
	const nFork = ui.el.querySelectorAll( '.row.fork' ).length;
	check( 'list: 15 originals and 15 forks', nOrig === 15 && nFork === 15, `${ nOrig } originals, ${ nFork } forks` );
	$( '[data-seg=orig]' ).click();

	// search
	const input = $( '[data-search]' );
	input.value = 'quest';
	input.dispatchEvent( new Event( 'input' ) );
	const nq = ui.el.querySelectorAll( '.row' ).length;
	check( 'search: "quest" leaves 1 row', nq === 1 && $( '.row b' ).textContent === 'quest-hud', `${ nq } row(s): ${ $( '.row b' )?.textContent }` );
	input.value = 'PYTHON';
	input.dispatchEvent( new Event( 'input' ) );
	check( 'search: language, case-insensitive', ui.el.querySelectorAll( '.row' ).length > 3, `${ ui.el.querySelectorAll( '.row' ).length } rows` );
	input.value = '';
	input.dispatchEvent( new Event( 'input' ) );

	// card
	const quest = home.repos.find( ( r ) => r.name === 'quest-hud' );
	ui.select( 'quest-hud', physFor( 16 ) );
	const card = $( '[data-card]' );
	check( 'card: description and title', ! card.hidden && card.textContent.includes( quest.description ) && card.querySelector( 'h2' ).textContent === 'quest-hud', card.querySelector( '.d' )?.textContent );
	check( 'card: physics grid', card.textContent.includes( '16.0' ) && card.textContent.includes( '0.904' ) && card.textContent.includes( '0.256' ), card.querySelector( '.grid' ).textContent.replace( /\s+/g, ' ' ) );
	check( 'card: buttons', card.textContent.includes( 'Fly to quest-hud' ) && card.querySelector( 'a[target=_blank][rel=noopener]' )?.href === quest.url, card.querySelector( '.acts' ).textContent.replace( /\s+/g, ' ' ) );
	check( 'card: row inverted', $( '.row.sel b' )?.textContent === 'quest-hud', $( '.row.sel b' )?.textContent );
	key( 'f' );
	check( 'F flies to the selection', events.some( ( e ) => e[ 0 ] === 'fly' && e[ 1 ] === 'quest-hud' ), JSON.stringify( events.at( - 1 ) ) );
	key( 'Escape' );
	check( 'Esc closes the card', card.hidden && events.some( ( e ) => e[ 0 ] === 'select' && e[ 1 ] === null ), `hidden=${ card.hidden }` );
	ui.select( 'ghostwriter', physFor( 24 ) );
	check( 'fork subtitle', card.querySelector( '.lang' ).textContent.startsWith( 'Fork, pushed' ), card.querySelector( '.lang' ).textContent );
	ui.select( null );
	$( '[data-seg=orig]' ).click();
	key( 'ArrowDown' );
	check( 'ArrowDown selects the first row', events.at( - 1 )[ 0 ] === 'select' && events.at( - 1 )[ 1 ] === home.repos.find( ( r ) => ! r.fork ).name, JSON.stringify( events.at( - 1 ) ) );

	// keys are ignored while the search field has focus
	input.focus();
	const before = ui.hidden;
	key( 'h', input );
	check( 'keys ignored while the search field has focus', ui.hidden === before, `hidden=${ ui.hidden }` );
	input.blur();

	// readouts
	ui.setReadouts( { distance: 38.24, clockRate: 0.9731 } );
	check( 'readouts', ui.el.textContent.includes( '38.2' ) && ui.el.textContent.includes( '0.973' ), '38.2 / 0.973' );

	// spin
	const sp = $( '[data-spin]' );
	check( 'spin slider is a real range input', sp.type === 'range' && sp.min === '0' && sp.max === '0.998' && sp.step === '0.001', `${ sp.min }..${ sp.max } step ${ sp.step }` );
	sp.value = '0.5'; sp.dispatchEvent( new Event( 'input' ) );
	check( 'spin calls onSpin', events.at( - 1 )[ 0 ] === 'spin' && events.at( - 1 )[ 1 ] === 0.5 && $( '[data-spinval]' ).textContent === 'a 0.50', `${ $( '[data-spinval]' ).textContent }` );

	// hide: the layer is not rendered, one Controls button stays and mirrors the state
	const ctl = $( '[data-a=controls]' );
	check( 'controls: pill visible and pressed while the interface is up', getComputedStyle( ctl ).display !== 'none' && ctl.getAttribute( 'aria-pressed' ) === 'true' && ctl.textContent.includes( 'Controls' ), ctl.textContent );
	const fm = $( '[data-fpsm]' ), fmCs = getComputedStyle( fm ), lab0 = $( '[data-modename]' ).getBoundingClientRect(), fmR = fm.getBoundingClientRect();
	for ( let i = 0; i < 90; i ++ ) ui.frameMeter.push( 1 / 60 );
	const fpsTxt = parseFloat( $( '[data-fps]' ).textContent ), msTxt = parseFloat( $( '[data-fpsms]' ).textContent );
	check( 'fps meter: visible beside the mode label', fmCs.display !== 'none' && fmR.width > 20 && fmR.left >= lab0.right - 1 && Math.abs( fmR.top - lab0.top ) < 24, `meter ${ fmR.left.toFixed( 0 ) },${ fmR.top.toFixed( 0 ) } ${ fmR.width.toFixed( 0 ) }x${ fmR.height.toFixed( 0 ) }` );
	check( 'fps meter: text reads a plausible fps and ms', fpsTxt >= 1 && fpsTxt <= 240 && msTxt > 0 && msTxt < 1000, `${ fpsTxt } fps ${ msTxt } ms` );
	ui.frameMeter.push( 5 ); // a resume after a pause: skipped, not averaged in
	check( 'fps meter: a long dt after a pause is skipped', Math.abs( ui.frameMeter.fps - 60 ) < 1, `${ ui.frameMeter.fps.toFixed( 1 ) } fps` );
	const fcv = $( '[data-fpsspark]' );
	check( 'fps meter: canvas has a backing store on desktop', getComputedStyle( fcv ).display !== 'none' && fcv.width > 0 && fcv.height > 0, `${ fcv.width }x${ fcv.height }` );
	key( 'h' );
	await wait( 450 );
	const layerCs = getComputedStyle( $( '.layer' ) );
	check( 'H hides: fps meter visibility hidden', getComputedStyle( $( '[data-fpsm]' ) ).visibility === 'hidden', getComputedStyle( $( '[data-fpsm]' ) ).visibility );
	check( 'H hides: layer opacity 0 and visibility hidden', ui.hidden && layerCs.opacity === '0' && layerCs.visibility === 'hidden', `opacity ${ layerCs.opacity }, visibility ${ layerCs.visibility }` );
	const ctlCs = getComputedStyle( ctl ), ctlRect = ctl.getBoundingClientRect();
	check( 'H hides: Controls stays visible, unpressed', ctlCs.display !== 'none' && ctlCs.visibility === 'visible' && ctlRect.width > 0 && ctl.getAttribute( 'aria-pressed' ) === 'false', `${ ctlRect.width.toFixed( 0 ) } x ${ ctlRect.height.toFixed( 0 ) }` );
	ctl.click();
	await wait( 450 );
	check( 'Controls click restores', ! ui.hidden && getComputedStyle( $( '.layer' ) ).visibility === 'visible' && ctl.getAttribute( 'aria-pressed' ) === 'true', `hidden=${ ui.hidden }` );
	ctl.click();
	await wait( 100 );
	check( 'Controls click hides', ui.hidden, `hidden=${ ui.hidden }` );
	const snd = $( '[data-a=sound]' );
	check( 'Sound: pressed before the first click', snd.getAttribute( 'aria-pressed' ) === 'true', snd.getAttribute( 'aria-pressed' ) );
	// the Sound button opens the panel ( click toggle ); the mute switch lives in it
	const spn = $( '[data-snd]' );
	snd.click();
	check( 'Sound panel: a click opens it, aria-expanded, focus moves inside', spn.classList.contains( 'open' ) && snd.getAttribute( 'aria-expanded' ) === 'true' && spn.contains( document.activeElement ) && getComputedStyle( spn ).display !== 'none', `open ${ spn.classList.contains( 'open' ) }, focus in ${ document.activeElement.className }` );
	const reach = [ ...spn.querySelectorAll( 'button, input' ) ].filter( ( e ) => e.tabIndex >= 0 && ! e.hidden );
	check( 'Sound panel: every control is keyboard reachable', reach.length >= 6, `${ reach.length } tabbable controls` );
	key( 'Escape' );
	check( 'Sound panel: Escape closes it and focus returns to the button', ! spn.classList.contains( 'open' ) && snd.getAttribute( 'aria-expanded' ) === 'false' && document.activeElement === snd, `focus ${ document.activeElement.textContent }` );
	snd.click();
	document.body.dispatchEvent( new PointerEvent( 'pointerdown', { bubbles: true } ) );
	check( 'Sound panel: a press outside closes it', ! spn.classList.contains( 'open' ), String( spn.classList.contains( 'open' ) ) );
	snd.click();
	const mute = $( '[data-a=soundmute]' );
	mute.click();
	check( 'Sound: pressed by default, the panel switch flips aria-pressed and calls onSound', snd.textContent === 'Sound' && snd.getAttribute( 'aria-pressed' ) === 'false' && events.at( - 1 )[ 0 ] === 'sound' && events.at( - 1 )[ 1 ] === false, JSON.stringify( events.at( - 1 ) ) );
	mute.click();
	snd.click();
	$( '[data-a=music]' ).click();
	check( 'Music toggle: Off, onMusic(false)', $( '[data-a=music]' ).getAttribute( 'aria-pressed' ) === 'false' && $( '[data-a=music]' ).textContent === 'Off' && events.at( - 1 )[ 0 ] === 'music' && events.at( - 1 )[ 1 ] === false, JSON.stringify( events.at( - 1 ) ) );
	$( '[data-a=music]' ).click();
	const tr = [ ...ui.el.querySelectorAll( '[data-track]' ) ];
	const preTrack = tr.map( ( b ) => b.getAttribute( 'aria-pressed' ) ).join();
	tr[ 8 ].click();
	check( 'Track picker: nine labelled options ( six lo-fi first, the hosted extras under their heading ), one pressed, onTrack', tr.map( ( b ) => b.textContent ).join( '|' ) === 'Day One|Stay|Mountains|No Time for Caution|Detach|Cornfield Chase|Immersed|Mirage|Eternal Hope' && tr.map( ( b ) => b.getAttribute( 'aria-pressed' ) ).join() === 'false,false,false,false,false,false,false,false,true' && preTrack === 'true,false,false,false,false,false,false,false,false' && ui.$.msnote.hidden && tr.every( ( b ) => b.type === 'button' ) && ui.el.querySelector( '.snd .subhead' )?.textContent === 'More' && events.at( - 1 )[ 0 ] === 'track' && events.at( - 1 )[ 1 ] === 'eternal_hope', JSON.stringify( events.at( - 1 ) ) );
	tr[ 0 ].click();
	const vv = $( '[data-vol]' );
	vv.value = '0.25'; vv.dispatchEvent( new Event( 'input' ) );
	check( 'Volume slider calls onVolume', events.at( - 1 )[ 0 ] === 'volume' && events.at( - 1 )[ 1 ] === 0.25, JSON.stringify( events.at( - 1 ) ) );
	ui.setMusicError( true );
	check( 'Music error shows the plain line', ! $( '[data-msnote]' ).hidden && $( '[data-msnote]' ).textContent === 'Music could not load. Ambience still plays.', $( '[data-msnote]' ).textContent );
	ui.setMusicError( false );
	key( 'h' );
	await wait( 450 );
	check( 'H again restores', ! ui.hidden && getComputedStyle( $( '.layer' ) ).opacity === '1', `hidden=${ ui.hidden }` );

	// theme
	const t0 = ui.theme;
	$( '[data-a=theme]' ).click();
	const t1 = ui.theme;
	check( 'theme toggle sets data-theme and persists', t1 !== t0 && ui.el.dataset.theme === t1 && localStorage.getItem( 'ru-theme' ) === t1, `${ t0 } -> ${ t1 }, stored ${ localStorage.getItem( 'ru-theme' ) }` );
	$( '[data-a=theme]' ).click();

	// galaxy chart
	key( 'g' );
	await wait( 100 );
	const gi = $( '[data-q]' );
	gi.value = 'kar';
	gi.dispatchEvent( new Event( 'input' ) );
	const first = $( '.chart .res button.sel' );
	check( 'galaxy: G opens, search lists logins with followers', ui.mode === 'galaxy' && first?.textContent.startsWith( 'karpathy' ), first?.textContent );
	first.click();
	const gc = $( '.chart [data-card]' );
	check( 'galaxy: card shows the wormhole and travel button', ! gc.hidden && gc.textContent.includes( 'Wormhole from home, 1 jump' ) && gc.textContent.includes( 'Travel through the wormhole' ), gc.textContent.replace( /\s+/g, ' ' ).slice( 0, 120 ) );
	const cv = $( '.chart canvas' );
	check( 'galaxy: canvas drawn at device resolution', cv.width === Math.round( cv.clientWidth * devicePixelRatio ) && cv.width > 0, `${ cv.width }x${ cv.height }` );
	key( 'Escape' );
	check( 'galaxy: Esc closes', ui.mode === 'explore', ui.mode );
	key( 'g' );
	gc.querySelector( '[data-travel]' ).click();
	check( 'galaxy: travel callback, and the chart closes for the jump', events.at( - 1 )[ 0 ] === 'travel' && events.at( - 1 )[ 1 ] === 'karpathy' && ui.mode === 'explore', JSON.stringify( events.at( - 1 ) ) + ' ' + ui.mode );

	// hidden only hides the chrome: G still opens the chart, and Esc puts the interface back hidden
	ui.setHidden( true );
	key( 'g' );
	await wait( 50 );
	const lay = $( '.layer' );
	check( 'galaxy: G opens the chart while the interface is hidden, and it is visible', ui.mode === 'galaxy' && getComputedStyle( lay ).visibility === 'visible', `mode ${ ui.mode }, layer ${ getComputedStyle( lay ).visibility }` );
	key( 'Escape' );
	check( 'galaxy: closing it puts the hidden interface back', ui.mode === 'explore' && ui.hidden && ui.el.classList.contains( 'is-hidden' ), `mode ${ ui.mode }, hidden ${ ui.hidden }` );
	ui.setHidden( false );

	// the view switcher, the Home control, the travel error, a system swap
	const vb = ( m ) => ui.el.querySelector( `[data-view=${ m }]` );
	vb( 'chase' ).click();
	check( 'views: a button asks for its mode', events.at( - 1 )[ 0 ] === 'view' && events.at( - 1 )[ 1 ] === 'chase', JSON.stringify( events.at( - 1 ) ) );
	ui.setView( 'chase' );
	check( 'views: aria-pressed marks the active one only', vb( 'chase' ).getAttribute( 'aria-pressed' ) === 'true' && vb( 'cockpit' ).getAttribute( 'aria-pressed' ) === 'false' && vb( 'explore' ).getAttribute( 'aria-pressed' ) === 'false', [ 'cockpit', 'chase', 'explore' ].map( ( m ) => vb( m ).getAttribute( 'aria-pressed' ) ).join() );
	// the hotkey legend: bottom left, per view; every row is a key that works in that view
	const hk = $( '[data-hotkeys]' );
	const rowsOf = () => [ ...hk.children ].reduce( ( a, el, i ) => { if ( i % 2 === 0 ) a.push( [ [ ...el.children ].map( ( k ) => k.textContent ), hk.children[ i + 1 ].textContent ] ); return a; }, [] );
	const has = ( rows, keys, label ) => rows.some( ( r ) => r[ 0 ].join( ' ' ) === keys && r[ 1 ] === label );
	ui.setView( 'explore' );
	const rx = rowsOf();
	check( 'legend: explore rows', rx.length === 10 && has( rx, 'R', 'Reset' ) && has( rx, 'K', 'Hide keys' ) && has( rx, 'WASD', 'Move' ) && has( rx, 'Q E', 'Down and up' ) && has( rx, 'Drag', 'Look' ) && has( rx, 'F', 'Fly to selected' ) && has( rx, 'L', 'Labels' ) && has( rx, 'C', 'Board the ship' ) && has( rx, 'G', 'Galaxy chart' ) && has( rx, 'H', 'Hide interface' ), JSON.stringify( rx ) );
	ui.setView( 'chase' );
	const rc = rowsOf();
	check( 'legend: chase rows ( steer with the mouse )', rc.length <= 12 && has( rc, 'F', 'Free look' ) && has( rc, 'W', 'Thrust' ) && has( rc, 'S', 'Reverse thrust' ) && has( rc, 'Shift', 'Afterburner' ) && has( rc, 'Arrows Mouse', 'Steer' ) && rc.length === 12 && has( rc, 'R', 'Reset' ) && has( rc, 'K', 'Hide keys' ) && has( rc, 'A D', 'Roll' ) && has( rc, '1 2 3', 'Views' ), JSON.stringify( rc ) );
	{

		// free look pill: shown only while on, the legend swaps its row, the cockpit keeps F = walk, the explore view keeps F = fly to the selection
		const fk = $( '[data-freelook]' ), fkb = fk.querySelector( 'button' );
		const off0 = getComputedStyle( fk ).visibility === 'hidden' && fk.dataset.show === 'off';
		ui.setFreeLook( true );
		await wait( 250 );
		const rf = rowsOf(), fr = fk.getBoundingClientRect(), flcs = getComputedStyle( fk ), ixr = $( '[data-interact] button' );
		const cap = fk.querySelector( 'kbd' ), legendCap = hk.querySelector( 'kbd' );
		check( 'free look pill: hidden by default, then shows "Free look  F to return" centred at the bottom in the interact pill style', off0 && flcs.visibility === 'visible' && /^Free lookFto return$/.test( fkb.textContent ) && Math.abs( fr.left + fr.width / 2 - innerWidth / 2 ) < 2 && fr.bottom > innerHeight / 2
			&& getComputedStyle( fkb ).backgroundColor === getComputedStyle( ixr ).backgroundColor && getComputedStyle( fkb ).borderRadius === getComputedStyle( ixr ).borderRadius && getComputedStyle( cap ).fontSize === getComputedStyle( legendCap ).fontSize, `${ fkb.textContent }, centre ${ ( fr.left + fr.width / 2 ).toFixed( 1 ) } of ${ innerWidth }` );
		check( 'free look legend: F and Esc go back, Drag and Wheel orbit and zoom', has( rf, 'F Esc', 'Back to the ship' ) && has( rf, 'Drag Wheel', 'Orbit and zoom' ) && ! has( rf, 'F', 'Free look' ), JSON.stringify( rf ) );
		const fb = fk.getBoundingClientRect(), hkr = hk.getBoundingClientRect();
		check( 'free look pill: clear of the key legend', fb.right <= hkr.left + 1 || fb.left >= hkr.right - 1 || fb.bottom <= hkr.top + 1 || fb.top >= hkr.bottom - 1, `pill ${ fb.left.toFixed( 0 ) }..${ fb.right.toFixed( 0 ) }, legend ${ hkr.left.toFixed( 0 ) }..${ hkr.right.toFixed( 0 ) }` );
		ui.setView( 'cockpit' );
		check( 'free look: leaving the chase view turns the pill off', fk.dataset.show === 'off' && has( ( ui.setWalking( false ), rowsOf() ), 'F', 'Stand up and walk' ), fk.dataset.show );
		ui.setView( 'chase' );
		ui.setView( 'explore' );

	}

	ui.setView( 'cockpit' );
	const rk = rowsOf();
	check( 'legend: cockpit rows ( the mouse looks around )', rk.length <= 12 && has( rk, 'Drag', 'Look around' ) && has( rk, 'F', 'Stand up and walk' ) && ! has( rk, 'Mouse', 'Steer' ) && has( rk, 'L', 'Labels' ), JSON.stringify( rk ) );
	{

		// nav rows: every hold key is listed; the map offers node editing only where a path exists ( not in the free camera )
		ui.setNav( true );
		ui.setView( 'chase' );
		const rh = rowsOf();
		ui.setMapView( true );
		const rmc = rowsOf();
		ui.setView( 'explore' );
		const rme = rowsOf();
		ui.setMapView( false );
		ui.setNav( false );
		ui.setView( 'cockpit' );
		check( 'legend: all eight hold keys are listed ( T Y U I O [ ] P )', has( rh, 'T Y U I O [ ] P', 'Attitude holds' ), JSON.stringify( rh.find( ( r ) => /Attitude/.test( r[ 1 ] ) ) ) );
		check( 'legend: the map lists node editing in flight but not in the explore view', has( rmc, 'Click', 'Path: add a node' ) && has( rmc, 'Del', 'Delete the node' ) && ! rme.some( ( r ) => /node/.test( r[ 1 ] ) ) && has( rme, 'M', 'Back to flight' ), JSON.stringify( rme ) );

	}
	ui.setWalking( true );
	const rw = rowsOf();
	check( 'legend: walking says E: Interact and no longer offers a click', has( rw, 'E', 'Interact' ) && ! rw.some( ( r ) => /Click|dot/.test( r[ 0 ].join( ' ' ) + r[ 1 ] ) ) && has( rw, 'F', 'Sit down' ), JSON.stringify( rw ) );
	{

		// the proximity pill: key cap + label, 150 ms fade, polite live region, tap target
		const ix = $( '[data-interact]' ), live = $( '[data-ixlive]' ), pill = ix.querySelector( 'button' );
		const shownNow = () => { const c = getComputedStyle( ix ); return c.visibility !== 'hidden' && Number( c.opacity ) > 0.99; };
		const off0 = getComputedStyle( ix ).visibility === 'hidden';
		ui.setInteract( { key: 'tars', text: 'Talk to TARS' } );
		await wait( 220 );
		const cap = pill.querySelector( 'kbd' );
		check( 'interact pill: shows the E key cap and "Talk to TARS", centred at the bottom', off0 && shownNow() && cap.textContent === 'E' && pill.querySelector( '.t' ).textContent === 'Talk to TARS' && Math.abs( ix.getBoundingClientRect().left + ix.getBoundingClientRect().width / 2 - innerWidth / 2 ) < 2 && ix.getBoundingClientRect().bottom > innerHeight / 2, `${ pill.textContent }, centre ${ ( ix.getBoundingClientRect().left + ix.getBoundingClientRect().width / 2 ).toFixed( 1 ) } of ${ innerWidth }` );
		const cs = getComputedStyle( ix ), legendCap = getComputedStyle( hk.querySelector( 'kbd' ) ), pillCap = getComputedStyle( cap );
		check( 'interact pill: same key-cap style as the legend, panel background as the cockpit legend, 150 ms fade', pillCap.fontSize === legendCap.fontSize && pillCap.borderRadius === legendCap.borderRadius && pillCap.backgroundColor === legendCap.backgroundColor && getComputedStyle( pill ).backgroundColor === 'rgba(10, 11, 12, 0.55)' && /0\.15s/.test( cs.transitionDuration ), `cap ${ pillCap.fontSize }/${ pillCap.backgroundColor }, pill ${ getComputedStyle( pill ).backgroundColor }, transition ${ cs.transitionDuration }` );
		check( 'interact pill: announced politely to screen readers', live.getAttribute( 'aria-live' ) === 'polite' && live.getAttribute( 'role' ) === 'status' && /Talk to TARS/.test( live.textContent ), live.textContent );
		const n0 = events.length;
		pill.click();
		check( 'interact pill: a tap on the pill asks for the interaction', events.length === n0 + 1 && events.at( - 1 )[ 0 ] === 'interact', JSON.stringify( events.at( - 1 ) ) );
		ui.setInteract( { key: 'nav', text: 'Use Nav' } );
		check( 'interact pill: a screen reads "Use" and its name', pill.querySelector( '.t' ).textContent === 'Use Nav', pill.textContent );
		ui.setInteract( { key: 'tars-loading', text: 'Loading', loading: true } );
		await wait( 60 );
		const n1 = events.length;
		pill.click();
		check( 'interact pill: Loading shows no key hint and cannot be acted on', pill.querySelector( '.t' ).textContent === 'Loading' && getComputedStyle( pill.querySelector( 'kbd' ) ).display === 'none' && pill.disabled && events.length === n1 && ! /press E/.test( live.textContent ), pill.textContent + ' / ' + live.textContent );
		ui.setInteract( { key: 'tars', text: 'Talk to TARS' } );
		await wait( 60 );
		check( 'interact pill: ready again shows the key cap and works', getComputedStyle( pill.querySelector( 'kbd' ) ).display !== 'none' && ! pill.disabled && /press E/.test( live.textContent ), pill.textContent );
		ui.setInteract( { key: 'nav', text: 'Use Nav' } );
		ui.setInteract( null );
		await wait( 220 );
		check( 'interact pill: fades away when nothing is in reach', ! shownNow() && getComputedStyle( ix ).visibility === 'hidden' && live.textContent === '', getComputedStyle( ix ).visibility );

	}

	ui.setWalking( false );
	ui.setMode( 'ship' );
	const vis = ( el ) => el.getClientRects().length > 0 && getComputedStyle( el ).visibility !== 'hidden';
	const shown = vis( hk );
	ui.setHidden( true );
	await wait( 320 ); // the layer fades out for .25 s
	const hiddenWith = vis( hk );
	ui.setHidden( false );
	ui.setMode( 'galaxy' );
	const inGalaxy = vis( hk );
	ui.setMode( 'lost' );
	const inLost = vis( hk );
	ui.setMode( 'explore' );
	ui.setView( 'explore' );
	check( 'legend: shown in a ship view, still shown with the interface hidden, hidden in galaxy and in lost', shown && hiddenWith && ! inGalaxy && ! inLost, `ship ${ shown }, hidden ${ hiddenWith }, galaxy ${ inGalaxy }, lost ${ inLost }` );
	key( 'k' );
	const kOff = ! vis( hk ) && localStorage.getItem( 'ru.keys' ) === '0';
	key( 'k' );
	check( 'legend: K hides and shows it, stored under ru.keys', kOff && vis( hk ) && localStorage.getItem( 'ru.keys' ) === '1', `off ${ kOff }` );
	ui.setMode( 'ship' );
	const nEv = events.length;
	key( 'ArrowDown' );
	key( 'ArrowUp' );
	check( 'ship mode: the arrow keys do not drive the project list', events.length === nEv, `${ events.length - nEv } new events` );
	ui.setMode( 'explore' );
	ui.setView( 'chase' );
	const hb = $( '[data-a=home]' );
	check( 'home: hidden until away from home', hb.hidden, String( hb.hidden ) );
	ui.setHomeVisible( true );
	hb.click();
	check( 'home: shown, and a click asks to go home', ! hb.hidden && events.at( - 1 )[ 0 ] === 'home', JSON.stringify( events.at( - 1 ) ) );
	ui.setTravelError( 'GitHub\'s hourly limit is reached. Try this system again after 3:05 PM.' );
	const ve = $( '[data-verr]' );
	check( 'travel error: plain text in the Controls area, cleared on request', ! ve.hidden && ve.textContent.includes( 'hourly limit' ) && ( ui.setTravelError( null ), ve.hidden ), ve.textContent );
	ui.setSystem( 'someone', [ { name: 'alpha', language: 'Rust', url: 'https://github.com/someone/alpha', description: 'd' } ] );
	ui.select( 'alpha', { orbitRadius: 20, clockRate: 0.8, orbitalSpeed: 0.2 } );
	const ln = ui.$.card.querySelector( 'a.btn' );
	check( 'system swap: the list and the card links follow the account', ui.$.rows.querySelectorAll( '.row' ).length === 1 && ln && ln.getAttribute( 'href' ) === 'https://github.com/someone/alpha' && ui.el.textContent.includes( 'The public work of someone' ), ln && ln.getAttribute( 'href' ) );
	ui.setSystem( 'Ramnet-Lab', home.repos );

	// lost
	ui.showLost( { shipClock: 1001.07 } );
	check( 'lost screen copy', ui.el.textContent.includes( '00:16:41.07' ) && ui.el.textContent.includes( 'Returning in 5 s' ), $( '[data-lostclock]' ).textContent );
	key( ' ' );
	check( 'lost: Space returns', events.at( - 1 )[ 0 ] === 'return', JSON.stringify( events.at( - 1 ) ) );
	ui.setMode( 'explore' );
	ui.destroy();

	// fallback
	const fb = document.createElement( 'div' );
	document.body.appendChild( fb );
	renderFallback( fb, home );
	const links = fb.querySelectorAll( 'a[href]' );
	check( 'fallback renders 30 links', links.length === 30 && fb.querySelector( 'canvas' ) === null, `${ links.length } links` );
	fb.remove();

	// HudLayer composite on a real GPU texture
	await GPU.init( { canvas: document.createElement( 'canvas' ) } );
	const dev = GPU.device;
	const W = 400, H = 300;
	const hud = new HudLayer( { width: W, height: H, dpr: 1 } );
	await hud.fontsReady;
	const half = new Uint16Array( W * H * 4 );
	for ( let i = 0; i < half.length; i += 4 ) { half[ i ] = half[ i + 1 ] = half[ i + 2 ] = 0x3800; half[ i + 3 ] = 0x3c00; }
	const hdrIn = new Texture( { label: 'test hdr', width: W, height: H, format: 'rgba16float', usage: [ 'sample', 'render', 'copySrc', 'copyDst' ], data: half } );
	const read = async ( tex ) => { const { data } = await readTexture( tex ); const u = new Uint16Array( data ); const o = new Float32Array( u.length ); for ( let i = 0; i < u.length; i ++ ) o[ i ] = fromHalfFloat( u[ i ] ); return o; };
	const px = ( a, x, y, c = 0 ) => a[ ( y * W + x ) * 4 + c ];

	dev.pushErrorScope( 'validation' );
	hud.draw( { mode: 'explore', hidden: false, tags: [ { x: 200, y: 150, r: 20, name: 'probe', sub: 'r 1.0 M', selected: false } ] } );
	GPU.beginFrame();
	const view = hud.composite( GPU.getEncoder(), hdrIn.view() );
	GPU.submit();
	const out = await read( hud.target.texture );
	let err = await dev.popErrorScope();
	check( 'hud: composite runs without validation errors', ! err && view !== hdrIn.view(), err ? err.message : 'ok' );
	const ring = px( out, 220, 150 ), halo = px( out, 225, 150 ), far = px( out, 20, 20 );
	check( 'hud: pixel under the ring is brighter than the input', ring > 0.6, `ring ${ ring.toFixed( 3 ) } vs 0.5` );
	check( 'hud: pixel in the shade-only halo is darker', halo < 0.499 && halo > 0.2, `halo ${ halo.toFixed( 3 ) } vs 0.5` );
	check( 'hud: untouched pixel equals the input', Math.abs( far - 0.5 ) < 0.002, `${ far.toFixed( 4 ) }` );

	dev.pushErrorScope( 'validation' );
	hud.draw( { mode: 'ship', hidden: false, tags: [], ship: { speedC: 0.312, radiusM: 1.39, rHorizon: 1.34, rPhoton: 1.42, rIsco: 2.02, thrust: 0.64, shipClock: 998.4, outsideClock: 1152.77, nearest: { name: 'KCX', dist: 1.9 }, bearingDeg: 24, warn: 'photon' } } );
	GPU.beginFrame();
	hud.composite( GPU.getEncoder(), hdrIn.view() );
	GPU.submit();
	const out2 = await read( hud.target.texture );
	err = await dev.popErrorScope();
	let changed = 0, red = 0;
	for ( let i = 0; i < W * H; i ++ ) { if ( Math.abs( out2[ i * 4 ] - 0.5 ) > 0.01 || Math.abs( out2[ i * 4 + 1 ] - 0.5 ) > 0.01 ) changed ++; if ( out2[ i * 4 ] > 1.8 && out2[ i * 4 + 1 ] < 1.0 ) red ++; }
	check( 'hud: ship HUD composite, no validation errors', ! err && changed > 400, `${ changed } changed pixels${ err ? ', ' + err.message : '' }` );
	check( 'hud: danger red lands above 2', red > 20, `${ red } pixels with r > 1.8 and g < 1` );

	hud.hidden = true;
	GPU.beginFrame();
	const bypass = hud.composite( GPU.getEncoder(), hdrIn.view() );
	GPU.submit();
	check( 'hud: hidden returns the input unchanged', bypass === hdrIn.view(), 'bypass' );

}

// ------------------------------------------------------------------------------------ screenshots

async function setupShots() {

	document.body.classList.add( 'shots' );
	const { home, galaxy } = await loadData();
	await GPU.init( { canvas: document.getElementById( 'gpu' ) } );
	const canvas = document.getElementById( 'gpu' );
	const bmp = await createImageBitmap( await ( await fetch( './fixtures/scene.png' ) ).blob() );
	const sceneTex = new Texture( { label: 'scene', width: bmp.width, height: bmp.height, format: 'rgba8unorm', usage: [ 'sample', 'copyDst', 'render' ] } );
	GPU.queue.copyExternalImageToTexture( { source: bmp }, { texture: sceneTex.getGPU() }, [ bmp.width, bmp.height ] );

	const blitU = new UniformBlock( 'BlitParams', { rect: [ 'vec4f', [ 0, 0, 1, 1 ] ] } );
	const blit = new FullscreenPass( { label: 'scene blit', colorFormats: [ 'rgba16float' ], bindings: { blitP: { uniform: blitU }, scn: { texture: sceneTex } }, code: /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let uv = ( in.uv - blitP.rect.xy ) / blitP.rect.zw;
	let inside = all( uv >= vec2f( 0.0 ) ) && all( uv <= vec2f( 1.0 ) );
	return vec4f( select( vec3f( 0.0 ), textureSampleLevel( scn, smpLinearClamp, uv, 0.0 ).rgb, inside ), 1.0 );
}` } );
	let hdr = new RenderTarget( 4, 4, { colors: [ 'rgba16float' ], label: 'scene hdr' } );
	const hud = new HudLayer( { width: innerWidth, height: innerHeight, dpr: 1 } );
	await hud.fontsReady;
	const root = document.getElementById( 'ui-root' );
	root.innerHTML = '';
	try { localStorage.removeItem( 'ru-theme' ); } catch { /* ignore */ }
	const ui = new UI( { root, home, galaxy, callbacks: { onSelect: ( n ) => ui.select( n, n ? physFor( 16 ) : null ), onHiddenChange: () => {} } } );
	let state = { mode: 'explore', hidden: false, tags: [], ship: null };

	function layoutScene() {

		const W = innerWidth, H = innerHeight;
		canvas.width = W; canvas.height = H;
		hdr.setSize( W, H );
		hud.resize( W, H, 1 );
		const phone = W < 768;
		// mockup backgrounds: desktop 1720 px wide at the bottom centre, phone 520 px tall at 30 percent
		const w2 = phone ? 520 * bmp.width / bmp.height : Math.max( W, 1720 * W / 1440 );
		const h2 = phone ? 520 : w2 * bmp.height / bmp.width;
		const oy = phone ? ( H - 520 ) * 0.3 : H - h2;
		blitU.set( 'rect', [ ( W - w2 ) / 2 / W, oy / H, w2 / W, h2 / H ] );

	}

	layoutScene();
	addEventListener( 'resize', layoutScene );

	function frame() {

		hud.hidden = ui.hidden;
		hud.draw( { ...state, hidden: ui.hidden } );
		GPU.beginFrame();
		blit.render( { colorViews: [ hdr.texture ], clear: [ 0, 0, 0, 1 ] } );
		const v = hud.composite( GPU.getEncoder(), hdr.texture.view() );
		const out = canvas.getContext( 'webgpu' ).getCurrentTexture().createView();
		presentFrom( v, out );
		GPU.submit();
		requestAnimationFrame( frame );

	}

	// present reads the composited view: route it through a tiny shim like the HUD input
	const shim = { isTexture: true, label: 'present in', defaultViewDimension: '2d', sampleType: 'float', sampleCount: 1, isDepth: false, format: 'rgba16float', version: 0, _v: null, getGPU() { return this._v; }, view() { return this._v; }, wgslType() { return 'texture_2d<f32>'; } };
	const present2 = new FullscreenPass( { label: 'present2', colorFormats: [ GPU.format ], bindings: { pin: { texture: shim } }, code: /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let c = textureSampleLevel( pin, smpLinearClamp, in.uv, 0.0 ).rgb;
	return vec4f( c / max( 1.0, max( c.r, max( c.g, c.b ) ) ), 1.0 );
}` } );
	function presentFrom( v, out ) {

		if ( shim._v !== v ) { shim._v = v; shim.version ++; }
		present2.render( { colorViews: [ out ], encoder: GPU.getEncoder() } );

	}

	const tagsExplore = [
		{ x: 797, y: 615, r: 26, name: 'quest-hud', sub: 'r 16.0 M', selected: true },
		{ x: 415, y: 396, r: 9, name: 'vLLMForge', sub: 'r 19.4 M' },
		{ x: 475, y: 505, r: 9, name: 'KCX', sub: 'r 25.9 M' },
		{ x: 471, y: 190, r: 7, name: 'ghostwriter', sub: 'fork, r 24.0 M', dim: true },
	];
	const shipState = ( over = {} ) => ( { speedC: 0.312, radiusM: 6.84, rHorizon: 1.34, rPhoton: 1.42, rIsco: 2.02, thrust: 0.64, shipClock: 862.81, outsideClock: 903.10, nearest: { name: 'KCX', dist: 1.9 }, bearingDeg: 24, warn: 'none', fpm: { x: innerWidth / 2 + 40, y: innerHeight / 2 + 26 }, ...over } );

	window.__shots = {
		async set( name ) {

			ui.setHidden( false );
			ui.setMode( 'explore' );
			ui.select( null );
			ui.setTheme( 'dark' );
			document.body.classList.remove( 'lost' );
			ui.el.querySelector( '[data-q]' ).value = '';
			const common = () => ui.setReadouts( { distance: 38.2, clockRate: 0.973 } );
			common();
			state = { mode: 'explore', hidden: false, tags: tagsExplore, ship: null };
			if ( innerWidth < 768 ) state.tags = [];
			if ( name === 'explore' || name === 'light' || name === 'phone' ) {

				ui.select( 'quest-hud', physFor( 16 ) );
				if ( name === 'light' ) ui.setTheme( 'light' );

			} else if ( name === 'ship' ) {

				ui.setMode( 'ship' );
				state = { mode: 'ship', hidden: false, tags: [], ship: shipState() };

			} else if ( name === 'warn' ) {

				ui.setMode( 'ship' );
				state = { mode: 'ship', hidden: false, tags: [], ship: shipState( { speedC: 0.587, radiusM: 1.39, thrust: 0, shipClock: 998.4, outsideClock: 1152.77, warn: 'photon', bearingDeg: 0, nearest: null, fpm: { x: innerWidth / 2 - 30, y: innerHeight / 2 - 20 } } ) };

			} else if ( name === 'lost' ) {

				document.body.classList.add( 'lost' );
				state = { mode: 'lost', hidden: false, tags: [], ship: null };
				ui.showLost( { shipClock: 1001.07 } );
				await wait( 1100 );

			} else if ( name === 'hidden' ) {

				ui.setHidden( true );

			} else if ( name === 'galaxy' ) {

				state = { mode: 'galaxy', hidden: false, tags: [], ship: null };
				ui.setMode( 'galaxy' );
				const gi = ui.el.querySelector( '[data-q]' );
				gi.value = 'kar'; gi.dispatchEvent( new Event( 'input' ) );
				ui.el.querySelector( '.chart .res button' ).click();

			}

			await wait( 700 );
			return true;

		},
	};
	frame();
	window.__ready = true;

}

if ( SHOTS ) {

	setupShots().catch( ( e ) => { window.__shotError = String( e.stack || e ); } );

} else {

	runChecks().then( () => { window.__result = { checks }; } ).catch( ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );

}
