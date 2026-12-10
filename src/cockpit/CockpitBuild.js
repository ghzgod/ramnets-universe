import { Vector3 } from '../engine/index.js';
import { Soup, basisMatrix } from './Soup.js';
import { dashNormal, onDash, screenQuads, MARS, LAMPS } from './layout.js';

// Static geometry of the cockpit, merged per material, in ship space (the eye is the origin):
//   mars   Mars' body, neck and arms ( his head is built apart: it turns )   (ceramic shell)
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

// ---- Mars ---------------------------------------------------------------------------------------------

// ---- Mars: lofted superellipse shells ----------------------------------------------------------------------------------
// Everything is built in his own frame ( x right, y up from the floor, z the way he faces ) and moved into ship space once.
// Vertex colour r picks the surface in marsMaterial: 0 body shell, 1 head shell, 2 arm shell, 3 dark graphite.

const BODY_N = 3.4, HEAD_N = 6, HEAD_A = 0.18, HEAD_B = 0.135;
const BODY_TOP = 1.115, SKIRT_TOP = 0.18, BUMPER_Y = 0.75, BUMPER_H = 0.06;
const sgnPow = ( v, e ) => Math.sign( v ) * Math.pow( Math.abs( v ), e );
const lerp = ( a, b, t ) => a + ( b - a ) * t;
const softMin = ( a, b, k ) => - k * Math.log( Math.exp( - a / k ) + Math.exp( - b / k ) );

// the body section: half width 0.21 at the hip tapering to 0.18 at the shoulder line, half depth 0.15 to 0.135
function bodyRing( y ) {

	const t = Math.min( 1, Math.max( 0, ( y - SKIRT_TOP ) / ( BODY_TOP - SKIRT_TOP ) ) );
	let inset = 0;
	const rb = 0.03, yb = 0.014, rt = 0.014;
	if ( y < yb + rb ) inset = rb - Math.sqrt( Math.max( 0, rb * rb - ( rb - ( y - yb ) ) ** 2 ) );
	if ( y > BODY_TOP - rt ) inset = rt - Math.sqrt( Math.max( 0, rt * rt - ( rt - ( BODY_TOP - y ) ) ** 2 ) );
	const u = ( y - BUMPER_Y ) / ( BUMPER_H / 2 );
	const bump = Math.abs( u ) < 1 ? 0.0035 * Math.pow( 1 - u * u, 0.4 ) : 0;
	return { a: lerp( 0.21, 0.18, t ) - inset + bump, b: lerp( 0.15, 0.135, t ) - inset + bump, n: BODY_N };

}

// the head section: a squarish superellipse 0.36 x 0.27, a small fillet at the bottom and an elliptical dome on top
const HEAD_DOME = 0.07, HEAD_TOP = 1.45;
function headRing( y ) {

	let s = 1, inset = 0;
	const rb = 0.012, y0 = 1.13, yd = HEAD_TOP - HEAD_DOME;
	if ( y < y0 + rb ) inset = rb - Math.sqrt( Math.max( 0, rb * rb - ( rb - ( y - y0 ) ) ** 2 ) );
	if ( y > yd ) s = Math.sqrt( Math.max( 0, 1 - ( ( y - yd ) / HEAD_DOME ) ** 2 ) );
	return { a: HEAD_A * s - inset, b: HEAD_B * s - inset, n: HEAD_N, face: true };

}

function ringPoints( r, y, N ) {

	const out = [];
	for ( let j = 0; j < N; j ++ ) {

		const t = j / N * Math.PI * 2;
		const x = r.a * sgnPow( Math.cos( t ), 2 / r.n );
		let z = r.b * sgnPow( Math.sin( t ), 2 / r.n );
		if ( r.face && z > 0 ) z = softMin( z, MARS.faceZ, 0.004 );
		out.push( V( x, y, z ) );

	}

	return out;

}

// a grid of points ( rows x cols, the columns wrap ) into the soup; normals from the grid unless given
function pushGrid( soup, P, Nn, col ) {

	const R = P.length, C = P[ 0 ].length;
	const N = Nn || P.map( ( row, i ) => row.map( ( p, j ) => {

		const du = P[ i ][ ( j + 1 ) % C ].clone().sub( P[ i ][ ( j + C - 1 ) % C ] );
		const dv = P[ Math.min( R - 1, i + 1 ) ][ j ].clone().sub( P[ Math.max( 0, i - 1 ) ][ j ] );
		const n = new Vector3().crossVectors( dv, du );
		if ( n.lengthSq() < 1e-14 ) return V( 0, i === 0 ? - 1 : 1, 0 );
		return n.normalize();

	} ) );
	const uv = ( i, j ) => [ j / C, i / ( R - 1 ) ];
	const area = ( a, b, c ) => new Vector3().subVectors( b, a ).cross( new Vector3().subVectors( c, a ) ).lengthSq() > 1e-16;
	for ( let i = 0; i < R - 1; i ++ ) {

		for ( let j = 0; j < C; j ++ ) {

			const k = ( j + 1 ) % C;
			const a = P[ i ][ j ], b = P[ i ][ k ], c = P[ i + 1 ][ k ], d = P[ i + 1 ][ j ];
			if ( area( a, b, c ) ) soup.tri( a, b, c, N[ i ][ j ], N[ i ][ k ], N[ i + 1 ][ k ], uv( i, j ), uv( i, k ), uv( i + 1, k ), col );
			if ( area( a, c, d ) ) soup.tri( a, c, d, N[ i ][ j ], N[ i + 1 ][ k ], N[ i + 1 ][ j ], uv( i, j ), uv( i + 1, k ), uv( i + 1, j ), col );

		}

	}

}

function loft( soup, ys, ringFn, N, col ) {

	const P = ys.map( ( y ) => ringPoints( ringFn( y ), y, N ) );
	pushGrid( soup, P, null, col );

}

// a capsule from A to B ( A == B gives a sphere ), r radius
function capsule( soup, A, B, r, col ) {

	const ax = B.clone().sub( A );
	if ( ax.lengthSq() < 1e-10 ) ax.set( 0, 1, 0 ); else ax.normalize();
	const u = Math.abs( ax.y ) < 0.9 ? V( 0, 1, 0 ).cross( ax ).normalize() : V( 1, 0, 0 ).cross( ax ).normalize();
	const v = ax.clone().cross( u );
	const C = 14, K = 6, P = [], Nn = [];
	for ( let h = 0; h < 2; h ++ ) {

		for ( let k = 0; k <= K; k ++ ) {

			const phi = ( h ? 0 : - Math.PI / 2 ) + Math.PI / 2 * k / K;
			if ( h === 0 && k === K ) continue; // the equator of the first cap is the equator of the second
			const rowP = [], rowN = [];
			for ( let j = 0; j < C; j ++ ) {

				const t = j / C * Math.PI * 2;
				const n = ax.clone().multiplyScalar( Math.sin( phi ) ).addScaledVector( u, Math.cos( phi ) * Math.cos( t ) ).addScaledVector( v, Math.cos( phi ) * Math.sin( t ) );
				rowN.push( n );
				rowP.push( ( h ? B : A ).clone().addScaledVector( n, r ) );

			}

			P.push( rowP ); Nn.push( rowN );

		}

	}

	pushGrid( soup, P, Nn, col );

}

// the one tall list of rows the body is cut into: fine at the fillets and the bumper, coarse on the flat runs
function bodyRows() {

	const ys = new Set();
	for ( let k = 0; k <= 8; k ++ ) ys.add( + ( 0.014 + 0.03 * Math.sin( Math.PI / 2 * k / 8 ) ).toFixed( 5 ) );
	for ( let y = 0.06; y < BODY_TOP - 0.014; y += 0.03 ) ys.add( + y.toFixed( 5 ) );
	for ( let y = BUMPER_Y - BUMPER_H / 2 - 0.004; y <= BUMPER_Y + BUMPER_H / 2 + 0.004; y += 0.004 ) ys.add( + y.toFixed( 5 ) );
	ys.add( SKIRT_TOP );
	for ( let k = 0; k <= 6; k ++ ) ys.add( + ( BODY_TOP - 0.014 + 0.014 * Math.sin( Math.PI / 2 * k / 6 ) ).toFixed( 5 ) );
	return [ ...ys ].sort( ( a, b ) => a - b );

}

function headRows() {

	const ys = new Set();
	for ( let k = 0; k <= 6; k ++ ) ys.add( + ( 1.13 + 0.012 * Math.sin( Math.PI / 2 * k / 6 ) ).toFixed( 5 ) );
	for ( let y = 1.16; y < HEAD_TOP - HEAD_DOME; y += 0.03 ) ys.add( + y.toFixed( 5 ) );
	ys.add( HEAD_TOP - HEAD_DOME );
	for ( let k = 1; k <= 16; k ++ ) ys.add( + ( HEAD_TOP - HEAD_DOME + HEAD_DOME * Math.sin( Math.PI / 2 * k / 16 ) ).toFixed( 5 ) );
	return [ ...ys ].sort( ( a, b ) => a - b );

}

const toShip = () => basisMatrix( MARS.right, UP, MARS.normal, MARS.base );

// the body, neck, plinth and both arms ( static ): one mesh in marsMaterial
function buildMars() {

	const soup = new Soup();
	const N = 72;
	loft( soup, bodyRows(), bodyRing, N, [ 0, 0, 0 ] );
	// the dark plinth under the skirt: it leaves a shadow gap where the shell meets the floor
	loft( soup, [ 0, 0.01, 0.018 ], () => ( { a: 0.172, b: 0.108, n: BODY_N } ), N, [ 3, 0, 0 ] );
	// the neck: a narrow dark stem between the shoulders and the head, the 1.5 cm groove
	loft( soup, [ BODY_TOP - 0.012, 1.1215, 1.135 ], () => ( { a: 0.16, b: 0.115, n: BODY_N } ), N, [ 3, 0, 0 ] );
	// the arms: two rounded segments each, folded against the sides at chest height, with dark joint caps
	for ( const s of [ - 1, 1 ] ) {

		const S = V( s * 0.214, 1.045, - 0.005 );
		const E = S.clone().add( V( s * 0.02, - 0.98, - 0.15 ).normalize().multiplyScalar( 0.22 ) );
		const F = E.clone().add( V( - s * 0.5, 0.12, 0.86 ).normalize().multiplyScalar( 0.2 ) );
		capsule( soup, S, E, 0.025, [ 2, 0, 0 ] );
		capsule( soup, E, F, 0.025, [ 2, 0, 0 ] );
		capsule( soup, E, E, 0.0285, [ 3, 0, 0 ] );

	}

	return soup.toGeometry().applyMatrix4( toShip() );

}

// the head segment ( it tilts and turns with him ): one mesh in marsMaterial, in ship space
export function buildMarsHead() {

	const soup = new Soup();
	loft( soup, headRows(), headRing, 72, [ 1, 0, 0 ] );
	return soup.toGeometry().applyMatrix4( toShip() );

}

// the point the head turns about: the middle of the neck, in ship space
export function marsNeck( out = new Vector3() ) {

	return out.copy( MARS.base ).addScaledVector( UP, MARS.headY );

}

// the front of the head at height y: the z a point at ( x, y ) sits on, for things laid on the face plate
function faceZ( x, y ) {

	const r = headRing( y );
	const zs = r.b * Math.pow( Math.max( 0, 1 - Math.pow( Math.abs( x ) / r.a, r.n ) ), 1 / r.n );
	return softMin( zs, MARS.faceZ, 0.004 );

}

// Mars' status ring: a thin amber rounded rectangle laid round the visor ( b is the brightness: 0.2 resting, 1 lit )
export function buildMarsCue( b ) {

	const soup = new Soup();
	const hw = MARS.visorW / 2 + 0.0065, hh = MARS.visorH / 2 + 0.0065, w = 0.0026, rad = 0.02;
	const pts = [];
	for ( let c = 0; c < 4; c ++ ) {

		const cx = ( c === 0 || c === 3 ? 1 : - 1 ) * ( hw - rad ), cy = ( c < 2 ? 1 : - 1 ) * ( hh - rad );
		for ( let k = 0; k <= 8; k ++ ) {

			const a = c * Math.PI / 2 + Math.PI / 2 * k / 8;
			pts.push( [ cx + Math.cos( a ) * rad, cy + Math.sin( a ) * rad, Math.cos( a ), Math.sin( a ) ] );

		}

	}

	const at = ( p, o ) => {

		const x = p[ 0 ] + p[ 2 ] * o, y = MARS.visorY + p[ 1 ] + p[ 3 ] * o;
		return V( x, y, faceZ( x, y ) + 0.0007 );

	};

	const f = V( 0, 0, 1 );
	for ( let i = 0; i < pts.length; i ++ ) {

		const p = pts[ i ], q = pts[ ( i + 1 ) % pts.length ];
		soup.quad( at( p, 0 ), at( p, w ), at( q, w ), at( q, 0 ), f, [ b, 0, 0 ] );

	}

	return soup.toGeometry().applyMatrix4( toShip() );

}

// the lamps, screen quads and Mars ( eye frame ); the dash, seats and shell are part of the craft model
export function buildCockpitGeometry() {

	const quads = screenQuads();
	// the console sits DASH_DROP lower than the mockup: its top stays well below the eye, so it frames the bottom of the window
	for ( const k in quads ) if ( k !== 'mars' ) quads[ k ].center.y -= DASH_DROP;
	const lamps = buildLamps();
	const mars = buildMars();
	return {
		quads,
		lamps: lamps.toGeometry().translate( 0, - DASH_DROP, 0 ),
		mars,
	};

}

