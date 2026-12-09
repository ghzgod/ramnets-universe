// Dumps the cockpit layout the Blender build needs ( the screen quads, dash plan curve, knob and stack positions ) from
// src/cockpit/layout.js, the one source of those numbers:  node tools/ship/export_layout.mjs > tools/ship/layout.json
// All points are in the pilot's eye frame; the dash is lowered by DASH_DROP like the old console.
import { screenQuads, dashZ0, dashFaceZ, dashNormal, onDash, LIP_Y, FACE_TOP_Y, FACE_TILT, MARS } from '../../src/cockpit/layout.js';

const DASH_DROP = 0.33;
const a = ( v ) => [ +v.x.toFixed( 5 ), +v.y.toFixed( 5 ), +v.z.toFixed( 5 ) ];
const quads = screenQuads();
const out = { dashDrop: DASH_DROP, lipY: LIP_Y, faceTopY: FACE_TOP_Y, faceTilt: FACE_TILT, quads: {}, knobs: [], stack: {}, plan: [] };
for ( const k in quads ) {

	const q = quads[ k ];
	const c = q.center.clone();
	if ( k !== 'mars' ) c.y -= DASH_DROP;
	out.quads[ k ] = { center: a( c ), right: a( q.right ), up: a( q.up ), normal: a( q.normal ), w: +q.w.toFixed( 5 ), h: +q.h.toFixed( 5 ) };

}

for ( const [ px, py ] of [ [ 505, 640 ], [ 521, 640 ], [ 505, 657 ], [ 521, 657 ], [ 505, 675 ], [ 521, 675 ], [ 688, 674 ], [ 708, 674 ], [ 727, 674 ], [ 855, 674 ], [ 875, 674 ], [ 893, 674 ] ] ) {

	const c = onDash( px, py );
	out.knobs.push( { p: a( c ), n: a( dashNormal( c.x, c.y ) ) } );

}

const s0 = onDash( 669, 420 ), s1 = onDash( 923, 420 );
out.stack = { xl: +s0.x.toFixed( 5 ), xr: +s1.x.toFixed( 5 ), yTop: +s0.y.toFixed( 5 ), depth: 0.3 };
for ( let i = 0; i <= 40; i ++ ) { const x = - 2.25 + 2.77 * i / 40; out.plan.push( [ +x.toFixed( 4 ), +dashZ0( x ).toFixed( 5 ) ] ); }
out.mars = { base: a( MARS.base ), normal: a( MARS.normal ) };
console.log( JSON.stringify( out ) );
