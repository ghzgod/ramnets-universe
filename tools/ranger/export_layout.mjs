// Dumps the dash screen quads ( eye frame, the console lowered by DASH_DROP like the runtime ) from src/cockpit/layout.js:
//   node tools/ranger/export_layout.mjs > tools/ranger/layout.json
import { screenQuads } from '../../src/cockpit/layout.js';

const DASH_DROP = 0.33;
const a = ( v ) => [ + v.x.toFixed( 5 ), + v.y.toFixed( 5 ), + v.z.toFixed( 5 ) ];
const quads = screenQuads();
const out = { dashDrop: DASH_DROP, quads: {} };
for ( const k in quads ) {

	if ( k === 'tars' ) continue;
	const q = quads[ k ];
	const c = q.center.clone();
	c.y -= DASH_DROP;
	out.quads[ k ] = { center: a( c ), right: a( q.right ), up: a( q.up ), normal: a( q.normal ), w: + q.w.toFixed( 5 ), h: + q.h.toFixed( 5 ) };

}

console.log( JSON.stringify( out ) );
