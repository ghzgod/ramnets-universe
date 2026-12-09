import {
	BufferGeometry, Float32BufferAttribute, LatheGeometry, SphereGeometry, TorusGeometry, ConeGeometry, CylinderGeometry,
	mergeGeometries, ShapeUtils, Vector2, Vector3, Quaternion,
} from '../engine/index.js';
import { buildCockpitGeometry } from '../cockpit/CockpitBuild.js';

// Procedural geometry of the Ranger-class survey craft, in metres, in the hull's own space: +X starboard, +Y up,
// forward = -Z (the camera convention), nose at z = -9, main nozzle exit plane at z = +9.4 (18.4 m, 7 m wide).
//
// A long flat "coffin" lifting body: a white faceted deck, a raised polygonal canopy hump over the forward third
// carrying a cluster of dark windows set in real recesses, a black chined skirt of heat-shield tiles wrapped round
// every side, a black ribbed nose band, two thin black blade wings rooted low on the mid-body chine and raking
// aft and out, and a squared black engine block across the stern with a row of round bell and RCS holes.
// Every face is flat (planar facets, flat normals); long faces are cut into ~0.8 m cells so the tidal stretch
// bends them. All parts are merged per material: the exterior is about ten draw calls.
//
// Frames: the ship group's origin is the pilot's eye (the cockpit layout is authored around it); the exterior hangs in
// a child group offset by -SEAT, so a hull coordinate minus SEAT is a ship-group coordinate.

const Y = new Vector3( 0, 1, 0 );
const V3 = ( x, y, z ) => new Vector3( x, y, z );

// ---------------------------------------------------------------------------------------------- planform

const ZT = [ - 9, - 8, - 6.5, - 4.5, - 3, 0, 3, 6, 8.6 ]; // deck half width table ( white deck edge )
export const HULL_WIDE = 1.45; // body width scale: the film Ranger is about half as wide as it is long
const WT = [ 1.1, 1.5, 2.1, 2.8, 3.0, 2.9, 2.6, 2.35, 2.2 ].map( ( w ) => w * HULL_WIDE );
export const HULL = ZT.map( ( z, i ) => ( { z, w: WT[ i ] } ) );
const lerpT = ( z ) => {

	if ( z <= ZT[ 0 ] ) return WT[ 0 ];
	for ( let i = 1; i < ZT.length; i ++ ) if ( z <= ZT[ i ] ) return WT[ i - 1 ] + ( WT[ i ] - WT[ i - 1 ] ) * ( z - ZT[ i - 1 ] ) / ( ZT[ i ] - ZT[ i - 1 ] );
	return WT[ WT.length - 1 ];

};

const DECK_Y = 1.1; // the flat deck
const CHINE_Y = 0.4; // the hard chine, the skirt flares out and down to it
const BELLY_Y = - 1.25;
const SKIRT = 0.5; // outward flare of the skirt
const SLOPE_IN = 0.9; // the underside leans in again, chine to belly edge
const HUMP_TOP = 1.65;
const HUMP_C = V3( 0, 0, - 4.6 ); // scale centre of the hump rings
export const NOSE_BAND_Z = - 8.1; // nose band ends here ( black ribs ), white deck from here
export const STERN_DECK_Z = 6.8; // black engine block top from here
const STERN_Z = 8.6; // the stern face

export const NOZZLE_Z = 8.35; // bell start, inside the block; only the skirts ( z 8.6 .. 9.4 ) protrude
export const EXIT_Z = 9.4; // bell exit plane (src/flight/tide.js TAIL_Z)
export const NOZZLE_LEN = EXIT_Z - NOZZLE_Z;
const BELL_EXIT_R = 0.95; // the exit radius of the bell profile below (outer wall), before scaling
// three main bells in a row on the stern face; exit radius r (metres), axes along +Z
export const NOZZLES = [
	{ name: 'centre', x: 0, y: - 0.07, r: 0.55 },
	{ name: 'port', x: - 1.3, y: - 0.07, r: 0.4 },
	{ name: 'starboard', x: 1.3, y: - 0.07, r: 0.4 },
].map( ( n ) => ( { ...n, throatR: 0.36 * n.r } ) );
export const THROAT_Z = NOZZLE_Z + 0.28 * NOZZLE_LEN; // throat glow disc, inside the bell
export const PLUME_SCALE = ( n ) => n.r / BELL_EXIT_R; // the plume widths are authored for a 0.95 m bell

// the pilot's eye in hull coordinates, and the offset between the hull frame and the ship group's frame (eye = origin)
export const SEAT = V3( - 0.62, 0.71, - 3.6 );
export const COCKPIT_EYE = new Vector3( 0, 0, 0 ); // ship group frame: the cockpit is authored around the eye
export const HULL_OFFSET = SEAT.clone().negate(); // hull group position in the ship group
export const CENTER_OFFSET = HULL_OFFSET.clone(); // where the hull's own origin lies in the ship group frame

const secAt = ( z ) => {

	const wd = lerpT( z );
	return { wd, wc: wd + SKIRT, wb: wd + SKIRT - SLOPE_IN };

};

// ---------------------------------------------------------------------------------------------- mesher

// Flat-shaded triangle soup. A hint orients each face: a Vector3 is a point inside the solid (the normal points away from
// it), { n } is the wanted normal direction.
class Mesher {

	constructor() { this.p = []; this.n = []; }

	tri( a, b, c, h ) {

		const n = new Vector3().crossVectors( new Vector3().subVectors( b, a ), new Vector3().subVectors( c, a ) );
		if ( n.lengthSq() < 1e-14 ) return;
		n.normalize();
		const mid = new Vector3().add( a ).add( b ).add( c ).multiplyScalar( 1 / 3 );
		const d = h.isVector3 ? n.dot( mid.clone().sub( h ) ) : n.dot( h.n );
		if ( d < 0 ) { n.negate(); [ b, c ] = [ c, b ]; }
		this.p.push( a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z );
		for ( let i = 0; i < 3; i ++ ) this.n.push( n.x, n.y, n.z );

	}

	// planar quad a b c d ( in order ), cut into cells no longer than `cell` metres
	quad( a, b, c, d, h, cell = 0.8 ) {

		const nu = Math.max( 1, Math.ceil( Math.max( a.distanceTo( b ), d.distanceTo( c ) ) / cell ) );
		const nv = Math.max( 1, Math.ceil( Math.max( a.distanceTo( d ), b.distanceTo( c ) ) / cell ) );
		const P = ( i, j ) => {

			const u = i / nu, v = j / nv;
			return a.clone().lerp( b, u ).lerp( d.clone().lerp( c, u ), v );

		};

		for ( let i = 0; i < nu; i ++ ) for ( let j = 0; j < nv; j ++ ) {

			const p00 = P( i, j ), p10 = P( i + 1, j ), p11 = P( i + 1, j + 1 ), p01 = P( i, j + 1 );
			this.tri( p00, p10, p11, h );
			this.tri( p00, p11, p01, h );

		}

	}

	poly( pts, h ) {

		for ( let i = 1; i < pts.length - 1; i ++ ) this.tri( pts[ 0 ], pts[ i ], pts[ i + 1 ], h );

	}

	// a triangle cut into 4^level cells
	tess( a, b, c, h, level = 2 ) {

		if ( level <= 0 ) { this.tri( a, b, c, h ); return; }
		const ab = a.clone().lerp( b, 0.5 ), bc = b.clone().lerp( c, 0.5 ), ca = c.clone().lerp( a, 0.5 );
		this.tess( a, ab, ca, h, level - 1 ); this.tess( ab, b, bc, h, level - 1 );
		this.tess( ca, bc, c, h, level - 1 ); this.tess( ab, bc, ca, h, level - 1 );

	}

	box( c, hx, hy, hz ) {

		const faces = [ [ 1, 0, 0 ], [ - 1, 0, 0 ], [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, 1 ], [ 0, 0, - 1 ] ];
		for ( const f of faces ) {

			const n = V3( ...f ), s = V3( f[ 1 ] || f[ 2 ] ? 1 : 0, f[ 0 ] ? 1 : 0, 0 ), t = V3( 0, 0, 0 );
			const ax = [ V3( 1, 0, 0 ), V3( 0, 1, 0 ), V3( 0, 0, 1 ) ], hs = [ hx, hy, hz ];
			const k = f.findIndex( ( v ) => v !== 0 );
			const o = ( k + 1 ) % 3, q = ( k + 2 ) % 3;
			const ctr = c.clone().addScaledVector( n, hs[ k ] );
			const e1 = ax[ o ].clone().multiplyScalar( hs[ o ] ), e2 = ax[ q ].clone().multiplyScalar( hs[ q ] );
			void s; void t;
			this.quad( ctr.clone().sub( e1 ).sub( e2 ), ctr.clone().add( e1 ).sub( e2 ), ctr.clone().add( e1 ).add( e2 ), ctr.clone().sub( e1 ).add( e2 ), { n }, 9 );

		}

	}

	geometry( { color = null } = {} ) {

		const g = new BufferGeometry();
		g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( this.p ), 3 ) );
		g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( this.n ), 3 ) );
		const cnt = this.p.length / 3;
		g.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( cnt * 2 ), 2 ) );
		if ( color ) {

			const c = new Float32Array( cnt * 3 );
			for ( let i = 0; i < cnt; i ++ ) c.set( color, i * 3 );
			g.setAttribute( 'color', new Float32BufferAttribute( c, 3 ) );
			g.userData.keepUV = true;

		}

		return g;

	}

	get empty() { return this.p.length === 0; }

}

// non-indexed position / normal / uv, from a three-style primitive
function clean( g ) {

	const n = g.index ? g.toNonIndexed() : g;
	const out = new BufferGeometry();
	out.setAttribute( 'position', new Float32BufferAttribute( n.attributes.position.array.slice(), 3 ) );
	if ( ! n.attributes.normal ) n.computeVertexNormals();
	out.setAttribute( 'normal', new Float32BufferAttribute( n.attributes.normal.array.slice(), 3 ) );
	out.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( n.attributes.position.count * 2 ), 2 ) );
	return out;

}

const merge = ( list ) => mergeGeometries( list.filter( Boolean ) );

// ---------------------------------------------------------------------------------------------- stations

// the nose is a wedge: the deck slopes down to the nose tip from NOSE_SLOPE_Z and the belly rises toward the nose
export const NOSE_SLOPE_Z = - 8.35;
const NOSE_DROP = 0.78;
const clamp01 = ( x ) => Math.max( 0, Math.min( 1, x ) );
const deckY = ( z ) => DECK_Y - NOSE_DROP * clamp01( ( NOSE_SLOPE_Z - z ) / ( NOSE_SLOPE_Z + 9 ) );
const chineY = ( z ) => Math.min( CHINE_Y, deckY( z ) - 0.14 );
const bellyY = ( z ) => BELLY_Y + 0.85 * Math.pow( clamp01( ( - 4.2 - z ) / 4.8 ), 1.4 );

const ZS = ( () => {

	const set = new Set( ZT );
	set.add( NOSE_BAND_Z ); set.add( STERN_DECK_Z ); set.add( NOSE_SLOPE_Z );
	for ( let i = 0; i <= 20; i ++ ) set.add( + ( - 8.1 + i * ( STERN_DECK_Z + 8.1 ) / 20 ).toFixed( 4 ) );
	return [ ...set ].sort( ( a, b ) => a - b );

} )();

// the section ring at z, counter-clockwise from the left deck edge ( 6 corners )
function ring( z ) {

	const s = secAt( z ), yd = deckY( z ), yc = chineY( z ), yb = bellyY( z );
	return {
		s,
		dl: V3( - s.wd, yd, z ), dr: V3( s.wd, yd, z ),
		cl: V3( - s.wc, yc, z ), cr: V3( s.wc, yc, z ),
		bl: V3( - s.wb, yb, z ), br: V3( s.wb, yb, z ),
	};

}

function buildBody() {

	const hull = new Mesher(), tile = new Mesher();
	for ( let i = 0; i < ZS.length - 1; i ++ ) {

		const z0 = ZS[ i ], z1 = ZS[ i + 1 ], A = ring( z0 ), B = ring( z1 ), zm = ( z0 + z1 ) / 2;
		const inside = V3( 0, 0.2, zm );
		const white = zm > NOSE_BAND_Z && zm < STERN_DECK_Z;
		( white ? hull : tile ).quad( A.dl, A.dr, B.dr, B.dl, inside, 3.2 ); // deck
		tile.quad( A.dl, A.cl, B.cl, B.dl, inside ); // skirt, left
		tile.quad( A.dr, A.cr, B.cr, B.dr, inside ); // skirt, right
		tile.quad( A.cl, A.bl, B.bl, B.cl, inside ); // underside slope
		tile.quad( A.cr, A.br, B.br, B.cr, inside );
		tile.quad( A.bl, A.br, B.br, B.bl, inside, 3.2 ); // belly

	}

	// nose and stern faces
	const N = ring( ZS[ 0 ] ), S = ring( STERN_Z );
	tile.poly( [ N.dl, N.dr, N.cr, N.br, N.bl, N.cl ], V3( 0, 0, 0 ) );
	tile.poly( [ S.dl, S.dr, S.cr, S.br, S.bl, S.cl ], V3( 0, 0, 0 ) );

	// aft deck corners: black triangles on the white deck ahead of the engine block
	for ( const sx of [ - 1, 1 ] ) {

		const a = V3( sx * lerpT( STERN_DECK_Z ), DECK_Y + 0.004, STERN_DECK_Z ), b = V3( sx * ( lerpT( STERN_DECK_Z ) - 1.3 ), DECK_Y + 0.004, STERN_DECK_Z );
		const c = V3( sx * lerpT( 5.0 ), DECK_Y + 0.004, 5.0 );
		tile.tess( a, b, c, { n: Y }, 1 );

	}

	return { hull, tile };

}

// ---------------------------------------------------------------------------------------------- canopy hump

export const RING_P = [ [ - 0.9, - 8.2 ], [ 0.9, - 8.2 ], [ 1.9, - 6.6 ], [ 2.35, - 4.6 ], [ 2.45, - 2.6 ], [ 1.7, - 1.0 ], [ - 1.7, - 1.0 ], [ - 2.45, - 2.6 ], [ - 2.35, - 4.6 ], [ - 1.9, - 6.6 ] ];
const scaleRing = ( k, y ) => RING_P.map( ( p ) => V3( HUMP_C.x + ( p[ 0 ] - HUMP_C.x ) * k, y, HUMP_C.z + ( p[ 1 ] - HUMP_C.z ) * k ) );
const OUTER_B = scaleRing( 1, DECK_Y ), OUTER_T = scaleRing( 0.6, HUMP_TOP );
const INNER_B = scaleRing( 0.96, DECK_Y - 0.1 ), INNER_T = scaleRing( 0.6, HUMP_TOP - 0.2 );
const HUMP_IN = V3( 0, 1.4, - 4.6 );

// windows: s, t fractions on a side facet, or ( x, z ) on the cap; a left-hand list is mirrored. Roughly two arcs round a
// centre spine, quads, trapezoids, pentagons and a few tiny ports.
const CAP_WIN = [
	[ [ - 0.12, - 6.55 ], [ - 0.5, - 6.5 ], [ - 0.85, - 5.8 ], [ - 0.12, - 5.3 ] ],
	[ [ - 0.12, - 4.95 ], [ - 0.95, - 5.5 ], [ - 1.3, - 4.7 ], [ - 0.12, - 4.4 ] ],
	[ [ - 0.12, - 4.05 ], [ - 1.3, - 4.35 ], [ - 1.25, - 3.0 ], [ - 0.12, - 2.8 ] ],
];
const CAP_CENTRE = [];
// facets: index into the ring edges ( edge i runs from RING_P[ i ] to RING_P[ i + 1 ] ), windows in ( s, t ) of the facet. The
// front panes the pilot looks through are the big ones on the three forward facets.
const FACET_WIN = {
	0: [ [ [ 0.04, 0.04 ], [ 0.96, 0.04 ], [ 0.9, 0.9 ], [ 0.1, 0.9 ] ] ],
	1: [ [ [ 0.06, 0.04 ], [ 0.94, 0.05 ], [ 0.8, 0.88 ], [ 0.2, 0.92 ] ] ],
	9: [ [ [ 0.94, 0.04 ], [ 0.06, 0.05 ], [ 0.2, 0.88 ], [ 0.8, 0.92 ] ] ],
};

// a planar face ( outer or inner skin ) with its windows cut out: 2D basis, contour and holes
function holedFace( origin, ex, ey, contour, holes, sink, hintNormal ) {

	const m = new Mesher();
	const to3 = ( p ) => origin.clone().addScaledVector( ex, p.x ).addScaledVector( ey, p.y );
	const c = contour.map( ( p ) => p.clone() ), hs = holes.map( ( h ) => h.map( ( p ) => p.clone() ) );
	const all = c.concat( ...hs );
	for ( const t of ShapeUtils.triangulateShape( c, hs ) ) m.tri( to3( all[ t[ 0 ] ] ), to3( all[ t[ 1 ] ] ), to3( all[ t[ 2 ] ] ), { n: hintNormal } );
	void sink;
	return m;

}

// the canopy: outer skin pieces ( white ), inner skin ( cabin ceiling ), the windows ( reveals and glass ), per facet
function buildCanopyData() {

	const outer = new Mesher(), inner = new Mesher(), reveal = new Mesher(), glassO = new Mesher(), revealIn = new Mesher(), glassI = new Mesher();
	const wins = []; // { outer: [ Vector3 ], inner: [ Vector3 ] }

	const addWindow = ( o, i ) => {

		const g = o.map( ( p, k ) => p.clone().lerp( i[ k ], 0.55 ) );
		const cen = new Vector3();
		for ( const p of g ) cen.add( p );
		cen.multiplyScalar( 1 / g.length );
		for ( let k = 0; k < o.length; k ++ ) {

			const j = ( k + 1 ) % o.length;
			const toward = { n: cen.clone().sub( new Vector3().addVectors( o[ k ], o[ j ] ).multiplyScalar( 0.5 ) ) }; // the wall faces the opening
			reveal.quad( o[ k ], o[ j ], g[ j ], g[ k ], toward, 9 );
			revealIn.quad( g[ k ], g[ j ], i[ j ], i[ k ], toward, 9 );

		}

		glassO.poly( g, HUMP_IN );
		glassI.poly( g, V3( 0, 4, - 4.6 ) );
		wins.push( { outer: o, inner: i, glass: g } );

	};

	const mirror = ( poly ) => poly.map( ( p ) => [ - p[ 0 ], p[ 1 ] ] ).reverse();

	// cap
	{

		const ex = V3( 1, 0, 0 ), ey = V3( 0, 0, 1 );
		const list = [ ...CAP_WIN, ...CAP_WIN.map( mirror ), ...CAP_CENTRE ];
		const cont = OUTER_T.map( ( p ) => new Vector2( p.x, p.z ) );
		const holes = list.map( ( w ) => w.map( ( p ) => new Vector2( p[ 0 ], p[ 1 ] ) ) );
		outer.p.push( ...holedFace( V3( 0, HUMP_TOP, 0 ), ex, ey, cont, holes, 0, Y ).p );
		const ip = holedFace( V3( 0, HUMP_TOP - 0.2, 0 ), ex, ey, cont, holes, 0, Y.clone().negate() );
		inner.p.push( ...ip.p );
		for ( const w of list ) addWindow( w.map( ( p ) => V3( p[ 0 ], HUMP_TOP, p[ 1 ] ) ), w.map( ( p ) => V3( p[ 0 ], HUMP_TOP - 0.2, p[ 1 ] ) ) );

	}

	// side facets
	const n = RING_P.length;
	for ( let e = 0; e < n; e ++ ) {

		const f = ( B, T, s, t ) => B[ e ].clone().lerp( B[ ( e + 1 ) % n ], s ).lerp( T[ e ].clone().lerp( T[ ( e + 1 ) % n ], s ), t );
		const face = ( B, T, wl, hintSign ) => {

			const P0 = B[ e ], P1 = B[ ( e + 1 ) % n ], T0 = T[ e ], T1 = T[ ( e + 1 ) % n ];
			const ex = new Vector3().subVectors( P1, P0 ).normalize();
			const up = new Vector3().subVectors( T0, P0 );
			const ey = up.addScaledVector( ex, - up.dot( ex ) ).normalize();
			const pr = ( p ) => new Vector2( p.clone().sub( P0 ).dot( ex ), p.clone().sub( P0 ).dot( ey ) );
			const nrm = new Vector3().crossVectors( ex, ey );
			if ( nrm.dot( new Vector3().subVectors( P0, HUMP_IN ) ) < 0 ) nrm.negate();
			const holes = wl.map( ( w ) => w.map( ( p ) => pr( f( B, T, p[ 0 ], p[ 1 ] ) ) ) );
			return holedFace( P0, ex, ey, [ P0, P1, T1, T0 ].map( pr ), holes, 0, hintSign > 0 ? nrm : nrm.clone().negate() );

		};

		const wl = FACET_WIN[ e ] || [];
		outer.p.push( ...face( OUTER_B, OUTER_T, wl, 1 ).p );
		inner.p.push( ...face( INNER_B, INNER_T, wl, - 1 ).p );
		for ( const w of wl ) addWindow( w.map( ( p ) => f( OUTER_B, OUTER_T, p[ 0 ], p[ 1 ] ) ), w.map( ( p ) => f( INNER_B, INNER_T, p[ 0 ], p[ 1 ] ) ) );

	}

	// recompute the normals of the soups built by pushing raw positions: flat per triangle, oriented by the hump centre
	const CAV = V3( 0, 0.2, - 4.6 );
	const fix = ( m, outward ) => {
		const ref = outward ? HUMP_IN : CAV;

		const p = m.p, nn = [];
		for ( let i = 0; i < p.length; i += 9 ) {

			const a = V3( p[ i ], p[ i + 1 ], p[ i + 2 ] ), b = V3( p[ i + 3 ], p[ i + 4 ], p[ i + 5 ] ), c = V3( p[ i + 6 ], p[ i + 7 ], p[ i + 8 ] );
			const nv = new Vector3().crossVectors( b.clone().sub( a ), c.clone().sub( a ) ).normalize();
			const mid = a.clone().add( b ).add( c ).multiplyScalar( 1 / 3 );
			if ( ( nv.dot( mid.clone().sub( ref ) ) > 0 ) !== outward ) { nv.negate(); for ( const k of [ 3, 4, 5 ] ) { const tmp = p[ i + k ]; p[ i + k ] = p[ i + k + 3 ]; p[ i + k + 3 ] = tmp; } }
			nn.push( nv.x, nv.y, nv.z, nv.x, nv.y, nv.z, nv.x, nv.y, nv.z );

		}

		m.n = nn;

	};

	outer.n = []; inner.n = [];
	fix( outer, true );
	fix( inner, false );
	return { outer, inner, reveal, revealIn, glassO, glassI, wins };

}

let _canopy = null;
const canopy = () => ( _canopy ??= buildCanopyData() );

// the hump's sloped skin where the window cut is not made: outer top of the exterior hull part
function buildHump() {

	return canopy().outer;

}

// ---------------------------------------------------------------------------------------------- wings, nose, stern

// a broad swept blade: root chord along the mid-body chine, tip well past the hull, swept aft, slight anhedral
function wingSide( sx ) {

	const m = new Mesher(), edge = new Mesher();
	const rootY = - 0.3;
	const zA = - 3.0, zC = 4.8;
	const xr = ( z ) => secAt( z ).wb + ( secAt( z ).wc - secAt( z ).wb ) * ( ( rootY - BELLY_Y ) / ( CHINE_Y - BELLY_Y ) ) - 0.05;
	const A = V3( sx * xr( zA ), rootY, zA ), C = V3( sx * xr( zC ), rootY, zC ), B = V3( sx * 8.5, rootY - 0.6, 6.5 );
	const tA = 0.12, tC = 0.12, tB = 0.02;
	const up = ( p, t ) => p.clone().add( V3( 0, t, 0 ) ), dn = ( p, t ) => p.clone().add( V3( 0, - t, 0 ) );
	const ref = V3( ( A.x + B.x + C.x ) / 3, ( A.y + B.y + C.y ) / 3, ( A.z + B.z + C.z ) / 3 );
	m.tess( up( A, tA ), up( B, tB ), up( C, tC ), { n: Y }, 3 );
	m.tess( dn( A, tA ), dn( B, tB ), dn( C, tC ), { n: Y.clone().negate() }, 3 );
	m.quad( up( B, tB ), up( C, tC ), dn( C, tC ), dn( B, tB ), ref, 0.8 ); // trailing edge
	m.quad( up( C, tC ), up( A, tA ), dn( A, tA ), dn( C, tC ), ref, 0.8 ); // root
	// the lit leading edge: the edge face and a strip along the top
	edge.quad( up( A, tA ), up( B, tB ), dn( B, tB ), dn( A, tA ), ref, 0.8 );
	const d = new Vector3().subVectors( B, A ).setY( 0 ).normalize();
	const perp = V3( - d.z, 0, d.x );
	if ( perp.dot( new Vector3().subVectors( C, A ) ) < 0 ) perp.negate();
	const lift = V3( 0, 0.004, 0 );
	const ua = up( A, tA ).add( lift ), ub = up( B, tB ).add( lift );
	edge.quad( ua, ub, ub.clone().addScaledVector( perp, 0.07 ), ua.clone().addScaledVector( perp, 0.2 ), { n: Y }, 0.8 );
	return { m, edge, tip: B };

}

// the windshield pane on the sloped nose
function noseGlass() {

	const m = new Mesher();
	const z0 = - 8.9, z1 = - 8.45, w = ( z ) => lerpT( z ) - 0.32;
	const P = ( x, z ) => V3( x, deckY( z ) + 0.012, z );
	m.quad( P( - w( z0 ), z0 ), P( w( z0 ), z0 ), P( w( z1 ), z1 ), P( - w( z1 ), z1 ), { n: V3( 0, 0.64, - 0.77 ) }, 0.4 );
	return m;

}

function buildNoseRibs() {

	const m = new Mesher();
	for ( let k = 0; k < 5; k ++ ) {

		const z = - 8.92 + k * 0.115, w = lerpT( z ) - 0.22;
		m.box( V3( 0, DECK_Y + 0.03, z ), w, 0.032, 0.036 );

	}

	return m;

}

// stern face: rings round the bells, four small round RCS holes between them
export const STERN_HOLES = [ - 2.05, - 0.68, 0.68, 2.05 ].map( ( x ) => ( { x, y: - 0.07, r: 0.15 } ) );

function buildStern() {

	const metal = [];
	for ( const n of NOZZLES ) metal.push( clean( new TorusGeometry( 0.62 * n.r, 0.035, 5, 28 ).translate( n.x, n.y, STERN_Z + 0.012 ) ) );
	const holes = new Mesher(), discs = [];
	for ( const h of STERN_HOLES ) {

		metal.push( clean( new TorusGeometry( h.r, 0.025, 5, 20 ).translate( h.x, h.y, STERN_Z + 0.01 ) ) );
		const g = new CylinderGeometry( h.r * 0.9, h.r * 0.9, 0.02, 20 ).rotateX( Math.PI / 2 ).translate( h.x, h.y, STERN_Z + 0.006 );
		discs.push( clean( g ) );

	}

	void holes;
	return { metal, discs };

}

// ---------------------------------------------------------------------------------------------- RCS, nozzles, lights

const NOSE_QZ = - 7.3, TAIL_QZ = 6.3;
const skirtX = ( z, y ) => { const s = secAt( z ); return s.wc - ( CHINE_Y - y ) * ( SKIRT / ( DECK_Y - CHINE_Y ) ) + 0.0; };
export const RCS_QUADS = [
	{ name: 'nose port', x: - skirtX( NOSE_QZ, 0.7 ) - 0.04, y: 0.7, z: NOSE_QZ },
	{ name: 'nose starboard', x: skirtX( NOSE_QZ, 0.7 ) + 0.04, y: 0.7, z: NOSE_QZ },
	{ name: 'tail port', x: - skirtX( TAIL_QZ, 0.7 ) - 0.04, y: 0.7, z: TAIL_QZ },
	{ name: 'tail starboard', x: skirtX( TAIL_QZ, 0.7 ) + 0.04, y: 0.7, z: TAIL_QZ },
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

	return merge( parts );

}

function buildCarbon( wings, ribs ) {

	const parts = [ wings[ 0 ].m.geometry(), wings[ 1 ].m.geometry(), ribs.geometry(), canopy().reveal.geometry() ];
	for ( const q of RCS_QUADS ) {

		const b = new Mesher();
		b.box( V3( q.x, q.y, q.z ), 0.17, 0.18, 0.21 );
		parts.push( b.geometry() );

	}

	return merge( parts );

}

function buildMetal() {

	const parts = [ ...buildStern().metal ];
	for ( const t of RCS_THRUSTERS ) {

		const apex = new Vector3( t.pos.x, t.pos.y, t.pos.z ).addScaledVector( t.dir, - 0.18 );
		const g = new ConeGeometry( 0.085, 0.2, 10, 1, true );
		g.applyQuaternion( new Quaternion().setFromUnitVectors( Y, t.dir.clone().negate() ) );
		const mid = new Vector3().addVectors( apex, t.pos ).multiplyScalar( 0.5 );
		parts.push( clean( g.translate( mid.x, mid.y, mid.z ) ) );

	}

	// a docking collar on the aft deck of the hump
	parts.push( clean( new TorusGeometry( 0.34, 0.035, 5, 24 ).rotateX( Math.PI / 2 ).translate( 0, DECK_Y + 0.02, 3.2 ) ) );
	return merge( parts );

}

function buildLights( wings ) {

	const sphere = ( p, r ) => clean( new SphereGeometry( r, 8, 6 ).translate( p.x, p.y, p.z ) );
	return {
		port: sphere( wings[ 0 ].tip.clone().add( V3( 0, 0.05, - 0.2 ) ), 0.05 ),
		starboard: sphere( wings[ 1 ].tip.clone().add( V3( 0, 0.05, - 0.2 ) ), 0.05 ),
		strobe: sphere( V3( 0, HUMP_TOP + 0.04, - 2.95 ), 0.07 ),
	};

}

// ---------------------------------------------------------------------------------------------- the walkable cabin

// Cabin volume in hull coordinates: floor top, the aft ceiling under the deck, the walls
const SILL_Y = - 0.1; // window sill ( hull y ): the console hides everything lower from the seat
const SIDE_WIN_Z = - 4.9; // the glazed side bays run from here to the front
export const CAB = { floor: - 0.95, ceil: 1.0, halfW: 1.95, zFront: - 8.05, zAft: 5.6 };
const toEye = ( g ) => g.translate( - SEAT.x, - SEAT.y, - SEAT.z );

// cabin lamps, hull metres: line or point lights ( a to b ) with a colour and strength. ShipMaterials reads the same list to
// light the cabin, so the glowing strips and the light they cast always match.
const WARM = [ 1.0, 0.76, 0.5 ], COOL = [ 0.45, 0.62, 1.0 ];
export const CABIN_LIGHTS = [
	{ a: [ - 0.9, 0.97, - 0.7 ], b: [ - 0.9, 0.97, 4.7 ], col: WARM, k: 1.5 },
	{ a: [ 0.9, 0.97, - 0.7 ], b: [ 0.9, 0.97, 4.7 ], col: WARM, k: 1.5 },
	{ a: [ - 0.5, 0.97, - 1.0 ], b: [ 0.5, 0.97, - 1.0 ], col: WARM, k: 1.2 },
	{ a: [ - 1.9, 0.9, - 4.4 ], b: [ - 1.9, 0.9, 3.0 ], col: WARM, k: 1.0, wall: true },
	{ a: [ 1.9, 0.9, - 4.4 ], b: [ 1.9, 0.9, 3.0 ], col: WARM, k: 1.0, wall: true },
	{ a: [ 0, 0.2, - 5.0 ], b: [ 0, 0.2, - 5.0 ], col: COOL, k: 1.1, glow: true },
];

// What the walk controller needs, in the ship group's frame ( the pilot's eye at the helm is the origin; +X starboard,
// +Y up, forward -Z, same metres and axes as cockpitEye ): `areas` are boxes of allowed FEET positions ( min.y = the
// floor height, max.y a hair above it ), the eye is feet + eye ( standing eye height ), `seat` is the feet point beside
// the pilot's seat where a person stands up, `ceiling` the head limit.
const hb = ( x0, z0, x1, z1 ) => ( { min: [ x0 - SEAT.x, CAB.floor - SEAT.y, z0 - SEAT.z ], max: [ x1 - SEAT.x, CAB.floor - SEAT.y + 0.02, z1 - SEAT.z ] } );
export const CABIN_WALK = {
	eye: 1.65,
	seat: [ - 1.45 - SEAT.x, CAB.floor - SEAT.y, - 3.4 - SEAT.z ],
	floor: CAB.floor - SEAT.y,
	ceiling: CAB.ceil - SEAT.y,
	areas: [
		hb( - 1.85, - 1.5, 1.85, 5.1 ), // crew cabin
		hb( - 1.85, - 2.7, 1.85, - 1.5 ), // behind the seats
		hb( - 1.85, - 4.3, - 1.2, - 2.7 ), // flight deck, port aisle
		hb( 1.2, - 4.3, 1.85, - 2.7 ), // flight deck, starboard aisle
		hb( - 0.9, 5.1, 0.9, 5.5 ), // in front of the rear hatch
	],
};

// walls, floor, ceiling lights, seats, racks, hatch: three soups by cockpit material ( frame, wall, lamps ) in the eye frame
function buildCabin() {

	const frame = new Mesher(), wall = new Mesher(), lamps = new Mesher(), lights = new Mesher(), glass = new Mesher();
	const { floor, ceil, halfW, zFront, zAft } = CAB;
	const mid = V3( 0, ( floor + ceil ) / 2, ( zFront + zAft ) / 2 );
	const inward = { n: V3( 0, 0, 0 ) };
	const q = ( m, a, b, c, d, n, cell = 0.9 ) => { inward.n = n; m.quad( a, b, c, d, { n }, cell ); };

	// floor deck plate, side walls, rear bulkhead, front bulkhead under the dash line
	q( frame, V3( - halfW, floor, zFront ), V3( halfW, floor, zFront ), V3( halfW, floor, zAft ), V3( - halfW, floor, zAft ), V3( 0, 1, 0 ), 3 );
	// side walls: quilted aft of the flight deck; forward of SIDE_WIN_Z the upper band is glazed so the pilot sees out to the sides
	const sill = SILL_Y, zw = SIDE_WIN_Z;
	for ( const sx of [ - 1, 1 ] ) {

		q( wall, V3( sx * halfW, floor, zw ), V3( sx * halfW, floor, zAft ), V3( sx * halfW, ceil, zAft ), V3( sx * halfW, ceil, zw ), V3( - sx, 0, 0 ), 1.2 );
		q( wall, V3( sx * halfW, floor, zFront ), V3( sx * halfW, floor, zw ), V3( sx * halfW, sill, zw ), V3( sx * halfW, sill, zFront ), V3( - sx, 0, 0 ), 1.2 );
		const xi = sx * ( halfW - 0.02 ), zs = [ [ zFront, zFront ], [ - 7.1, - 6.8 ], [ - 6.1, - 5.8 ], [ - 5.4, - 5.2 ], [ zw, zw ] ];
		for ( const [ zb, zt ] of zs ) frame.quad( V3( xi, sill, zb - 0.02 ), V3( xi, sill, zb + 0.02 ), V3( xi, ceil, zt + 0.02 ), V3( xi, ceil, zt - 0.02 ), { n: V3( - sx, 0, 0 ) }, 1 );
		frame.box( V3( xi, sill + 0.015, ( zFront + zw ) / 2 ), 0.04, 0.015, ( zw - zFront ) / 2 ); // sill
		for ( let i = 0; i < zs.length - 1; i ++ ) glass.quad( V3( xi, sill, zs[ i ][ 0 ] ), V3( xi, sill, zs[ i + 1 ][ 0 ] ), V3( xi, ceil, zs[ i + 1 ][ 1 ] ), V3( xi, ceil, zs[ i ][ 1 ] ), { n: V3( - sx, 0, 0 ) }, 3 );

	}

	q( wall, V3( - halfW, floor, zAft ), V3( halfW, floor, zAft ), V3( halfW, ceil, zAft ), V3( - halfW, ceil, zAft ), V3( 0, 0, - 1 ), 1.2 );
	q( frame, V3( - halfW, floor - 0.05, zFront ), V3( halfW, floor - 0.05, zFront ), V3( halfW, floor - 0.05, zAft ), V3( - halfW, floor - 0.05, zAft ), V3( 0, 1, 0 ), 3 ); // solid sub-floor under the grating
	// front: a panel wall under the sill and a cheek at each side; between them the forward window band ( three panes, slim posts ),
	// open to the sky; no quilting up here
	{

		const wx = 1.8;
		q( frame, V3( - halfW, floor, zFront ), V3( halfW, floor, zFront ), V3( halfW, sill, zFront ), V3( - halfW, sill, zFront ), V3( 0, 0, 1 ), 1.2 );
		for ( const sx of [ - 1, 1 ] ) q( frame, V3( sx * wx, sill, zFront ), V3( sx * halfW, sill, zFront ), V3( sx * halfW, ceil, zFront ), V3( sx * wx, ceil, zFront ), V3( 0, 0, 1 ), 1.2 );
		const zf = zFront + 0.03;
		// a wide windshield, split by a few thin raked mullions ( bottom x, top x )
		const mul = [ [ - wx, - wx ], [ - 0.95, - 0.6 ], [ 0.05, 0.3 ], [ 0.95, 1.2 ], [ wx, wx ] ];
		for ( const [ xb, xt ] of mul ) frame.quad( V3( xb - 0.02, sill, zf ), V3( xb + 0.02, sill, zf ), V3( xt + 0.02, ceil, zf ), V3( xt - 0.02, ceil, zf ), { n: V3( 0, 0, 1 ) }, 1 );
		frame.box( V3( 0, sill + 0.015, zf ), wx, 0.015, 0.04 ); // sill
		for ( let i = 0; i < mul.length - 1; i ++ ) glass.quad( V3( mul[ i ][ 0 ], sill, zf ), V3( mul[ i + 1 ][ 0 ], sill, zf ), V3( mul[ i + 1 ][ 1 ], ceil, zf ), V3( mul[ i ][ 1 ], ceil, zf ), { n: V3( 0, 0, 1 ) }, 3 );

	}

	void mid;

	// ceiling: flat at the deck underside with the canopy footprint cut out ( the inner hump skin closes it )
	{

		const cont = [ new Vector2( - halfW, zFront ), new Vector2( halfW, zFront ), new Vector2( halfW, zAft ), new Vector2( - halfW, zAft ) ];
		const hole = INNER_B.map( ( p ) => new Vector2( Math.max( - halfW + 0.12, Math.min( halfW - 0.12, p.x ) ), Math.max( zFront, p.z ) ) );
		const tris = ShapeUtils.triangulateShape( cont.map( ( p ) => p.clone() ), [ hole.map( ( p ) => p.clone() ) ] );
		const all = cont.concat( hole );
		for ( const t of tris ) frame.tri( ...t.map( ( i ) => V3( all[ i ].x, ceil, all[ i ].y ) ), { n: V3( 0, - 1, 0 ) } );

	}

	// ceiling light strips: two long recessed bars over the crew cabin, one over the flight deck aisle
	for ( const L of CABIN_LIGHTS ) {

		if ( L.glow ) continue;
		const a = V3( ...L.a ), b = V3( ...L.b ), c = a.clone().add( b ).multiplyScalar( 0.5 );
		lights.box( c, Math.abs( a.x - b.x ) / 2 + 0.035, Math.abs( a.y - b.y ) / 2 + ( L.wall ? 0.03 : 0.012 ), Math.abs( a.z - b.z ) / 2 + 0.035 );

	}

	for ( let z = - 0.7; z <= 4.8; z += 1.375 ) frame.box( V3( 0, ceil - 0.035, z ), halfW - 0.02, 0.035, 0.05 ); // ceiling ribs

	// floor grating ribs, kick rails
	for ( let z = zFront + 0.5; z < zAft; z += 0.5 ) frame.box( V3( 0, floor + 0.012, z ), halfW - 0.02, 0.012, 0.028 );
	for ( const sx of [ - 1, 1 ] ) frame.box( V3( sx * ( halfW - 0.06 ), floor + 0.09, ( zFront + zAft ) / 2 ), 0.06, 0.09, ( zAft - zFront ) / 2 - 0.05 );

	// seats: pilot and co-pilot side by side behind the helm, cushion and tall back, a headrest
	for ( const sx of [ SEAT.x, - SEAT.x ] ) {

		frame.box( V3( sx, floor + 0.12, - 2.9 ), 0.07, 0.12, 0.07 ); // pedestal
		wall.box( V3( sx, floor + 0.42, - 2.9 ), 0.27, 0.07, 0.28 ); // cushion
		wall.box( V3( sx, floor + 0.95, - 2.62 ), 0.27, 0.45, 0.06 ); // back
		wall.box( V3( sx, floor + 1.5, - 2.6 ), 0.15, 0.1, 0.05 ); // headrest
		for ( const a of [ - 1, 1 ] ) frame.box( V3( sx + a * 0.3, floor + 0.6, - 2.95 ), 0.03, 0.025, 0.24 ); // armrests

	}

	// side racks and fold-down seats in the crew cabin
	for ( const sx of [ - 1, 1 ] ) {

		for ( let k = 0; k < 4; k ++ ) {

			const z = - 0.4 + k * 1.3;
			frame.box( V3( sx * ( halfW - 0.12 ), floor + 1.45, z ), 0.1, 0.32, 0.58 ); // overhead locker
			frame.box( V3( sx * ( halfW - 0.1 ), floor + 0.62, z ), 0.08, 0.28, 0.5 ); // rack
			wall.box( V3( sx * ( halfW - 0.2 ), floor + 0.5, z + 0.1 ), 0.09, 0.2, 0.34 ); // folded seat
			lamps.box( V3( sx * ( halfW - 0.015 ), floor + 1.1, z ), 0.006, 0.012, 0.18 ); // rack status strip

		}

	}

	// rear hatch to the docking collar: a ring frame, a round door with a handwheel
	{

		const r = 0.62, hy = floor + 1.0;
		frame.box( V3( 0, hy + r + 0.08, zAft - 0.06 ), r + 0.2, 0.08, 0.06 );
		frame.box( V3( 0, hy - r - 0.08, zAft - 0.06 ), r + 0.2, 0.08, 0.06 );
		frame.box( V3( - r - 0.12, hy, zAft - 0.06 ), 0.08, r + 0.08, 0.06 );
		frame.box( V3( r + 0.12, hy, zAft - 0.06 ), 0.08, r + 0.08, 0.06 );
		const door = clean( new CylinderGeometry( r, r, 0.07, 28 ).rotateX( Math.PI / 2 ).translate( 0, hy, zAft - 0.1 ) );
		lamps.box( V3( 0, hy + r + 0.22, zAft - 0.05 ), 0.2, 0.014, 0.012 );
		frame.box( V3( 0, hy, zAft - 0.17 ), 0.22, 0.03, 0.03 );
		frame.box( V3( 0, hy, zAft - 0.17 ), 0.03, 0.22, 0.03 );
		return { frame: merge( [ frame.geometry( { color: [ 0, 0, 0 ] } ), toEyeless( door, [ 0, 0, 0 ] ) ] ), wall: wall.geometry( { color: [ 0, 0, 0 ] } ), lamps: lamps.geometry( { color: [ 1, 0, 0 ] } ), lights: lights.geometry( { color: [ 1, 0, 0 ] } ), glass: glass.geometry( { color: [ 0, 0, 0 ] } ) };

	}

}

// give a plain geometry a constant colour attribute
function toEyeless( g, color ) {

	const c = new Float32Array( g.attributes.position.count * 3 );
	for ( let i = 0; i < g.attributes.position.count; i ++ ) c.set( color, i * 3 );
	g.setAttribute( 'color', new Float32BufferAttribute( c, 3 ) );
	g.userData.keepUV = true;
	return g;

}

// the canopy parts of the interior: the inner skin as the cabin ceiling ( wall ), the window reveals ( frame ), the panes
function buildInteriorCanopy() {

	const c = canopy();
	const dead = new Mesher(); // a stand-in triangle for the empty quilt slot of the cockpit build
	dead.p.push( 0, - 6, 0, 0.001, - 6, 0, 0, - 6, 0.001 ); dead.n.push( 0, 1, 0, 0, 1, 0, 0, 1, 0 );
	return {
		wall: dead.geometry( { color: [ 0, 0, 0 ] } ),
		frame: merge( [ c.revealIn.geometry( { color: [ 0, 0, 0 ] } ), c.inner.geometry( { color: [ 0, 0, 0 ] } ) ] ),
		glass: c.glassI.geometry( { color: [ 0, 0, 0 ] } ),
	};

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

// ---------------------------------------------------------------------------------------------- entry points

// the exterior: everything drawn from outside ( built on the first frame the ship is drawn )
export function buildExteriorGeometry() {

	const body = buildBody();
	const wings = [ wingSide( - 1 ), wingSide( 1 ) ];
	const ribs = buildNoseRibs();
	const stern = buildStern();
	const c = canopy();
	const hull = merge( [ body.hull.geometry(), buildHump().geometry() ] );
	const tiles = merge( [ body.tile.geometry(), ...stern.discs ] );
	return {
		hull,
		tiles,
		carbon: buildCarbon( wings, ribs ),
		glass: merge( [ c.glassO.geometry(), noseGlass().geometry() ] ),
		edge: merge( [ wings[ 0 ].edge.geometry(), wings[ 1 ].edge.geometry() ] ),
		metal: buildMetal(),
		nozzle: buildNozzle(),
		lights: buildLights( wings ),
		plume: plumeGeometry(),
		exhaust: exhaustGeometry(),
		throat: throatGeometry(),
		cockpitEye: COCKPIT_EYE.clone(),
	};

}

// the interior: the cockpit shell with the canopy windows, the dash and Mars ( src/cockpit ), and the walkable cabin, all
// in the ship group's frame ( eye = origin ). Built on the first cockpit entry.
export function buildInteriorGeometry() {

	const ic = buildInteriorCanopy();
	const cab = buildCabin();
	const shift = ( g ) => toEye( g );
	const geo = buildCockpitGeometry( { frame: shift( ic.frame ), wall: shift( ic.wall ), glass: shift( ic.glass ) } );
	geo.cabin = { frame: shift( cab.frame ), wall: shift( cab.wall ), lamps: shift( cab.lamps ), lights: shift( cab.lights ), glass: shift( cab.glass ) };
	return geo;

}

// everything at once ( tests, tools )
export function buildShipGeometry() {

	return { ...buildExteriorGeometry(), cockpit: buildInteriorGeometry() };

}
