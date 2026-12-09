import { Vector3, RoundedBoxGeometry, CylinderGeometry, SphereGeometry, Matrix4 } from '../engine/index.js';
import { Soup, basisMatrix } from './Soup.js';
import { dashZ0, dashFaceZ, dashNormal, onDash, screenQuads, MARS, LAMPS, LIP_Y, FACE_TOP_Y, FACE_TILT } from './layout.js';

// Static geometry of the cockpit, merged per material, in ship space (the eye is the origin):
//   dash   dash, glareshield, centre stack, bezels, floor        (soft-touch black)
//   seat   the pilot's cushion and armrest                       (seat cloth)
//   mars   the four brushed aluminium slabs                      (brushed metal)
//   lamps  amber indicator lamps                                 (emissive)
// Vertex colour channels carry parameters: frame / dash use r as a variant id, lamps use r brightness, g phase, b blink.

const DASH_DROP = 0.33; // metres the console is lowered from the mockup layout ( its top was at eye level )
const V = ( x, y, z ) => new Vector3( x, y, z );
const UP = V( 0, 1, 0 );

// ---- dash -----------------------------------------------------------------------------------------

// profile points ( dz from the plan curve, y )
const FACE_Y1 = - 1.10;
const PROFILE = [
	[ - 1.6, - 0.78 ], // far end of the hidden slope, under the sight line of the lip
	[ 0.0, LIP_Y ], // lip crest
	[ 0.022, FACE_TOP_Y + 0.013 ],
	[ 0.04, FACE_TOP_Y ], // top of the face
	[ 0.04 + ( FACE_TOP_Y - FACE_Y1 ) * FACE_TILT, FACE_Y1 ],
	[ 0.04 + ( FACE_TOP_Y + 1.66 ) * FACE_TILT, - 1.66 ],
];

function dashLoft( soup, x0, x1, col ) {

	const n = Math.max( 4, Math.round( ( x1 - x0 ) / 0.06 ) );
	const grid = PROFILE.map( ( q ) => {

		const row = [];
		for ( let i = 0; i <= n; i ++ ) {

			const x = x0 + ( x1 - x0 ) * i / n;
			row.push( V( x, q[ 1 ], dashZ0( x ) + q[ 0 ] ) );

		}

		return row;

	} );

	// open grid in i: build segments with their own normals
	const t1 = new Vector3(), t2 = new Vector3();
	for ( let k = 0; k < PROFILE.length - 1; k ++ ) {

		for ( let i = 0; i < n; i ++ ) {

			const a = grid[ k ][ i ], b = grid[ k ][ i + 1 ], c = grid[ k + 1 ][ i + 1 ], d = grid[ k + 1 ][ i ];
			t1.subVectors( b, a );
			t2.subVectors( d, a );
			const nn = new Vector3().crossVectors( t1, t2 ).normalize();
			if ( nn.dot( a ) > 0 ) nn.negate(); // face the eye (the origin)
			soup.quad( a, b, c, d, nn, col );

		}

	}

	// end caps
	for ( const side of [ 0, n ] ) {

		const pts = PROFILE.map( ( _, k ) => grid[ k ][ side ] );
		const floor0 = V( pts[ 0 ].x, - 1.66, pts[ 0 ].z );
		const cap = [ ...pts, floor0 ];
		const nn = V( side === 0 ? - 1 : 1, 0, 0 );
		for ( let m = 2; m < cap.length; m ++ ) soup.tri( cap[ 1 ], cap[ m ], cap[ ( m + 1 ) % cap.length ], nn, nn, nn, [ 0, 0 ], [ 0, 0 ], [ 0, 0 ], col, nn );

	}

}

function frameRect( soup, q, border, height, col, pad = 0.0 ) {

	const hw = q.w / 2 + pad, hh = q.h / 2 + pad;
	const half = height / 2;
	const mk = ( cx, cy, sx, sy ) => {

		const c = q.center.clone().addScaledVector( q.right, cx ).addScaledVector( q.up, cy ).addScaledVector( q.normal, half - 0.004 );
		const g = new RoundedBoxGeometry( sx * 2, sy * 2, half * 2, 2, Math.min( 0.0035, sx, sy, half ) );
		soup.addGeometry( g, col, basisMatrix( q.right, q.up, q.normal, c ) );

	};

	mk( 0, hh + border / 2, hw + border, border / 2 );
	mk( 0, - hh - border / 2, hw + border, border / 2 );
	mk( - hw - border / 2, 0, border / 2, hh );
	mk( hw + border / 2, 0, border / 2, hh );

}

function buildDash( quads ) {

	const dash = new Soup(), seat = new Soup();
	const TRIM = [ 1, 0, 0 ], BODY = [ 0, 0, 0 ], KNOB = [ 2, 0, 0 ];

	// the pilot's seat, as a first-person eye just sees it at the lower left: a padded armrest with a seam and stitch
	// lines over a darker side panel, a throttle lever with a worn metal cap, and the side bolster behind it.
	// colour variants: 4 matte upholstery, 5 dark panel and seams, 6 worn metal
	{

		const SEAT = [ 4, 0, 0 ], PANEL = [ 5, 0, 0 ], METAL = [ 6, 0, 0 ];
		const at = ( cx, cy, cz ) => new Matrix4().makeTranslation( cx, cy, cz );
		const pad = ( cx, cy, cz, hx, hy, hz, r, col = SEAT ) => seat.addGeometry( new RoundedBoxGeometry( hx * 2, hy * 2, hz * 2, 4, r ), col, at( cx, cy, cz ) );
		const plank = ( cx, cy, cz, hx, hy, hz, col ) => seat.box( V( cx, cy, cz ), V( 1, 0, 0 ), UP, V( 0, 0, 1 ), hx, hy, hz, col );
		const AX = - 0.4, AZ = - 0.36;

		// armrest: the pad overhangs a dark side panel that carries the mounting plate and three bolts
		pad( AX, - 0.405, AZ, 0.062, 0.03, 0.27, 0.024 );
		pad( AX, - 0.462, AZ, 0.046, 0.034, 0.25, 0.01, PANEL );
		plank( AX + 0.0465, - 0.466, AZ, 0.0015, 0.02, 0.17, METAL );
		for ( const dz of [ - 0.13, 0, 0.13 ] ) seat.addGeometry( new SphereGeometry( 0.0052, 8, 5 ).scale( 0.5, 1, 1 ), METAL, at( AX + 0.049, - 0.466, AZ + dz ) );

		// the seam down the middle of the pad and two cross stitch lines
		for ( const dx of [ - 0.036, 0.036 ] ) plank( AX + dx, - 0.3748, AZ, 0.0022, 0.0012, 0.255, PANEL );
		plank( AX, - 0.3748, AZ + 0.17, 0.04, 0.0012, 0.0022, PANEL );

		// throttle lever: base plate and boss on the pad, a tilted stalk, a worn cap
		const bz = AZ - 0.06, tilt = - 0.3, d = V( 0, Math.cos( tilt ), Math.sin( tilt ) );
		plank( AX, - 0.3732, bz, 0.034, 0.0022, 0.055, METAL );
		seat.addGeometry( new CylinderGeometry( 0.016, 0.019, 0.016, 16, 1 ), METAL, at( AX, - 0.3645, bz ) );
		const base = V( AX, - 0.3565, bz );
		const along = ( t ) => base.clone().addScaledVector( d, t );
		const rx = ( c ) => new Matrix4().makeRotationX( tilt ).setPosition( c );
		seat.addGeometry( new CylinderGeometry( 0.0085, 0.0095, 0.07, 12, 1 ), METAL, rx( along( 0.035 ) ) );
		seat.addGeometry( new CylinderGeometry( 0.0185, 0.0155, 0.04, 20, 1 ), METAL, rx( along( 0.09 ) ) );
		seat.addGeometry( new SphereGeometry( 0.0185, 16, 8 ).scale( 1, 0.45, 1 ), METAL, rx( along( 0.11 ) ) );

		// side bolster behind the arm, with vertical seams on its inboard face
		pad( - 0.47, - 0.45, - 0.2, 0.05, 0.2, 0.24, 0.04 );
		for ( const z of [ - 0.32, - 0.2, - 0.08 ] ) plank( - 0.4204, - 0.45, z, 0.0012, 0.19, 0.0022, PANEL );
		pad( - 0.3, - 0.64, - 0.1, 0.24, 0.05, 0.45, 0.04 ); // cushion

	}

	// the centre stack column, from the mockup box, in front of the dash plane
	const s0 = onDash( 669, 420 ), s1 = onDash( 923, 420 );
	const xl = s0.x, xr = s1.x;
	dashLoft( dash, - 2.25, xl - 0.0, BODY );
	dashLoft( dash, xr + 0.0, 0.52, BODY );
	// the stack: front on the dash plane, top at the mockup's top edge, deep behind
	const sb = onDash( 669, 740 ), sbr = onDash( 923, 740 );
	const depth = 0.3;
	const front = [ s0, s1, sbr, sb ];
	const back = front.map( ( p ) => V( p.x, p.y, p.z - depth ) );
	// the front follows the dash surface exactly ( strips along x ), so the screens sit on it
	const yt = s0.y, yb = - 1.66, ns = 10;
	for ( let i = 0; i < ns; i ++ ) {

		const xa = xl + ( xr - xl ) * i / ns, xb = xl + ( xr - xl ) * ( i + 1 ) / ns;
		const a = V( xa, yt, dashFaceZ( xa, yt ) ), b = V( xb, yt, dashFaceZ( xb, yt ) ), cc = V( xb, yb, dashFaceZ( xb, yb ) ), d = V( xa, yb, dashFaceZ( xa, yb ) );
		const n = dashNormal( ( xa + xb ) / 2, ( yt + yb ) / 2 );
		dash.quad( a, b, cc, d, n, BODY );

	}

	dash.quad( front[ 0 ], front[ 1 ], back[ 1 ], back[ 0 ], UP, BODY ); // top
	dash.quad( front[ 0 ], back[ 0 ], back[ 3 ], front[ 3 ], V( - 1, 0, 0 ), BODY ); // left
	dash.quad( front[ 1 ], back[ 1 ], back[ 2 ], front[ 2 ], V( 1, 0, 0 ), BODY ); // right

	// screen bezels
	for ( const k of [ 'clocks', 'nav', 'worlds', 'flight', 'galaxy' ] ) frameRect( dash, quads[ k ], k === 'worlds' ? 0.016 : 0.012, 0.014, TRIM, 0.004 );

	// recessed plates behind each screen, so a dead screen is a dark glass slab
	for ( const k of [ 'clocks', 'nav', 'worlds', 'flight', 'galaxy' ] ) {

		const q = quads[ k ];
		const c = q.center.clone().addScaledVector( q.normal, - 0.0055 );
		dash.box( c, q.right, q.up, q.normal, q.w / 2 + 0.004, q.h / 2 + 0.004, 0.003, KNOB );

	}

	// knobs, left panel and the stack's lower row
	const knobG = new CylinderGeometry( 0.011, 0.012, 0.016, 14, 1 ).rotateX( Math.PI / 2 );
	const knobs = [ [ 505, 640 ], [ 521, 640 ], [ 505, 657 ], [ 521, 657 ], [ 505, 675 ], [ 521, 675 ], [ 688, 674 ], [ 708, 674 ], [ 727, 674 ], [ 855, 674 ], [ 875, 674 ], [ 893, 674 ] ];
	for ( const [ px, py ] of knobs ) {

		const c = onDash( px, py );
		const n = dashNormal( c.x, c.y );
		const r = new Vector3().crossVectors( UP, n ).normalize();
		const u = new Vector3().crossVectors( n, r );
		dash.addGeometry( knobG, KNOB, basisMatrix( r, u, n, c.addScaledVector( n, 0.007 ) ) );

	}

	// a dark inset on the stack's lower panel
	{

		const a = onDash( 750, 668 ), b = onDash( 815, 695 );
		const n = dashNormal( a.x, a.y );
		const r = new Vector3().crossVectors( UP, n ).normalize();
		const u = new Vector3().crossVectors( n, r );
		const c = a.clone().add( b ).multiplyScalar( 0.5 ).addScaledVector( n, 0.002 );
		dash.box( c, r, u, n, a.distanceTo( b ) * 0.42, 0.017, 0.004, KNOB );

	}

	dash.seat = seat;
	return dash;

}

function buildLamps() {

	const lamps = new Soup();
	let seed = 7;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	for ( const L of LAMPS ) {

		for ( let r = 0; r < L.rows; r ++ ) {

			for ( let c = 0; c < L.cols; c ++ ) {

				const px = L.x + c * ( L.pitchPx || 14.5 ), py = L.y + r * 15;
				const p = onDash( px, py );
				const n = dashNormal( p.x, p.y );
				const rt = new Vector3().crossVectors( UP, n ).normalize();
				const up = new Vector3().crossVectors( n, rt );
				const roll = rnd();
				const bright = roll < 0.18 ? 0.06 : roll < 0.5 ? 0.45 : 1;
				const blink = rnd() < 0.15 ? 1 : 0;
				lamps.box( p.addScaledVector( n, 0.003 ), rt, up, n, 0.0072, 0.0036, 0.0025, [ bright, rnd() * 6.28, blink ] );

			}

		}

	}

	return lamps;

}

// ---- Mars ---------------------------------------------------------------------------------------------

function buildMars() {

	const mars = new Soup();
	const slabG = new RoundedBoxGeometry( MARS.slab, MARS.h, MARS.d, 3, 0.0035 );
	// slab local: x width, y height, z depth ( +z faces the pilot )
	for ( let i = 0; i < 4; i ++ ) {

		const pos = MARS.base.clone().addScaledVector( MARS.right, ( i - 1.5 ) * MARS.pitch );
		pos.y += MARS.h / 2;
		mars.addGeometry( slabG, [ i, 0, 0 ], basisMatrix( MARS.right, UP, MARS.normal, pos ) );

	}

	return mars;

}

// one of Mars' slabs on its own, in ship space ( the cockpit animates the outer two, a few millimetres, at idle )
export function buildMarsSlab( i ) {

	const soup = new Soup();
	const pos = MARS.base.clone().addScaledVector( MARS.right, ( i - 1.5 ) * MARS.pitch );
	pos.y += MARS.h / 2;
	soup.addGeometry( new RoundedBoxGeometry( MARS.slab, MARS.h, MARS.d, 3, 0.0035 ), [ i, 0, 0 ], basisMatrix( MARS.right, UP, MARS.normal, pos ) );
	return soup.toGeometry();

}

// Mars' cue lamp: a small amber lens near the top of the third slab; b is the brightness ( 0.2 resting, 1 lit )
export function buildMarsCue( b ) {

	const soup = new Soup();
	const c = MARS.base.clone().addScaledVector( MARS.right, 0.5 * MARS.pitch ).addScaledVector( MARS.normal, MARS.d / 2 + 0.0012 );
	c.y = MARS.base.y + MARS.h * ( 1 - 0.07 );
	soup.box( c, MARS.right, UP, MARS.normal, 0.009, 0.009, 0.0012, [ b, 0, 0 ] );
	return soup.toGeometry();

}

// the dash, seat, lamps, screen quads and Mars ( eye frame ); the shell round them is the ship's own hull
export function buildCockpitGeometry() {

	const quads = screenQuads();
	// the console sits DASH_DROP lower than the mockup: its top stays well below the eye, so it frames the bottom of the window
	for ( const k in quads ) if ( k !== 'mars' ) quads[ k ].center.y -= DASH_DROP;
	const dash = buildDash( quads );
	const lamps = buildLamps();
	const mars = buildMars();
	return {
		quads,
		dash: dash.toGeometry().translate( 0, - DASH_DROP, 0 ),
		seat: dash.seat.toGeometry(),
		lamps: lamps.toGeometry().translate( 0, - DASH_DROP, 0 ),
		mars: mars.toGeometry(),
	};

}

