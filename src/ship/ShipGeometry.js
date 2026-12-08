import {
	BufferGeometry, Float32BufferAttribute, RoundedBoxGeometry, CylinderGeometry, ConeGeometry,
	LatheGeometry, SphereGeometry, TorusGeometry, mergeGeometries,
	Vector2, Vector3, Quaternion,
} from '../engine/index.js';
import { buildCockpitGeometry } from '../cockpit/CockpitBuild.js';

// Procedural geometry of the survey craft, in metres, in the ship's own space: +X starboard, +Y up,
// forward = -Z (the camera convention), nose at z = -9, main nozzle exit plane at z = +9.4.
// Everything is baked into this one space, so a surface snippet reading the local position sees the same
// coordinates on every part (panel lines and tiles are laid out in ship metres). Parts are merged per
// material: the whole ship is about ten draw calls.
//
// A near-future lifting body: a lofted fuselage (flat belly, a sharp chine, side walls leaning in 15 degrees,
// a rounded super-elliptic deck), blended delta wings growing out of the chine, two canted tail fins, a recessed
// aft bulkhead with three bell nozzles. White painted upper surfaces, black tiles below, dark carbon edges.
//
// Every geometry leaves here with position, normal and uv, non-indexed.

const DEG = Math.PI / 180;
const Y = new Vector3( 0, 1, 0 );
const TAN15 = Math.tan( 15 * DEG );

// fuselage stations: z, half width at the chine, deck height above the axis, belly depth below it, deck exponent
// (2 = ellipse, higher = boxier). The deck peaks over the crew area and the dorsal hump, then falls to the tail.
export const HULL = [
	{ z: - 9.0, w: 0.14, hT: 0.14, hB: 0.10, n: 2.2 },
	{ z: - 8.0, w: 0.38, hT: 0.40, hB: 0.26, n: 2.3 },
	{ z: - 6.5, w: 0.72, hT: 0.80, hB: 0.42, n: 2.4 },
	{ z: - 5.0, w: 0.95, hT: 1.08, hB: 0.52, n: 2.5 },
	{ z: - 3.0, w: 1.12, hT: 1.12, hB: 0.60, n: 2.6 },
	{ z: - 1.0, w: 1.20, hT: 1.30, hB: 0.64, n: 2.8 },
	{ z: 1.5, w: 1.32, hT: 1.22, hB: 0.66, n: 3.0 },
	{ z: 4.0, w: 1.55, hT: 1.00, hB: 0.66, n: 3.2 },
	{ z: 6.0, w: 1.70, hT: 0.88, hB: 0.66, n: 3.4 },
	// the engine fairing: from about z 6.5 the aft fuselage widens and deepens into a block around the bulkhead and the bell throats
	{ z: 7.2, w: 1.88, hT: 0.84, hB: 0.74, n: 3.8 },
	{ z: 8.6, w: 1.96, hT: 0.80, hB: 0.74, n: 3.8 },
];

const HULL_END_Z = 8.6; // the fairing shell ends here ...
const WING_TE_Z = 7.8; // wing trailing edge
const BULKHEAD_Z = 8.5; // ... and the aft bulkhead sits 0.1 inside it (the recess)
export const NOZZLE_Z = 8.35; // bell start, inside the fairing; only the skirts ( z 8.6 .. 9.4 ) protrude
export const EXIT_Z = 9.4; // bell exit plane (src/flight/tide.js TAIL_Z)
export const NOZZLE_LEN = EXIT_Z - NOZZLE_Z;
const BELL_EXIT_R = 0.95; // the exit radius of the bell profile below (outer wall), before scaling
// three bells: centre and two outboard, exit radius r (metres), axes along +Z
export const NOZZLES = [
	{ name: 'centre', x: 0, y: - 0.05, r: 0.55 },
	{ name: 'port', x: - 1.25, y: - 0.05, r: 0.4 },
	{ name: 'starboard', x: 1.25, y: - 0.05, r: 0.4 },
].map( ( n ) => ( { ...n, throatR: 0.36 * n.r } ) );
export const THROAT_Z = NOZZLE_Z + 0.28 * NOZZLE_LEN; // throat glow disc, inside the bell
export const PLUME_SCALE = ( n ) => n.r / BELL_EXIT_R; // the plume widths are authored for a 0.95 m bell

// wing planform: leading edge half span by z (straight from the nose strake to the tip), trailing edge and tip
const WING_ROOT_Y = 0.22; // slab thickness at the root, tapering to WING_TIP_T at the leading edge
const WING_TIP_T = 0.06;
const wingSpan = ( z ) => ( z <= - 3 ? 0.2 + ( z + 9 ) * ( 1.4 / 6 ) : z <= 6.5 ? 1.6 + ( z + 3 ) * ( 2.0 / 9.5 ) : 3.6 );
const wingRamp = ( z ) => Math.min( 1, Math.max( 0, ( z + 8.5 ) / 1.2 ) ); // the slab grows out of the chine

// the pilot's eye in ship space: the cockpit is modelled around this point. The cockpit interior is its own
// geometry (src/cockpit/CockpitBuild.js) and is drawn alone in the cockpit view; the exterior is hidden there,
// so the canopy only has to sit on the nose in front of the eye.
export const COCKPIT_EYE = new Vector3( 0, 0, 0 );

// ------------------------------------------------------------------------------ fuselage sections

// Catmull-Rom through the station table
function cr( key, z ) {

	const t = HULL, n = t.length;
	if ( z <= t[ 0 ].z ) return t[ 0 ][ key ];
	if ( z >= t[ n - 1 ].z ) return t[ n - 1 ][ key ];
	let i = 1;
	while ( z > t[ i ].z ) i ++;
	const a = t[ i - 1 ], b = t[ i ], p0 = t[ Math.max( i - 2, 0 ) ], p3 = t[ Math.min( i + 1, n - 1 ) ];
	const h = b.z - a.z, u = ( z - a.z ) / h;
	const m1 = ( b[ key ] - p0[ key ] ) / ( b.z - p0.z ) * h, m2 = ( p3[ key ] - a[ key ] ) / ( p3.z - a.z ) * h;
	const u2 = u * u, u3 = u2 * u;
	return ( 2 * u3 - 3 * u2 + 1 ) * a[ key ] + ( u3 - 2 * u2 + u ) * m1 + ( - 2 * u3 + 3 * u2 ) * b[ key ] + ( u3 - u2 ) * m2;

}

// the section at z: chine half width W, deck T, belly B, wall height hw, wall top ( xw, yw )
function sect( z ) {

	const W = cr( 'w', z ), T = cr( 'hT', z ), B = cr( 'hB', z ), n = cr( 'n', z );
	const hw = Math.max( 0.06, 0.28 * ( T + B ) );
	return { W, T, B, n, hw, xw: W - hw * TAN15, yw: - B + hw };

}

// a point on the upper surface: u in -1 .. 1 runs from the left wall top over the deck to the right wall top
function deckRaw( z, u ) {

	const s = sect( z ), th = ( 1 - Math.abs( u ) ) * Math.PI / 2, e = 2 / s.n;
	return new Vector3( Math.sign( u ) * s.xw * Math.pow( Math.cos( th ), e ), s.yw + ( s.T - s.yw ) * Math.pow( Math.sin( th ), e ), z );

}

// the same, lifted off the surface by `off` metres along the outward normal
function deckPoint( z, u, off = 0 ) {

	const p = deckRaw( z, u );
	if ( ! off ) return p;
	const d = 0.02;
	const dz = deckRaw( z + d, u ).sub( deckRaw( z - d, u ) );
	const du = deckRaw( z, Math.min( u + d, 1 ) ).sub( deckRaw( z, Math.max( u - d, - 1 ) ) );
	const n = new Vector3().crossVectors( du, dz ).normalize();
	if ( n.x * p.x + n.y * 0.2 < 0 ) n.negate();
	return p.addScaledVector( n, off );

}

// the deck point at |x| = x0 on the +X side
function deckAtX( z, x0 ) {

	let lo = 0.0, hi = 1;
	for ( let i = 0; i < 30; i ++ ) {

		const mid = ( lo + hi ) / 2;
		if ( deckRaw( z, mid ).x < x0 ) lo = mid; else hi = mid;

	}

	return deckRaw( z, ( lo + hi ) / 2 );

}

// closed outline of the section at z, from the left chine over the deck to the right chine and back
const LOOP_N = 16;
function loopPoints( z ) {

	const s = sect( z ), pts = [ new Vector3( - s.W, - s.B, z ) ];
	for ( let k = 0; k <= LOOP_N; k ++ ) pts.push( deckRaw( z, - 1 + 2 * k / LOOP_N ) );
	pts.push( new Vector3( s.W, - s.B, z ), new Vector3( - s.W, - s.B, z ) );
	return pts;

}

// ------------------------------------------------------------------------------ mesh helpers

// A grid mesh from P( i, j ): smooth normals from the neighbouring quads, flipped as a whole toward `hint`
// (a Vector3 or a function of the position). Returns non-indexed position / normal / uv arrays.
const _a = new Vector3(), _b = new Vector3(), _c = new Vector3();
function gridMesh( nr, nc, P, hint ) {

	const V = [], N = [];
	for ( let i = 0; i < nr; i ++ ) {

		V.push( [] );
		N.push( [] );
		for ( let j = 0; j < nc; j ++ ) { V[ i ].push( P( i, j ) ); N[ i ].push( new Vector3() ); }

	}

	const quadN = ( i, j ) => {

		const A = V[ i ][ j ], B = V[ i + 1 ][ j ], C = V[ i ][ j + 1 ], D = V[ i + 1 ][ j + 1 ];
		const n = new Vector3().crossVectors( _a.subVectors( B, A ), _b.subVectors( C, A ) );
		return n.add( _c.crossVectors( _a.subVectors( D, B ), _b.subVectors( C, B ) ) );

	};

	for ( let i = 0; i < nr - 1; i ++ ) {

		for ( let j = 0; j < nc - 1; j ++ ) {

			const n = quadN( i, j );
			N[ i ][ j ].add( n ); N[ i + 1 ][ j ].add( n ); N[ i ][ j + 1 ].add( n ); N[ i + 1 ][ j + 1 ].add( n );

		}

	}

	let score = 0;
	const h = new Vector3();
	for ( let i = 0; i < nr; i ++ ) {

		for ( let j = 0; j < nc; j ++ ) {

			if ( N[ i ][ j ].lengthSq() < 1e-20 ) N[ i ][ j ].set( 0, 1, 0 ); else N[ i ][ j ].normalize();
			score += N[ i ][ j ].dot( typeof hint === 'function' ? hint( V[ i ][ j ], h ) : hint );

		}

	}

	const flip = score < 0;
	const pos = [], nrm = [], uv = [];
	const push = ( i, j ) => {

		const p = V[ i ][ j ], n = N[ i ][ j ], f = flip ? - 1 : 1;
		pos.push( p.x, p.y, p.z );
		nrm.push( n.x * f, n.y * f, n.z * f );
		uv.push( j / ( nc - 1 ), i / ( nr - 1 ) );

	};

	const tri = ( a, b, c ) => {

		const e = new Vector3().crossVectors( _a.subVectors( V[ b[ 0 ] ][ b[ 1 ] ], V[ a[ 0 ] ][ a[ 1 ] ] ), _b.subVectors( V[ c[ 0 ] ][ c[ 1 ] ], V[ a[ 0 ] ][ a[ 1 ] ] ) );
		if ( e.lengthSq() < 1e-14 ) return;
		if ( flip ) { push( ...a ); push( ...c ); push( ...b ); } else { push( ...a ); push( ...b ); push( ...c ); }

	};

	for ( let i = 0; i < nr - 1; i ++ ) {

		for ( let j = 0; j < nc - 1; j ++ ) {

			tri( [ i, j ], [ i + 1, j ], [ i, j + 1 ] );
			tri( [ i + 1, j ], [ i + 1, j + 1 ], [ i, j + 1 ] );

		}

	}

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	g.setAttribute( 'uv', new Float32BufferAttribute( uv, 2 ) );
	return g;

}

// a flat quad from four corners ( p00, p01 along j; p10, p11 the next row )
const quad = ( p00, p01, p10, p11, hint ) => gridMesh( 2, 2, ( i, j ) => ( i ? ( j ? p11 : p10 ) : ( j ? p01 : p00 ) ).clone(), hint );

// a triangle fan from `center` over a closed loop, facing `hint`
const fan = ( loop, center, hint ) => gridMesh( 2, loop.length, ( i, j ) => ( i ? center.clone() : loop[ j ].clone() ), hint );

// non-indexed position / normal / uv only; uv set to ( u, v ) when given
function clean( g, u = 0.5, v = 1 ) {

	const n = g.index ? g.toNonIndexed() : g;
	const out = new BufferGeometry();
	const pos = n.attributes.position;
	out.setAttribute( 'position', new Float32BufferAttribute( pos.array.slice(), 3 ) );
	if ( ! n.attributes.normal ) n.computeVertexNormals();
	out.setAttribute( 'normal', new Float32BufferAttribute( n.attributes.normal.array.slice(), 3 ) );
	const a = new Float32Array( pos.count * 2 );
	for ( let i = 0; i < pos.count; i ++ ) { a[ i * 2 ] = u; a[ i * 2 + 1 ] = v; }
	out.setAttribute( 'uv', new Float32BufferAttribute( a, 2 ) );
	return out;

}

// a cylinder between two points
function strut( a, b, r, seg = 8 ) {

	const d = new Vector3().subVectors( b, a );
	const len = d.length();
	const g = new CylinderGeometry( r, r, len, seg, 1, false );
	g.applyQuaternion( new Quaternion().setFromUnitVectors( Y, d.normalize() ) );
	const m = new Vector3().addVectors( a, b ).multiplyScalar( 0.5 );
	return g.translate( m.x, m.y, m.z );

}

// a patch on the deck over z0 .. z1, u from uLo( z ) to uHi( z ), lifted by `off`
function deckPatch( z0, z1, uLo, uHi, nz, nu, off ) {

	return gridMesh( nz + 1, nu + 1, ( i, j ) => {

		const z = z0 + ( z1 - z0 ) * i / nz, a = uLo( z ), b = uHi( z );
		return deckPoint( z, a + ( b - a ) * j / nu, off );

	}, ( p, o ) => o.set( p.x, 0.2, 0 ) );

}

function lerpTable( pairs, z ) {

	if ( z <= pairs[ 0 ][ 0 ] ) return pairs[ 0 ][ 1 ];
	for ( let i = 1; i < pairs.length; i ++ ) {

		if ( z <= pairs[ i ][ 0 ] ) {

			const a = pairs[ i - 1 ], b = pairs[ i ];
			return a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * ( z - a[ 0 ] ) / ( b[ 0 ] - a[ 0 ] );

		}

	}

	return pairs[ pairs.length - 1 ][ 1 ];

}

// ------------------------------------------------------------------------------ canopy

// flush windshield: the half width of the glazed area on the deck ( in u ) by z, nose to rear edge
const CANOPY_Z0 = - 6.8, CANOPY_Z1 = - 3.8, CANOPY_BAR_Z = - 5.25;
const CANOPY_U = [ [ - 6.8, 0.22 ], [ - 6.2, 0.5 ], [ - 5.4, 0.74 ], [ - 4.5, 0.8 ], [ - 3.8, 0.7 ] ];
const canopyU = ( z ) => lerpTable( CANOPY_U, z );

function buildGlass() {

	const off = 0.02, post = 0.03, rim = 0.04;
	const parts = [];
	for ( const s of [ - 1, 1 ] ) {

		const lo = ( z ) => ( s < 0 ? - canopyU( z ) + rim : post ), hi = ( z ) => ( s < 0 ? - post : canopyU( z ) - rim );
		parts.push( deckPatch( CANOPY_Z0 + 0.05, CANOPY_BAR_Z - 0.04, lo, hi, 6, 4, off ) ); // windscreen
		parts.push( deckPatch( CANOPY_BAR_Z + 0.04, CANOPY_Z1 - 0.05, lo, hi, 6, 4, off ) ); // side and roof

	}

	return mergeGeometries( parts );

}

// the canopy frame: centre post, cross bar, outer rim and rear edge, thin dark ribbons just above the glass
function canopyFrames() {

	const off = 0.03, post = 0.03, rim = 0.04, bar = 0.04, parts = [];
	const c = ( v ) => () => v;
	parts.push( deckPatch( CANOPY_Z0, CANOPY_Z1, c( - post ), c( post ), 8, 1, off ) );
	parts.push( deckPatch( CANOPY_BAR_Z - bar, CANOPY_BAR_Z + bar, ( z ) => - canopyU( z ), ( z ) => canopyU( z ), 1, 14, off ) );
	parts.push( deckPatch( CANOPY_Z1 - 0.06, CANOPY_Z1, ( z ) => - canopyU( z ), ( z ) => canopyU( z ), 1, 14, off ) );
	for ( const s of [ - 1, 1 ] ) {

		parts.push( deckPatch( CANOPY_Z0, CANOPY_Z1, ( z ) => ( s < 0 ? - canopyU( z ) : canopyU( z ) - rim ), ( z ) => ( s < 0 ? - canopyU( z ) + rim : canopyU( z ) ), 12, 1, off ) );

	}

	return parts;

}

// ------------------------------------------------------------------------------ parts

// stations along the fuselage; the wing slab uses the same rows from z = -8.5 to its trailing edge, so every shared
// edge ( chine, wing root ) has identical vertices on both sides and cannot crack
const ZS = [];
for ( let i = 0; i <= 33; i ++ ) ZS.push( - 9 + 0.5 * i );
ZS.push( WING_TE_Z, 8.2, HULL_END_Z );
const WING_ROWS = ZS.filter( ( z ) => z >= - 8.5 && z <= WING_TE_Z );

function fuselageUpper() {

	return gridMesh( ZS.length, LOOP_N + 3, ( i, j ) => {

		const z = ZS[ i ], s = sect( z );
		if ( j === 0 ) return new Vector3( - s.W, - s.B, z );
		if ( j === LOOP_N + 2 ) return new Vector3( s.W, - s.B, z );
		return deckRaw( z, - 1 + 2 * ( j - 1 ) / LOOP_N );

	}, ( p, o ) => o.set( p.x, 0.2, 0 ) );

}

function fuselageBelly() {

	return gridMesh( ZS.length, 3, ( i, j ) => {

		const z = ZS[ i ], s = sect( z );
		return new Vector3( ( j - 1 ) * s.W, - s.B, z );

	}, Y.clone().negate() );

}

// the wing slab of one side: white top, black underside, dark carbon around the leading edge and tip
function wingSide( s ) {

	const rows = WING_ROWS;
	const row = ( z ) => {

		const sc = sect( z ), xo = wingSpan( z ), xr = sc.W - 0.1;
		return { z, yb: - sc.B, xr, xo, d: Math.min( 0.1, 0.4 * ( xo - xr ) ), ramp: wingRamp( z ), W: sc.W };

	};

	const R = rows.map( row );
	const thick = ( r, x ) => ( r.xo - r.xr < 1e-6 ? 0 : ( WING_ROOT_Y + ( WING_TIP_T - WING_ROOT_Y ) * ( x - r.xr ) / ( r.xo - r.xr ) ) * r.ramp );
	const top = ( r, x ) => new Vector3( s * x, r.yb + thick( r, x ), r.z );
	const bot = ( r, x ) => new Vector3( s * x, r.yb, r.z );
	const white = [], tile = [], carbon = [];
	const NW = 5;
	const topX = ( r, k ) => r.xr + ( r.xo - r.d - r.xr ) * k / NW;
	const botX = ( r, k ) => r.W + ( r.xo - r.d - r.W ) * k / NW;
	const up = Y, down = Y.clone().negate();

	white.push( gridMesh( R.length, NW + 1, ( i, j ) => top( R[ i ], topX( R[ i ], j ) ), up ) );
	carbon.push( gridMesh( R.length, 2, ( i, j ) => top( R[ i ], j ? R[ i ].xo : R[ i ].xo - R[ i ].d ), up ) );
	tile.push( gridMesh( R.length, NW + 1, ( i, j ) => bot( R[ i ], botX( R[ i ], j ) ), down ) );
	carbon.push( gridMesh( R.length, 2, ( i, j ) => bot( R[ i ], j ? R[ i ].xo : R[ i ].xo - R[ i ].d ), down ) );
	// the leading edge and tip face: a strip as high as the slab at its outer edge
	carbon.push( gridMesh( R.length, 2, ( i, j ) => ( j ? top( R[ i ], R[ i ].xo ) : bot( R[ i ], R[ i ].xo ) ), ( p, o ) => o.set( s, 0, 0 ) ) );
	// the trailing edge face, root to tip
	const last = R[ R.length - 1 ];
	carbon.push( gridMesh( NW + 2, 2, ( i, j ) => {

		const x = i <= NW ? topX( last, i ) : last.xo;
		return j ? top( last, x ) : bot( last, x );

	}, Y.clone().set( 0, 0, 1 ) ) );
	return { white, tile, carbon };

}

// a canted tail fin on one side: swept leading edge, thin slab
function finSide( s ) {

	const cs = Math.cos( 20 * DEG ), sn = Math.sin( 20 * DEG );
	const up = new Vector3( s * sn, cs, 0 ), perp = new Vector3( cs, - s * sn, 0 );
	const base = ( z ) => deckAtX( z, 1.25 ).setX( s * 1.25 ).add( new Vector3( 0, - 0.1, 0 ) );
	const H = 1.6, tR = 0.04, tT = 0.022;
	const pt = ( z, h, t ) => base( z ).addScaledVector( up, h ).addScaledVector( perp, t );
	const LEr = 5.5, TEr = 8.0, LEt = 6.9, TEt = 8.0;
	const pole = ( z, h ) => [ pt( z, h, - ( h > 0 ? tT : tR ) ), pt( z, h, h > 0 ? tT : tR ) ];
	const [ a0, a1 ] = pole( LEr, 0 ), [ b0, b1 ] = pole( TEr, 0 ), [ c0, c1 ] = pole( TEt, H ), [ d0, d1 ] = pole( LEt, H );
	const nT = perp.clone().multiplyScalar( - 1 ), nP = perp.clone();
	const white = [
		quad( a0, b0, d0, c0, nT ), quad( a1, b1, d1, c1, nP ), // the two sides
		quad( d0, c0, d1, c1, up ), // top edge
		quad( b0, b1, c0, c1, new Vector3( 0, 0, 1 ) ), // trailing edge
	];
	const carbon = [ quad( a0, a1, d0, d1, new Vector3( 0, 0, - 1 ).addScaledVector( up, - 0.3 ) ) ]; // leading edge
	const tip = new Vector3().addVectors( c0, c1 ).multiplyScalar( 0.5 ); // trailing top corner, for the strobe
	return { white, carbon, tip };

}

function buildHull() {

	const wings = [ wingSide( - 1 ), wingSide( 1 ) ], fins = [ finSide( - 1 ), finSide( 1 ) ];
	const white = [ fuselageUpper(), fan( loopPoints( - 9 ).slice( 0, LOOP_N + 4 ), new Vector3( 0, ( sect( - 9 ).T - sect( - 9 ).B ) / 2, - 9 ), new Vector3( 0, 0, - 1 ) ) ];
	for ( const w of wings ) white.push( ...w.white );
	for ( const f of fins ) white.push( ...f.white );
	return mergeGeometries( white );

}

function buildTiles() {

	const parts = [ fuselageBelly() ];
	for ( const s of [ - 1, 1 ] ) parts.push( ...wingSide( s ).tile );
	// the dark gap ring round each bell on the bulkhead
	for ( const n of NOZZLES ) {

		const ring = ( r ) => ( j ) => new Vector3( n.x + r * Math.cos( j / 28 * Math.PI * 2 ), n.y + r * Math.sin( j / 28 * Math.PI * 2 ), BULKHEAD_Z + 0.004 );
		parts.push( gridMesh( 2, 29, ( i, j ) => ring( ( i ? 0.6 : 0.42 ) * n.r )( j ), new Vector3( 0, 0, 1 ) ) );

	}

	return mergeGeometries( parts );

}

// RCS thruster blocks sit on the walls; they are dark carbon, with the nozzle cones in metal
function buildCarbon() {

	const parts = [];
	for ( const s of [ - 1, 1 ] ) {

		const w = wingSide( s ), f = finSide( s );
		parts.push( ...w.carbon, ...f.carbon );

	}

	parts.push( ...canopyFrames() );
	for ( const q of RCS_QUADS ) parts.push( clean( new RoundedBoxGeometry( 0.34, 0.36, 0.42, 2, 0.05 ).translate( q.x, q.y, q.z ) ) );
	return mergeGeometries( parts );

}

// flush radiator panels on the upper aft deck, fine fin lines in the material
function buildRadiators() {

	const parts = [];
	for ( const s of [ - 1, 1 ] ) {

		parts.push( deckPatch( 1.0, 6.0, () => ( s < 0 ? - 0.42 : 0.1 ), () => ( s < 0 ? - 0.1 : 0.42 ), 10, 4, 0.014 ) );

	}

	return mergeGeometries( parts );

}

function buildMetal() {

	const parts = [];

	// aft bulkhead: one flat plate closing the section, recessed 0.2 m inside the shell
	const loop = loopPoints( BULKHEAD_Z ).slice( 0, LOOP_N + 4 );
	parts.push( fan( loop, new Vector3( 0, ( sect( BULKHEAD_Z ).T - sect( BULKHEAD_Z ).B ) / 2, BULKHEAD_Z ), new Vector3( 0, 0, 1 ) ) );

	// a thin collar ring round each bell where it leaves the bulkhead
	for ( const n of NOZZLES ) parts.push( clean( new TorusGeometry( 0.6 * n.r, 0.03, 5, 28 ).translate( n.x, n.y, BULKHEAD_Z + 0.01 ) ) );

	// RCS nozzles
	for ( const t of RCS_THRUSTERS ) {

		const apex = new Vector3( t.pos.x, t.pos.y, t.pos.z ).addScaledVector( t.dir, - 0.18 );
		const g = new ConeGeometry( 0.085, 0.2, 10, 1, true );
		g.applyQuaternion( new Quaternion().setFromUnitVectors( Y, t.dir.clone().negate() ) );
		const mid = new Vector3().addVectors( apex, t.pos ).multiplyScalar( 0.5 );
		parts.push( clean( g.translate( mid.x, mid.y, mid.z ) ) );

	}

	// docking ring on the upper deck
	const dz = - 1.5, dy = deckRaw( dz, 0 ).y;
	parts.push( clean( new CylinderGeometry( 0.44, 0.5, 0.1, 24, 1 ).translate( 0, dy + 0.03, dz ) ) );
	parts.push( clean( new TorusGeometry( 0.42, 0.035, 5, 24 ).rotateX( Math.PI / 2 ).translate( 0, dy + 0.1, dz ) ) );

	// two antenna stubs
	for ( const [ z, h ] of [ [ - 0.3, 0.5 ], [ 3.3, 0.38 ] ] ) {

		const y = deckRaw( z, 0 ).y;
		parts.push( clean( strut( new Vector3( 0, y - 0.02, z ), new Vector3( 0, y + h, z ), 0.022, 6 ) ) );
		parts.push( clean( new SphereGeometry( 0.04, 6, 4 ).translate( 0, y + h, z ) ) );

	}

	return mergeGeometries( parts );

}

// bell nozzle shells (outer wall, lip, inner wall), axis +Z, start NOZZLE_Z, exit EXIT_Z; profile ( r, z ) as fractions
// of the exit radius and the length
const BELL = {
	outer: [ [ 0.4, 0 ], [ 0.33, 0.08 ], [ 0.37, 0.19 ], [ 0.5, 0.39 ], [ 0.66, 0.61 ], [ 0.84, 0.83 ], [ 1.0, 1.0 ] ],
	inner: [ [ 0.95, 1.0 ], [ 0.8, 0.83 ], [ 0.61, 0.61 ], [ 0.44, 0.39 ], [ 0.31, 0.19 ], [ 0.25, 0.08 ], [ 0.0, 0.08 ] ],
};

function buildNozzle() {

	const parts = [];
	for ( const n of NOZZLES ) {

		const pts = [ ...BELL.outer, [ 1.02, 1.008 ], ...BELL.inner ].map( ( p ) => new Vector2( p[ 0 ] * n.r, p[ 1 ] * NOZZLE_LEN ) );
		parts.push( clean( new LatheGeometry( pts, 28 ).rotateX( Math.PI / 2 ).translate( n.x, n.y, NOZZLE_Z ) ) );

	}

	return mergeGeometries( parts );

}

function buildLights() {

	// nav lamps: tiny domes at the wingtips and on top of the starboard fin
	const sphere = ( x, y, z, r ) => clean( new SphereGeometry( r, 8, 6 ).translate( x, y, z ) );
	const tipY = - sect( 7.0 ).B + 0.04, fin = finSide( 1 ).tip;
	return {
		port: sphere( - 3.56, tipY, 7.0, 0.05 ),
		starboard: sphere( 3.56, tipY, 7.0, 0.05 ),
		strobe: sphere( fin.x, fin.y + 0.06, fin.z - 0.1, 0.07 ),
	};

}

// Cockpit interior, seen only from the pilot's eye: one windshield, the dash with its six screens, the padded cabin
// shell and Mars. The geometry, merged per material, lives in src/cockpit/CockpitBuild.js; the eye is the origin.
function buildCockpit() {

	return buildCockpitGeometry();

}

// unit plume cone: base radius 1 at z = 0, apex at z = 1
export function plumeGeometry() {

	return clean( new ConeGeometry( 1, 1, 28, 10, true ).translate( 0, 0.5, 0 ).rotateX( Math.PI / 2 ) );

}

// unit exhaust sheath: open tube, z 0 at the nozzle to 1, radius 1 flaring to 1.5
export function exhaustGeometry() {

	const pts = [];
	for ( let i = 0; i <= 14; i ++ ) { const t = i / 14; pts.push( new Vector2( 1 + 0.5 * t, t ) ); }
	return clean( new LatheGeometry( pts, 24 ).rotateX( Math.PI / 2 ) );

}

// unit disc (radius 1, normal along z)
export function throatGeometry() {

	return clean( new LatheGeometry( [ new Vector2( 0, 0 ), new Vector2( 1, 0 ) ], 20 ).rotateX( Math.PI / 2 ) );

}

// four RCS quads ( nose pair on the nose sides, tail pair at the wing roots ); each has an up / down / fore / aft nozzle.
// Blocks sit on the sloping side walls, their centres just outside the wall surface.
function wallSeat( z, y ) {

	return sect( z ).W - ( y + sect( z ).B ) * TAN15 + 0.03;

}

const NOSE_QY = - sect( - 6.6 ).B + 0.3, TAIL_QY = - sect( 7.15 ).B + WING_ROOT_Y + 0.18;
export const RCS_QUADS = [
	{ name: 'nose port', x: - wallSeat( - 6.6, NOSE_QY ), y: NOSE_QY, z: - 6.6 },
	{ name: 'nose starboard', x: wallSeat( - 6.6, NOSE_QY ), y: NOSE_QY, z: - 6.6 },
	{ name: 'tail port', x: - wallSeat( 7.15, TAIL_QY ), y: TAIL_QY, z: 7.15 },
	{ name: 'tail starboard', x: wallSeat( 7.15, TAIL_QY ), y: TAIL_QY, z: 7.15 },
];

// 16 thrusters: exhaust direction, nozzle exit position, and the torque each produces (r x F, F = - exhaust)
export const RCS_THRUSTERS = [];
for ( const q of RCS_QUADS ) {

	const side = Math.sign( q.x );
	for ( const d of [ [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, - 1 ], [ 0, 0, 1 ] ] ) {

		const dir = new Vector3( ...d );
		const pos = new Vector3( q.x + side * 0.1, q.y, q.z ).addScaledVector( dir, 0.3 );
		const F = dir.clone().negate();
		const torque = new Vector3( pos.x, pos.y, pos.z ).cross( F );
		RCS_THRUSTERS.push( { quad: q.name, dir, pos, torque } );

	}

}

export function buildShipGeometry() {

	return {
		hull: buildHull(),
		tiles: buildTiles(),
		carbon: buildCarbon(),
		glass: buildGlass(),
		radiators: buildRadiators(),
		metal: buildMetal(),
		nozzle: buildNozzle(),
		lights: buildLights(),
		plume: plumeGeometry(),
		exhaust: exhaustGeometry(),
		throat: throatGeometry(),
		cockpitEye: COCKPIT_EYE.clone(),
		cockpit: buildCockpit(),
	};

}
