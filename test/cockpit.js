// Harness for the first-person cockpit: boots the real app ( src/main.js ), which builds its own Cockpit and wires the
// pointer, the feed and the data. This page only exposes app.cockpit as window.__cockpit for the headless shots.
import '../src/main.js';

const until = async ( fn, ms = 90000 ) => { const t = performance.now(); while ( performance.now() - t < ms ) { const v = fn(); if ( v ) return v; await new Promise( ( r ) => setTimeout( r, 50 ) ); } return null; };

const app = await until( () => window.__app && window.__app.cockpit && window.__app );
if ( app ) {

	if ( new URLSearchParams( location.search ).has( 'nohud' ) ) { app.hud.hidden = true; document.getElementById( 'ui-root' ).style.display = 'none'; }
	window.__cockpit = app.cockpit;
	window.__cockpitReady = true;

}
