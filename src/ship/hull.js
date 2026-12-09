import { Vector3, CylinderGeometry, SphereGeometry, TorusGeometry } from '../engine/index.js';
import {
	Mesher, V3, clean, merge, colored, faceWithHoles, clip2, diff2, diff3, layPlan, clip3, area2, insetConvex,
} from './mesher.js';
import { FOOT, FACETS, CROWNS, DECK_Y, WALL, PEAK, rimHalf } from './shell.js';
import { PANES, pane, MID_PLANE } from './windows.js';

// The outer skin of the hull, built from a planform loop swept with a cross-section, plus the dome and everything on it.
// Frame: metres, +x starboard, +y up, forward = -z.
//
// Planform ( at the rim mid-line ): nose edge z -9, half width 3.1 narrowing linearly to 1.9 at the flat stern z 7.4; the
// front corners are arcs of 0.7 m. The cross-section, from the deck edge outward: a top chamfer 0.55 m wide up to the
// deck, a round rim 0.36 m thick, a bottom chamfer 0.7 m wide down to the belly.

export const NOSE_Z = - 9, STERN_Z = 7.4, R_FRONT = 0.7;
const RIM_R = 0.18, RIM_MID = - 0.2;
const CH_TOP = 0.55, CH_BOT = 0.7;
export const deckYAt = ( z ) => z >= - 6.5 ? DECK_Y : z <= - 8.4 ? 0.05 : 0.05 + 0.3 * ( z + 8.4 ) / 1.9;
export const bellyYAt = ( z ) => z >= - 7 ? - 0.95 : z <= - 8.6 ? - 0.55 : - 0.55 - 0.4 * ( z + 8.6 ) / 1.6;
const INSIDE = ( z ) => V3( 0, - 0.3, Math.max( - 6, Math.min( 5, z ) ) );

// ---------------------------------------------------------------------------------------------- the loop

function planLoop() {

	const loop = [], sl = ( 1.9 - 3.1 ) / 16.4;
	const nSide = { x: 1, z: - sl };
	const nl = Math.hypot( nSide.x, nSide.z );
	nSide.x /= nl; nSide.z /= nl;
	const zc = NOSE_Z + R_FRONT, cx = rimHalf( zc ) - R_FRONT;
	const zs = [];
	for ( let z = STERN_Z; z > zc + 0.01; z -= 1 ) zs.push( z );
	for ( const k of [ - 7, - 6.5, 5.8, 4.6, 0.5, - 3.2, - 4.6 ] ) zs.push( k );
	const zl = [ ...new Set( zs.map( ( z ) => + z.toFixed( 4 ) ) ) ].sort( ( a, b ) => b - a );
	const star = [];
	for ( const z of zl ) star.push( { x: rimHalf( z ), z, nx: nSide.x, nz: nSide.z, arc: null } );
	const SEG = 6;
	for ( let i = 0; i <= SEG; i ++ ) {

		const t = Math.PI / 2 * i / SEG, c = Math.cos( t ), s = Math.sin( t );
		star.push( { x: cx + R_FRONT * c, z: zc - R_FRONT * s, nx: c, nz: - s, arc: { cx, cz: zc, r: R_FRONT } } );

	}

	const mir = ( v ) => ( { x: - v.x, z: v.z, nx: - v.nx, nz: v.nz, arc: v.arc ? { ...v.arc, cx: - v.arc.cx } : null } );
	loop.push( ...star );
	for ( let i = star.length - 1; i >= 0; i -- ) loop.push( mir( star[ i ] ) );
	return loop;

}

const LOOP = planLoop();

// profile entries: inward offset d and a height ( a number or a function of z ), top chamfer edge first
const ARC = [ 0, 1, 2, 3, 4 ].map( ( k ) => Math.PI * k / 4 );
const PROFILE = [
	{ d: RIM_R + CH_TOP, y: deckYAt, name: 'A' },
	...ARC.map( ( a ) => ( { d: RIM_R * ( 1 - Math.sin( a ) ), y: RIM_MID + RIM_R * Math.cos( a ), name: 'rim' } ) ),
	{ d: RIM_R + CH_BOT, y: bellyYAt, name: 'D' },
];

function ringOf( v, end ) {

	return PROFILE.map( ( pf ) => {

		let x, z;
		if ( v.arc ) {

			const r = Math.max( v.arc.r - pf.d, 0 );
			x = v.arc.cx + v.nx * r; z = v.arc.cz + v.nz * r;

		} else { x = v.x - v.nx * pf.d; z = v.z - v.nz * pf.d; }

		if ( end ) z = STERN_Z;
		return V3( x, typeof pf.y === 'function' ? pf.y( z ) : pf.y, z );

	} );

}

export const RINGS = LOOP.map( ( v, i ) => ringOf( v, i === 0 || i === LOOP.length - 1 ) );

// the half width table the flight code reads ( rim mid-line ), nose first
export const HULL = [ - 9, - 8.3, - 7, - 5, - 3, 0, 3, 5, 7.4 ].map( ( z ) => ( { z, w: z <= - 8.3 ? Math.sqrt( Math.max( 0, 0.49 - ( z + 8.3 ) * ( z + 8.3 ) ) ) + rimHalf( - 8.3 ) - R_FRONT : rimHalf( z ) } ) );

// ---------------------------------------------------------------------------------------------- planes of the lower hull near the dome

const sideRing = ( z ) => ringOf( { x: rimHalf( z ), z, nx: LOOP[ 0 ].nx, nz: LOOP[ 0 ].nz, arc: null } );
function chamferPlane( sx ) {

	const a0 = sideRing( 0 ), a5 = sideRing( 5 );
	const A0 = a0[ 0 ].clone(), A5 = a5[ 0 ].clone(), B0 = a0[ 1 ].clone();
	if ( sx < 0 ) for ( const p of [ A0, A5, B0 ] ) p.x = - p.x;
	const n = new Vector3().crossVectors( A5.clone().sub( A0 ), B0.clone().sub( A0 ) ).normalize();
	if ( n.y < 0 ) n.negate();
	return { n, d: n.dot( A0 ) };

}

const H_PLANES = [ { n: V3( 0, 1, 0 ), d: DECK_Y }, chamferPlane( 1 ), chamferPlane( - 1 ) ];
const PRISM = FOOT.map( ( p, i ) => {

	const q = FOOT[ ( i + 1 ) % FOOT.length ];
	const n = V3( q[ 1 ] - p[ 1 ], 0, - ( q[ 0 ] - p[ 0 ] ) ).normalize();
	if ( n.x * p[ 0 ] + n.z * ( p[ 1 ] - 0.6 ) < 0 ) n.negate();
	return { n, d: n.x * p[ 0 ] + n.z * p[ 1 ] };

} );

// ---------------------------------------------------------------------------------------------- stern details

export const NOZZLES = [ - 1, 1 ].map( ( s ) => ( { name: s < 0 ? 'port' : 'starboard', x: s * 1.1, y: - 0.25, w: 0.8, h: 0.55 } ) );
export const DUCT_DEPTH = 0.6, LIP = 0.15;
export const EXIT_Z = 7.55; // STERN_Z + LIP
export const THROAT_Z = STERN_Z - DUCT_DEPTH + 0.03;
export const STERN_HOLES = [ { x: - 1.65, y: 0 }, { x: 1.65, y: 0 }, { x: - 1.65, y: - 0.6 }, { x: 1.65, y: - 0.6 } ].map( ( h ) => ( { ...h, r: 0.09 } ) );
export const HATCH = { x: 0, y: - 0.3, r: 0.55 };

const circle = ( cx, cy, r, z, n = 28, rev = false ) => {

	const pts = [];
	for ( let i = 0; i < n; i ++ ) { const a = ( rev ? - 1 : 1 ) * i / n * Math.PI * 2; pts.push( V3( cx + r * Math.cos( a ), cy + r * Math.sin( a ), z ) ); }
	return pts;

};
const rect = ( cx, cy, w, h, z ) => [ V3( cx - w / 2, cy - h / 2, z ), V3( cx + w / 2, cy - h / 2, z ), V3( cx + w / 2, cy + h / 2, z ), V3( cx - w / 2, cy + h / 2, z ) ];

// ---------------------------------------------------------------------------------------------- the build

const dedupe = ( poly ) => poly.filter( ( p, i ) => { const q = poly[ ( i + poly.length - 1 ) % poly.length ]; return Math.hypot( p[ 0 ] - q[ 0 ], p[ 1 ] - q[ 1 ] ) > 1e-6; } );

export function buildOuter() {

	const white = new Mesher(), tile = new Mesher(), carbon = new Mesher(), metal = new Mesher(), duct = new Mesher(), throat = new Mesher();
	const glass = new Mesher(), revealOut = new Mesher(), revealIn = new Mesher(), strip = new Mesher();
	const inner = new Mesher(); // the inside of the hatch door, drawn with the cabin

	// ---- the swept rim and chamfers
	for ( let i = 0; i < LOOP.length - 1; i ++ ) {

		const R0 = RINGS[ i ], R1 = RINGS[ i + 1 ], zm = ( R0[ 0 ].z + R1[ 0 ].z ) / 2;
		for ( let k = 0; k < PROFILE.length - 1; k ++ ) {

			const quad = [ R0[ k ], R0[ k + 1 ], R1[ k + 1 ], R1[ k ] ];
			if ( k === 0 && Math.max( quad[ 0 ].z, quad[ 2 ].z ) > - 4.7 && Math.min( quad[ 0 ].z, quad[ 2 ].z ) < 5.9 ) {

				for ( const piece of diff3( quad, PRISM ) ) tile.poly( piece, INSIDE( zm ) );
				continue;

			}

			tile.quad( quad[ 0 ], quad[ 1 ], quad[ 2 ], quad[ 3 ], INSIDE( zm ), 0.8 );

		}

	}

	// ---- the deck, in three pieces ( flat, ramp, nose ), the dome footprint cut out of the flat one
	const aRing = dedupe( RINGS.map( ( r ) => [ r[ 0 ].x, r[ 0 ].z ] ) );
	const dRing = dedupe( RINGS.map( ( r ) => [ r[ r.length - 1 ].x, r[ r.length - 1 ].z ] ) );
	const upHint = { n: V3( 0, 1, 0 ) }, downHint = { n: V3( 0, - 1, 0 ) };
	const flat = clip2( aRing, 0, 1, - 6.5 ), ramp = clip2( clip2( aRing, 0, 1, - 8.4 ), 0, - 1, 6.5 ), nose = clip2( aRing, 0, - 1, 8.4 );
	for ( const piece of diff2( flat, FOOT ) ) layPlan( white, piece, () => DECK_Y, upHint, 0.8 );
	layPlan( white, ramp, ( x, z ) => deckYAt( z ), upHint, 0.8 );
	layPlan( white, nose, () => 0.05, upHint, 1.5 );

	// ---- the belly
	const bFlat = clip2( dRing, 0, 1, - 7 ), bRamp = clip2( clip2( dRing, 0, 1, - 8.6 ), 0, - 1, 7 ), bNose = clip2( dRing, 0, - 1, 8.6 );
	layPlan( tile, bFlat, () => - 0.95, downHint, 0.8 );
	layPlan( tile, bRamp, ( x, z ) => bellyYAt( z ), downHint, 0.8 );
	layPlan( tile, bNose, () => - 0.55, downHint, 1.5 );

	// ---- the stern face: the cross-section outline with the hatch, two engine ducts and four RCS holes
	{

		const s0 = RINGS[ 0 ], s1 = RINGS[ RINGS.length - 1 ];
		const contour = [ ...s0, ...s1.slice().reverse() ].map( ( p ) => V3( p.x, p.y, STERN_Z ) );
		const holes = [ circle( HATCH.x, HATCH.y, HATCH.r, STERN_Z, 28, true ) ];
		for ( const n of NOZZLES ) holes.push( rect( n.x, n.y, n.w, n.h, STERN_Z ).reverse() );
		for ( const h of STERN_HOLES ) holes.push( circle( h.x, h.y, h.r, STERN_Z, 14, true ) );
		faceWithHoles( white, contour, holes, V3( 0, 0, 1 ) );

		// the docking hatch: a raised ring, the door with its 8 radial seams, the same door seen from the tunnel
		const door = [];
		const ringO = HATCH.r + 0.1, depth = 0.08;
		const cyl = ( r, z0, z1, outward ) => {

			const n = 28;
			for ( let i = 0; i < n; i ++ ) {

				const a0 = i / n * Math.PI * 2, a1 = ( i + 1 ) / n * Math.PI * 2;
				const p = ( a, z ) => V3( HATCH.x + r * Math.cos( a ), HATCH.y + r * Math.sin( a ), z );
				const mid = V3( HATCH.x + r * Math.cos( ( a0 + a1 ) / 2 ), HATCH.y + r * Math.sin( ( a0 + a1 ) / 2 ), ( z0 + z1 ) / 2 );
				const axis = V3( HATCH.x, HATCH.y, ( z0 + z1 ) / 2 );
				metal.quad( p( a0, z0 ), p( a1, z0 ), p( a1, z1 ), p( a0, z1 ), outward ? { toward: mid.clone().add( mid.clone().sub( axis ) ) } : { toward: axis }, 9 );

			}

		};

		cyl( ringO, STERN_Z, STERN_Z + depth, true );
		cyl( HATCH.r, STERN_Z, STERN_Z + depth, false );
		for ( let i = 0; i < 28; i ++ ) {

			const a0 = i / 28 * Math.PI * 2, a1 = ( i + 1 ) / 28 * Math.PI * 2, p = ( r, a ) => V3( HATCH.x + r * Math.cos( a ), HATCH.y + r * Math.sin( a ), STERN_Z + depth );
			metal.quad( p( HATCH.r, a0 ), p( ringO, a0 ), p( ringO, a1 ), p( HATCH.r, a1 ), { n: V3( 0, 0, 1 ) }, 9 );
			door.push( [ p( 0, 0 ).setZ( STERN_Z + 0.004 ), p( HATCH.r, a0 ).setZ( STERN_Z + 0.004 ), p( HATCH.r, a1 ).setZ( STERN_Z + 0.004 ) ] );

		}

		for ( const t of door ) metal.tri( t[ 0 ], t[ 1 ], t[ 2 ], { n: V3( 0, 0, 1 ) } );
		for ( let k = 0; k < 8; k ++ ) {

			const a = ( k + 0.5 ) / 8 * Math.PI * 2, c = Math.cos( a ), s = Math.sin( a ), z = STERN_Z + 0.007, w = 0.006;
			const o = ( r, side ) => V3( HATCH.x + r * c - side * w * s, HATCH.y + r * s + side * w * c, z );
			tile.quad( o( 0.05, - 1 ), o( 0.05, 1 ), o( HATCH.r - 0.02, 1 ), o( HATCH.r - 0.02, - 1 ), { n: V3( 0, 0, 1 ) }, 9 );

		}

		for ( const t of door ) inner.tri( t[ 0 ].clone().setZ( STERN_Z - 0.004 ), t[ 1 ].clone().setZ( STERN_Z - 0.004 ), t[ 2 ].clone().setZ( STERN_Z - 0.004 ), { n: V3( 0, 0, - 1 ) } );

		// the engine ducts: dark walls, a lip frame proud of the face, a glowing plane at the back
		for ( const n of NOZZLES ) {

			const zb = STERN_Z - DUCT_DEPTH, c = V3( n.x, n.y, ( STERN_Z + zb ) / 2 );
			const x0 = n.x - n.w / 2, x1 = n.x + n.w / 2, y0 = n.y - n.h / 2, y1 = n.y + n.h / 2;
			const P = ( x, y, z ) => V3( x, y, z );
			duct.quad( P( x0, y0, STERN_Z ), P( x1, y0, STERN_Z ), P( x1, y0, zb ), P( x0, y0, zb ), { toward: c }, 0.3 ); // floor
			duct.quad( P( x0, y1, STERN_Z ), P( x1, y1, STERN_Z ), P( x1, y1, zb ), P( x0, y1, zb ), { toward: c }, 0.3 );
			duct.quad( P( x0, y0, STERN_Z ), P( x0, y1, STERN_Z ), P( x0, y1, zb ), P( x0, y0, zb ), { toward: c }, 0.3 );
			duct.quad( P( x1, y0, STERN_Z ), P( x1, y1, STERN_Z ), P( x1, y1, zb ), P( x1, y0, zb ), { toward: c }, 0.3 );
			throat.quad( P( x0, y0, zb + 0.03 ), P( x1, y0, zb + 0.03 ), P( x1, y1, zb + 0.03 ), P( x0, y1, zb + 0.03 ), { n: V3( 0, 0, 1 ) }, 9 );
			duct.quad( P( x0, y0, zb ), P( x1, y0, zb ), P( x1, y1, zb ), P( x0, y1, zb ), { n: V3( 0, 0, 1 ) }, 9 ); // the back wall
			const t = 0.06, L = STERN_Z + LIP;
			carbon.box( V3( n.x, y1 + t / 2, ( STERN_Z + L ) / 2 ), n.w / 2 + t, t / 2, LIP / 2 );
			carbon.box( V3( n.x, y0 - t / 2, ( STERN_Z + L ) / 2 ), n.w / 2 + t, t / 2, LIP / 2 );
			carbon.box( V3( x0 - t / 2, n.y, ( STERN_Z + L ) / 2 ), t / 2, n.h / 2, LIP / 2 );
			carbon.box( V3( x1 + t / 2, n.y, ( STERN_Z + L ) / 2 ), t / 2, n.h / 2, LIP / 2 );

		}

		// the RCS holes: a dark disc a hair proud of the face
		for ( const h of STERN_HOLES ) {

			const pts = circle( h.x, h.y, h.r * 0.9, STERN_Z + 0.002, 14 );
			tile.poly( pts, { n: V3( 0, 0, 1 ) } );
			metal.addGeometry( clean( new TorusGeometry( h.r + 0.012, 0.014, 5, 20 ).translate( h.x, h.y, STERN_Z + 0.006 ) ), { toward: V3( h.x, h.y, STERN_Z + 0.3 ) } );

		}

	}

	// ---- the dome: facets, crown, skirts
	const mid = V3( 0, 0.7, 0.6 );
	const paneSet = ( f ) => PANES.filter( ( p ) => p.kind === 'facet' && p.idx === f.i );
	for ( const f of FACETS ) {

		const ps = paneSet( f );
		if ( ps.length ) faceWithHoles( white, f.quad, ps.map( ( p ) => p.poly.slice().reverse() ), f.n );
		else white.poly( f.quad, { n: f.n } );

	}

	for ( const c of CROWNS ) {

		const ps = c.i === 0 ? PANES.filter( ( p ) => p.kind === 'crown' ) : [];
		if ( ps.length ) faceWithHoles( white, c.tri, ps.map( ( p ) => p.poly.slice().reverse() ), c.n );
		else white.tri( c.tri[ 0 ], c.tri[ 1 ], c.tri[ 2 ], { n: c.n } );

	}

	for ( let i = 0; i < FOOT.length; i ++ ) {

		const a = FOOT[ i ], b = FOOT[ ( i + 1 ) % FOOT.length ];
		const q = [ V3( a[ 0 ], 0.05, a[ 1 ] ), V3( b[ 0 ], 0.05, b[ 1 ] ), V3( b[ 0 ], DECK_Y, b[ 1 ] ), V3( a[ 0 ], DECK_Y, a[ 1 ] ) ];
		for ( const piece of diff3( q, H_PLANES ) ) white.poly( piece, mid );

	}

	// ---- windows: dark surround, reveals, glass at mid thickness
	for ( const p of PANES ) {

		const lift = ( poly, t ) => poly.map( ( q ) => q.clone().addScaledVector( p.n, t ) );
		const top = lift( p.poly, 0.004 );
		const cen = new Vector3();
		for ( const q of p.poly ) cen.add( q );
		cen.multiplyScalar( 1 / p.poly.length );
		// the surround: the pane grown by 0.08 in its plane
		const grown = p.poly.map( ( q ) => q.clone().add( q.clone().sub( cen ).normalize().multiplyScalar( 0 ) ) );
		void grown;
		const frame = growPoly( p.poly, p.n, 0.08 );
		faceWithHoles( carbon, lift( frame, 0.004 ), [ top.slice().reverse() ], p.n );

		const mp = MID_PLANE( p ), i7 = pane( p, WALL * 0.7 ), ig = innerHole( p );
		for ( let k = 0; k < p.poly.length; k ++ ) {

			const j = ( k + 1 ) % p.poly.length;
			revealOut.quad( p.poly[ k ], p.poly[ j ], mp[ j ], mp[ k ], { toward: cen.clone().addScaledVector( p.n, - 0.02 ) }, 9 );
			revealIn.quad( mp[ k ], mp[ j ], i7[ j ], i7[ k ], { toward: cen.clone().addScaledVector( p.n, - 0.07 ) }, 9 );
			revealIn.quad( i7[ k ], i7[ j ], ig[ j ], ig[ k ], { toward: cen.clone().addScaledVector( p.n, - 0.25 ) }, 9 ); // the 45 degree bevel

		}

		glass.poly( mp, { n: p.n } );

	}

	// ---- radiator: a dark tray on the aft deck with 14 transverse fins
	{

		const hw = ( z ) => rimHalf( z ) - ( RIM_R + CH_TOP ) - 0.1, z0 = 5.95, z1 = 7.3, y = DECK_Y + 0.006;
		carbon.quad( V3( - hw( z0 ), y, z0 ), V3( hw( z0 ), y, z0 ), V3( hw( z1 ), y, z1 ), V3( - hw( z1 ), y, z1 ), { n: V3( 0, 1, 0 ) }, 0.6 );
		for ( let k = 0; k < 14; k ++ ) {

			const z = z0 + 0.1 + k * ( z1 - z0 - 0.2 ) / 13;
			metal.box( V3( 0, y + 0.06, z ), hw( z ) - 0.04, 0.06, 0.02 );

		}

	}

	// ---- front RCS blocks, wings, lights
	const blocks = [];
	for ( const sx of [ - 1, 1 ] ) {

		const zc = - 7.95, xo = rimHalf( zc ) * sx, xi = xo - sx * 0.6;
		const cx = ( xo + xi ) / 2;
		carbon.box( V3( cx, 0.035, zc ), 0.3, 0.135, 0.45 );
		const y = 0.09;
		for ( const dx of [ - 0.18, 0, 0.18 ] ) tile.poly( circle( cx + dx, y, 0.062, zc - 0.45 - 0.002, 14, true ).map( ( p ) => p ), { n: V3( 0, 0, - 1 ) } );
		for ( const dz of [ - 0.14, 0.14 ] ) {

			const pts = [];
			for ( let k = 0; k < 14; k ++ ) { const a = k / 14 * Math.PI * 2; pts.push( V3( xo + sx * 0.002, y + 0.062 * Math.sin( a ), zc + dz + 0.062 * Math.cos( a ) ) ); }
			tile.poly( pts, { n: V3( sx, 0, 0 ) } );

		}

		blocks.push( { x: cx, y, z: zc } );

	}

	const wings = [ wing( - 1, carbon ), wing( 1, carbon ) ];

	const sphere = ( p, r ) => clean( new SphereGeometry( r, 8, 6 ).translate( p.x, p.y, p.z ) );
	const lights = {
		port: sphere( wings[ 0 ].tip.clone().add( V3( 0, 0.05, - 0.1 ) ), 0.05 ),
		starboard: sphere( wings[ 1 ].tip.clone().add( V3( 0, 0.05, - 0.1 ) ), 0.05 ),
		strobe: sphere( V3( 0, PEAK.y + 0.04, 0.6 ), 0.07 ),
	};

	return { white, tile, carbon, metal, duct, throat, glass, revealOut, revealIn, inner, strip, lights, blocks };

}

// the opening of a window on the inner skin: the pane grown 0.03 m, so the mullion shows 0.06 m wide from inside
export const innerHole = ( p ) => growPoly( pane( p, WALL ), p.n, 0.03 );

// a convex polygon on a plane grown by t in the plane
function growPoly( poly, n, t ) {

	const c = new Vector3();
	for ( const p of poly ) c.add( p );
	c.multiplyScalar( 1 / poly.length );
	const out = [];
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ ( i + poly.length - 1 ) % poly.length ], b = poly[ i ], d = poly[ ( i + 1 ) % poly.length ];
		const nrm = ( p, q ) => { const e = q.clone().sub( p ).normalize(); const o = new Vector3().crossVectors( n, e ).normalize(); if ( o.dot( p.clone().sub( c ) ) < 0 ) o.negate(); return o; };
		const n1 = nrm( a, b ), n2 = nrm( b, d );
		const m = n1.clone().add( n2 );
		const k = t / Math.max( 0.3, m.dot( n1 ) / 2 * 1.0 ) / 2;
		out.push( b.clone().addScaledVector( m, k ) );

	}

	return out;

}

// a thin carbon blade: root on the side rim at y -0.3 ( chord z 1 .. 5.2 ), tip 2.6 m beyond the hull ( chord z 0.6 .. 1.5 ),
// 0.06 thick with bevelled edges
function wing( sx, mesh ) {

	const Y = - 0.3, th = 0.03, bev = 0.05;
	const rx = ( z ) => sx * ( rimHalf( z ) - 0.12 ), tx = ( z ) => sx * ( rimHalf( z ) + 2.6 );
	const R0 = V3( rx( 1 ), Y, 1 ), R1 = V3( rx( 5.2 ), Y, 5.2 ), T1 = V3( tx( 1.5 ), Y, 1.5 ), T0 = V3( tx( 0.6 ), Y, 0.6 );
	const outline = [ R0, T0, T1, R1 ];
	const c = outline.reduce( ( s, p ) => s.add( p ), new Vector3() ).multiplyScalar( 0.25 );
	const poly2 = outline.map( ( p ) => [ p.x, p.z ] );
	void area2;
	// bevel inset on the three outer edges ( not the root )
	const ins = insetConvex( poly2, [ bev, bev, bev, 0 ] );
	const top = ins.map( ( p ) => V3( p[ 0 ], Y + th, p[ 1 ] ) ), bot = ins.map( ( p ) => V3( p[ 0 ], Y - th, p[ 1 ] ) );
	mesh.poly( top, { n: V3( 0, 1, 0 ) } );
	mesh.poly( bot, { n: V3( 0, - 1, 0 ) } );
	for ( let k = 0; k < 4; k ++ ) {

		const j = ( k + 1 ) % 4;
		mesh.quad( top[ k ], top[ j ], outline[ j ], outline[ k ], { n: V3( 0, 1, 0 ).addScaledVector( outline[ k ].clone().sub( c ).setY( 0 ).normalize(), 1 ) }, 0.8 );
		mesh.quad( bot[ k ], bot[ j ], outline[ j ], outline[ k ], { n: V3( 0, - 1, 0 ).addScaledVector( outline[ k ].clone().sub( c ).setY( 0 ).normalize(), 1 ) }, 0.8 );

	}

	return { tip: V3( sx * ( rimHalf( 1 ) + 2.6 ), Y, 1.0 ) };

}

void clip3; void colored; void merge; void CylinderGeometry; void WALL;
