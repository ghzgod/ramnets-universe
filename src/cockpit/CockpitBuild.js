import { Vector3 } from '../engine/index.js';
import { Soup } from './Soup.js';
import { dashNormal, onDash, screenQuads, LAMPS } from './layout.js';

// Static geometry of the cockpit, merged per material, in ship space (the eye is the origin):
//   lamps  amber indicator lamps                                 (emissive)
// Vertex colour channels carry parameters: frame / dash use r as a variant id, lamps use r brightness, g phase, b blink.

const DASH_DROP = 0.33; // metres the console is lowered from the mockup layout ( its top was at eye level )
const V = ( x, y, z ) => new Vector3( x, y, z );
const UP = V( 0, 1, 0 );

function buildLamps() {

	const lamps = new Soup();
	let seed = 7;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	for ( const L of LAMPS ) {

		for ( let r = 0; r < L.rows; r ++ ) {

			for ( let c = 0; c < L.cols; c ++ ) {

				if ( r + c > 0 ) continue; // a single small status lamp per cluster, not a wall of orange tiles

				const px = L.x + c * ( L.pitchPx || 14.5 ), py = L.y + r * 15;
				const p = onDash( px, py );
				const n = dashNormal( p.x, p.y );
				const rt = new Vector3().crossVectors( UP, n ).normalize();
				const up = new Vector3().crossVectors( n, rt );
				const roll = rnd();
				const bright = roll < 0.18 ? 0.06 : roll < 0.5 ? 0.45 : 1;
				const blink = rnd() < 0.15 ? 1 : 0;
				lamps.box( p.addScaledVector( n, 0.003 ), rt, up, n, 0.0034, 0.0034, 0.002, [ bright, rnd() * 6.28, blink ] );

			}

		}

	}

	return lamps;

}

// the lamps and screen quads ( eye frame ); the dash, seats and shell are part of the craft model. TARS is public/tars/tars.glb
export function buildCockpitGeometry() {

	const quads = screenQuads();
	// the console sits DASH_DROP lower than the mockup: its top stays well below the eye, so it frames the bottom of the window
	for ( const k in quads ) if ( k !== 'tars' ) quads[ k ].center.y -= DASH_DROP;
	const lamps = buildLamps();
	return {
		quads,
		lamps: lamps.toGeometry().translate( 0, - DASH_DROP, 0 ),
	};

}

