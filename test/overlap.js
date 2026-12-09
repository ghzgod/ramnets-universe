// HUD overlap checks, run in headless Chrome by test/run.mjs (node test/run.mjs overlap). The real app runs in an iframe at each size;
// the page reads every rect the interface occupies ( DOM controls, the canvas HUD's text and tapes, the hull ) and asserts that no two
// intersect. The map gets the same for its labels against each other and against the sampled orbit path.
const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const until = async ( fn, ms = 60000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { const v = fn(); if ( v ) return v; await wait( 100 ); } return null; };
const SIZES = [ [ 1280, 720 ], [ 390, 844 ] ];
const SLACK = 1; // px a rect may poke into another before it counts: text boxes are drawn a little generous

try { localStorage.setItem( 'ru.orbitnav', '1' ); localStorage.removeItem( 'ru.keys' ); } catch { /* ignore */ }

const hit = ( a, b ) => a[ 0 ] + SLACK < b[ 2 ] && b[ 0 ] + SLACK < a[ 2 ] && a[ 1 ] + SLACK < b[ 3 ] && b[ 1 ] + SLACK < a[ 3 ];
const fmt = ( r ) => r.slice( 0, 4 ).map( Math.round ).join( ',' );

async function open( w, h, mode ) {

	const f = document.createElement( 'iframe' );
	f.style.width = w + 'px'; f.style.height = h + 'px';
	f.src = `/?scale=1&mode=${ mode }`;
	document.body.replaceChildren( f );
	const win = await until( () => f.contentWindow.__app && f.contentWindow.__app.engine.frame > 90 && f.contentWindow.__app );
	return win ? { win: f.contentWindow, app: win } : null;

}

// every rect on screen the interface owns: [ x0, y0, x1, y1, name ]
function collect( win, app, mode ) {

	const doc = win.document, out = [];
	const add = ( el, name ) => {

		const b = el.getBoundingClientRect(), cs = win.getComputedStyle( el );
		if ( b.width < 1 || b.height < 1 || cs.display === 'none' || cs.visibility === 'hidden' || + cs.opacity < 0.05 ) return;
		out.push( [ b.left, b.top, b.right, b.bottom, name ] );

	};
	add( doc.querySelector( '[data-hotkeys]' ), 'legend' );
	for ( const b of doc.querySelectorAll( '.dock .ctlbtn' ) ) add( b, 'dock ' + ( b.dataset.a || '' ) );
	for ( const b of doc.querySelectorAll( '.thrust .ctlbtn' ) ) add( b, 'thrust ' + b.dataset.hold );
	for ( const b of doc.querySelectorAll( '.nb-hold' ) ) add( b, 'hold ' + b.getAttribute( 'aria-label' ) );
	add( doc.querySelector( '[data-modename]' ), 'mode label' );
	add( doc.querySelector( '[data-fpsm]' ), 'fps meter' );
	for ( const c of doc.querySelectorAll( '.nb-read > *' ) ) add( c, 'nav ' + c.className );
	if ( mode === 'chase' ) {

		const R = Math.round( Math.min( 58, Math.max( 32, 44 * Math.min( 1.25, Math.max( 0.62, Math.min( win.innerWidth / 1440, win.innerHeight / 900 ) ) ) ) ) );
		out.push( [ win.innerWidth / 2 - R, win.innerHeight - 10 - 2 * R, win.innerWidth / 2 + R, win.innerHeight - 10, 'ball' ] );
		const hull = app.nav.hud.hull;
		if ( hull ) out.push( [ ...hull, 'hull' ] );

	}

	for ( const r of app.hud.rects() ) out.push( [ r[ 1 ], r[ 2 ], r[ 3 ], r[ 4 ], 'hud ' + r[ 0 ] ] );
	return out;

}

// pairs that intersect, ignoring the HUD's own text against the tape or bar it labels
function clashes( rects ) {

	const bad = [];
	for ( let i = 0; i < rects.length; i ++ ) for ( let j = i + 1; j < rects.length; j ++ ) {

		const a = rects[ i ], b = rects[ j ];
		if ( a[ 4 ].startsWith( 'hud ' ) && b[ 4 ].startsWith( 'hud ' ) && ( a[ 4 ].endsWith( ' tape' ) || b[ 4 ].endsWith( ' tape' ) || a[ 4 ] === 'hud thrust bar' || b[ 4 ] === 'hud thrust bar' ) ) continue;
		if ( hit( a, b ) ) bad.push( `${ a[ 4 ] } [${ fmt( a ) }] x ${ b[ 4 ] } [${ fmt( b ) }]` );

	}

	return bad;

}

async function run() {

	for ( const [ w, h ] of SIZES ) for ( const mode of [ 'chase', 'cockpit' ] ) {

		const o = await open( w, h, mode );
		if ( ! o ) { check( `${ mode } ${ w }x${ h }: app starts`, false, 'no app' ); continue; }
		const { win, app } = o;
		app.ui.setHidden( false );
		for ( const keys of [ true, false ] ) {

			app.ui.setKeys( keys );
			await wait( 1800 ); // the canvas HUD redraws on its own clock
			const rects = collect( win, app, mode );
			const bad = clashes( rects );
			check( `${ mode } ${ w }x${ h } keys ${ keys ? 'open' : 'closed' }: no overlaps among ${ rects.length } rects`, ! bad.length && ( mode !== 'chase' || rects.some( ( r ) => r[ 4 ] === 'hull' ) ), bad.length ? bad.slice( 0, 4 ).join( ' | ' ) : 'clean' );
			if ( keys ) {

				const m = rects.find( ( r ) => r[ 4 ] === 'fps meter' ), lab = rects.find( ( r ) => r[ 4 ] === 'mode label' );
				let near = null, gap = 1e9;
				if ( m ) for ( const r of rects ) {

					if ( r === m ) continue;
					const g = Math.max( r[ 0 ] - m[ 2 ], m[ 0 ] - r[ 2 ], r[ 1 ] - m[ 3 ], m[ 1 ] - r[ 3 ], 0 );
					if ( g < gap ) { gap = g; near = r[ 4 ]; }

				}

				const d = win.document, fpsT = parseFloat( d.querySelector( '[data-fps]' ).textContent ), msT = parseFloat( d.querySelector( '[data-fpsms]' ).textContent );
				const cv = d.querySelector( '[data-fpsspark]' ), cvCs = win.getComputedStyle( cv );
				check( `${ mode } ${ w }x${ h }: fps meter next to the mode label`, m && lab && m[ 0 ] >= lab[ 2 ] - 1 && Math.abs( m[ 1 ] - lab[ 1 ] ) < 24, m ? `meter [${ fmt( m ) }] label [${ lab && fmt( lab ) }]` : 'meter not visible' );
				check( `${ mode } ${ w }x${ h }: fps meter reads plausible numbers`, fpsT >= 1 && fpsT <= 240 && msT > 0 && msT < 1000, `${ fpsT } fps ${ msT } ms` );
				check( `${ mode } ${ w }x${ h }: fps canvas ${ w < 768 ? 'display none' : 'has a backing store' }`, w < 768 ? cvCs.display === 'none' : cv.width > 0 && cv.height > 0, `display ${ cvCs.display }, backing ${ cv.width }x${ cv.height }` );
				check( `${ mode } ${ w }x${ h }: fps meter clearance`, ! m || gap > 0, `rect [${ m && fmt( m ) }], nearest ${ near } at ${ gap.toFixed( 1 ) }px` );

			}

			if ( keys && mode === 'chase' ) check( `chase ${ w }x${ h }: hull rect found`, rects.some( ( r ) => r[ 4 ] === 'hull' ), '' );

		}

	}

	for ( const [ w, h ] of SIZES ) {

		const o = await open( w, h, 'chase' );
		if ( ! o ) { check( `map ${ w }x${ h }: app starts`, false, 'no app' ); continue; }
		const { win, app } = o;
		app.ui.setHidden( false );
		app.nav.toggleMap();
		const ok = await until( () => app.nav.map.active && app.nav.overlay.labels.length >= 1 && app.nav.overlay.pathPx.length > 40, 30000 );
		await wait( 1500 );
		const labs = [ ...win.document.querySelectorAll( '.nav-lab' ) ].filter( ( e ) => ! e.hidden ).map( ( e ) => { const b = e.getBoundingClientRect(); return [ b.left, b.top, b.right, b.bottom, e.textContent ]; } );
		const path = app.nav.overlay.pathPx;
		check( `map ${ w }x${ h }: labels and path present`, ok && labs.length >= 1, `${ labs.length } labels, ${ path.length / 2 } path samples` );
		const bad = [];
		for ( let i = 0; i < labs.length; i ++ ) {

			for ( let j = i + 1; j < labs.length; j ++ ) if ( hit( labs[ i ], labs[ j ] ) ) bad.push( `${ labs[ i ][ 4 ] } x ${ labs[ j ][ 4 ] }` );
			for ( let k = 0; k < path.length; k += 2 ) if ( path[ k ] > labs[ i ][ 0 ] && path[ k ] < labs[ i ][ 2 ] && path[ k + 1 ] > labs[ i ][ 1 ] + 2 && path[ k + 1 ] < labs[ i ][ 3 ] - 2 ) { bad.push( `path through ${ labs[ i ][ 4 ] }` ); break; }
			if ( labs[ i ][ 0 ] < 0 || labs[ i ][ 2 ] > w || labs[ i ][ 1 ] < 0 || labs[ i ][ 3 ] > h ) bad.push( `off screen ${ labs[ i ][ 4 ] }` );

		}

		check( `map ${ w }x${ h }: labels clear of each other, the path and the edges`, ! bad.length, bad.length ? bad.slice( 0, 4 ).join( ' | ' ) : `${ labs.length } labels clean` );

	}

}

run().then( () => { window.__result = { checks }; }, ( e ) => { window.__result = { checks, error: String( e && e.stack || e ) }; } );
