import {
	BufferGeometry, Float32BufferAttribute, BoxGeometry, RoundedBoxGeometry, CylinderGeometry, ConeGeometry,
	LatheGeometry, SphereGeometry, TorusGeometry, TubeGeometry, mergeGeometries,
	Vector2, Vector3, Quaternion, CatmullRomCurve3,
} from '../engine/index.js';
import { buildCockpitGeometry } from '../cockpit/CockpitBuild.js';

// Procedural geometry of the survey craft, in metres, in the ship's own space: +X starboard, +Y up,
// forward = -Z (the camera convention), nose at z = -9, engine nozzles ending at z = +9.4.
// Everything is baked into this one space, so a surface snippet reading the local position sees the same
// coordinates on every part (panel lines, tiles and foil are all laid out in ship metres). Parts are
// merged per material: the whole ship is about ten draw calls.
//
// Every geometry leaves here with position, normal and uv, non-indexed. For the hull `uv` carries the
// distance to the nearest facet edge (x from the left edge, y the facet width), see loft().

const DEG = Math.PI / 180;
const Y = new Vector3( 0, 1, 0 );

// hull stations: z, half width, height above the axis, depth below it, chamfer
export const HULL = [
	{ z: - 9.0, w: 0.16, hT: 0.14, hB: 0.12, c: 0.05 },
	{ z: - 7.6, w: 0.75, hT: 0.55, hB: 0.45, c: 0.22 },
	{ z: - 5.4, w: 1.40, hT: 1.05, hB: 0.80, c: 0.40 }, // crew module
	{ z: - 3.4, w: 1.38, hT: 0.95, hB: 0.75, c: 0.38 },
	{ z: - 2.4, w: 1.20, hT: 0.70, hB: 0.65, c: 0.30 }, // neck
	{ z: - 1.4, w: 1.40, hT: 0.80, hB: 0.75, c: 0.35 },
	{ z: 4.0, w: 1.55, hT: 0.85, hB: 0.85, c: 0.40 },
	{ z: 7.5, w: 1.35, hT: 0.65, hB: 0.70, c: 0.33 },
];

// dorsal spine: height above the hull top, half width
const SPINE = [
	{ z: - 3.2, w: 0.30, a: 0.12 },
	{ z: - 1.5, w: 0.42, a: 0.35 },
	{ z: 1.0, w: 0.50, a: 0.55 },
	{ z: 4.0, w: 0.45, a: 0.50 },
	{ z: 7.3, w: 0.16, a: 0.25 },
];

const DISH_Z = 6.2;
const STROBE_Z = 7.25;
const NOZZLE_Z = 7.6; // pod rear face, nozzle start
export const NOZZLE_LEN = 1.8;
export const POD_X = 3.05;
export const EXIT_Z = NOZZLE_Z + NOZZLE_LEN;
export const THROAT_Z = NOZZLE_Z + 0.5; // throat glow disc, inside the bell
export const THROAT_R = 0.34;
// the pilot's eye in ship space: the cockpit is modelled around this point
export const COCKPIT_EYE = new Vector3( 0, 0, 0 );

function lerpTable( table, z, key ) {

	if ( z <= table[ 0 ].z ) return table[ 0 ][ key ];
	for ( let i = 1; i < table.length; i ++ ) {

		if ( z <= table[ i ].z ) {

			const a = table[ i - 1 ], b = table[ i ];
			const t = ( z - a.z ) / ( b.z - a.z );
			return a[ key ] + ( b[ key ] - a[ key ] ) * t;

		}

	}

	return table[ table.length - 1 ][ key ];

}

export const hullTop = ( z ) => lerpTable( HULL, z, 'hT' );
const spineTop = ( z ) => hullTop( z ) + lerpTable( SPINE, z, 'a' );

// ------------------------------------------------------------------------------ helpers

// non-indexed position / normal / uv only; uv replaced by ( u, v ) when given
function clean( g, u, v ) {

	const n = g.index ? g.toNonIndexed() : g;
	const out = new BufferGeometry();
	const pos = n.attributes.position;
	out.setAttribute( 'position', new Float32BufferAttribute( pos.array.slice(), 3 ) );
	if ( ! n.attributes.normal ) n.computeVertexNormals();
	out.setAttribute( 'normal', new Float32BufferAttribute( n.attributes.normal.array.slice(), 3 ) );
	if ( u !== undefined ) {

		const a = new Float32Array( pos.count * 2 );
		for ( let i = 0; i < pos.count; i ++ ) { a[ i * 2 ] = u; a[ i * 2 + 1 ] = v; }
		out.setAttribute( 'uv', new Float32BufferAttribute( a, 2 ) );

	} else out.setAttribute( 'uv', new Float32BufferAttribute( n.attributes.uv.array.slice(), 2 ) );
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

// a capsule (cylinder with hemispherical ends) along Z, built as a lathe
function capsule( r, len, seg = 20 ) {

	const pts = [];
	for ( let i = 0; i <= 8; i ++ ) { const a = - Math.PI / 2 + i / 8 * Math.PI / 2; pts.push( new Vector2( Math.max( r * Math.cos( a ), 0 ), - len / 2 + r * Math.sin( a ) ) ); }
	for ( let i = 0; i <= 8; i ++ ) { const a = i / 8 * Math.PI / 2; pts.push( new Vector2( Math.max( r * Math.cos( a ), 0 ), len / 2 + r * Math.sin( a ) ) ); }
	return new LatheGeometry( pts, seg ).rotateX( Math.PI / 2 );

}

// chamfered rectangle section, counter-clockwise from the top right
function section( s ) {

	const { w, hT, hB, y0 = 0 } = s;
	const c = Math.min( s.c, w * 0.9, ( hT + hB ) * 0.45 );
	return [
		[ w - c, y0 + hT ], [ w, y0 + hT - c ], [ w, y0 - hB + c ], [ w - c, y0 - hB ],
		[ - ( w - c ), y0 - hB ], [ - w, y0 - hB + c ], [ - w, y0 + hT - c ], [ - ( w - c ), y0 + hT ],
	];

}

// Faceted loft through chamfered-rectangle sections: flat shaded, outward facing whatever the winding
// of the section. uv = ( distance from the facet's left edge, facet width ) in metres (edge wear).
function loft( stations, caps = [ true, true ] ) {

	const pos = [], nrm = [], uv = [];
	const secs = stations.map( ( s ) => ( { z: s.z, pts: section( s ), cy: ( s.y0 || 0 ) + ( s.hT - s.hB ) / 2 } ) );
	const C = new Vector3(), n = new Vector3(), e = new Vector3(), hint = new Vector3();

	const tri = ( a, b, c, ua, ub, uc ) => {

		n.crossVectors( e.subVectors( b, a ), C.subVectors( c, a ) );
		if ( n.lengthSq() < 1e-14 ) return;
		if ( n.dot( hint ) < 0 ) { const t = b; b = c; c = t; const u = ub; ub = uc; uc = u; n.negate(); }
		n.normalize();
		for ( const [ p, u ] of [ [ a, ua ], [ b, ub ], [ c, uc ] ] ) { pos.push( p.x, p.y, p.z ); nrm.push( n.x, n.y, n.z ); uv.push( u[ 0 ], u[ 1 ] ); }

	};

	for ( let i = 0; i < secs.length - 1; i ++ ) {

		const s0 = secs[ i ], s1 = secs[ i + 1 ];
		const m = s0.pts.length;
		for ( let k = 0; k < m; k ++ ) {

			const k2 = ( k + 1 ) % m;
			const w0 = Math.hypot( s0.pts[ k2 ][ 0 ] - s0.pts[ k ][ 0 ], s0.pts[ k2 ][ 1 ] - s0.pts[ k ][ 1 ] );
			const w1 = Math.hypot( s1.pts[ k2 ][ 0 ] - s1.pts[ k ][ 0 ], s1.pts[ k2 ][ 1 ] - s1.pts[ k ][ 1 ] );
			const p00 = new Vector3( s0.pts[ k ][ 0 ], s0.pts[ k ][ 1 ], s0.z );
			const p10 = new Vector3( s0.pts[ k2 ][ 0 ], s0.pts[ k2 ][ 1 ], s0.z );
			const p11 = new Vector3( s1.pts[ k2 ][ 0 ], s1.pts[ k2 ][ 1 ], s1.z );
			const p01 = new Vector3( s1.pts[ k ][ 0 ], s1.pts[ k ][ 1 ], s1.z );
			hint.set( ( p00.x + p11.x ) / 2, ( p00.y + p11.y ) / 2 - ( s0.cy + s1.cy ) / 2, 0 );
			tri( p00, p10, p11, [ 0, w0 ], [ w0, w0 ], [ w1, w1 ] );
			tri( p00, p11, p01, [ 0, w0 ], [ w1, w1 ], [ 0, w1 ] );

		}

	}

	const cap = ( s, dirZ ) => {

		const m = s.pts.length;
		const c = new Vector3( 0, s.cy, s.z );
		hint.set( 0, 0, dirZ );
		for ( let k = 0; k < m; k ++ ) {

			const a = new Vector3( s.pts[ k ][ 0 ], s.pts[ k ][ 1 ], s.z ), b = new Vector3( s.pts[ ( k + 1 ) % m ][ 0 ], s.pts[ ( k + 1 ) % m ][ 1 ], s.z );
			tri( c, a, b, [ 1, 2 ], [ 1, 2 ], [ 1, 2 ] );

		}

	};

	if ( caps[ 0 ] ) cap( secs[ 0 ], - 1 );
	if ( caps[ 1 ] ) cap( secs[ secs.length - 1 ], 1 );
	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	g.setAttribute( 'uv', new Float32BufferAttribute( uv, 2 ) );
	g.userData.keepUV = true;
	return g;

}

// canopy cross-section of the station at z (shared by the glass and its frame arches)
const CANOPY = [
	{ z: - 7.5, w: 0.22, a: 0.10 },
	{ z: - 7.0, w: 0.55, a: 0.24 },
	{ z: - 6.2, w: 0.92, a: 0.42 },
	{ z: - 5.2, w: 1.05, a: 0.46 },
	{ z: - 4.3, w: 1.00, a: 0.36 },
	{ z: - 3.7, w: 0.85, a: 0.12 },
];

function canopyStation( z, grow = 0 ) {

	const w = lerpTable( CANOPY, z, 'w' ) + grow, a = lerpTable( CANOPY, z, 'a' ) + grow;
	return { z, w, hT: a, hB: 0.25, c: a * 0.9, y0: hullTop( z ) };

}

// ------------------------------------------------------------------------------ parts

function buildHull() {

	const parts = [];
	parts.push( loft( HULL ) );

	// dorsal spine
	parts.push( loft( SPINE.map( ( s ) => ( { z: s.z, w: s.w, hT: s.a, hB: 0.25, c: s.w * 0.4, y0: hullTop( s.z ) } ) ) ) );

	// canopy frame: three arches and a sill, riding just outside the glass
	for ( const z of [ - 6.9, - 6.1, - 5.3 ] ) {

		const s = canopyStation( z, 0.02 );
		const top = s.y0 + s.hT, c = s.c, w = s.w;
		const path = new CatmullRomCurve3( [
			new Vector3( - w, s.y0 - 0.05, z ), new Vector3( - w, top - c, z ), new Vector3( - ( w - c ), top, z ),
			new Vector3( w - c, top, z ), new Vector3( w, top - c, z ), new Vector3( w, s.y0 - 0.05, z ),
		], false, 'catmullrom', 0.05 );
		parts.push( new TubeGeometry( path, 40, 0.022, 6, false ) );

	}

	// ridge bars along the canopy top and its two lower edges
	const ridge = ( x, lo, hi ) => {

		const pts = [];
		for ( let i = 0; i <= 10; i ++ ) {

			const z = lo + ( hi - lo ) * i / 10;
			const s = canopyStation( z, 0.02 );
			pts.push( new Vector3( x * ( s.w - s.c ), s.y0 + s.hT, z ) );

		}

		return new TubeGeometry( new CatmullRomCurve3( pts ), 20, 0.018, 6, false );

	};

	parts.push( ridge( 0, - 7.3, - 3.9 ), ridge( 1, - 7.3, - 3.9 ), ridge( - 1, - 7.3, - 3.9 ) );

	// engine pods on swept pylons
	const outHull = [];
	for ( const side of [ - 1, 1 ] ) {

		const px = side * POD_X;
		outHull.push( new RoundedBoxGeometry( 2.3, 0.42, 2.6, 3, 0.1 ).translate( side * 1.95, - 0.02, 5.7 ) );
		outHull.push( new CylinderGeometry( 0.75, 0.75, 3.4, 28, 1 ).rotateX( Math.PI / 2 ).translate( px, - 0.02, 5.9 ) ); // pod barrel z 4.2 .. 7.6
		outHull.push( new ConeGeometry( 0.75, 0.7, 28, 1, true ).rotateX( - Math.PI / 2 ).translate( px, - 0.02, 3.85 ) ); // cowl
		for ( const z of [ 5.2, 5.5, 5.8 ] ) outHull.push( new CylinderGeometry( 0.8, 0.8, 0.07, 28, 1 ).rotateX( Math.PI / 2 ).translate( px, - 0.02, z ) ); // fins
		outHull.push( new CylinderGeometry( 0.62, 0.62, 0.35, 24, 1 ).rotateX( Math.PI / 2 ).translate( px, - 0.02, 7.7 ) ); // gimbal housing

	}

	for ( const g of outHull ) parts.push( g );

	// RCS thruster plates: four quad blocks (nose pair, tail pair)
	for ( const q of RCS_QUADS ) parts.push( new RoundedBoxGeometry( 0.34, 0.36, 0.42, 2, 0.05 ).translate( q.x, q.y, q.z ) );

	// antenna dish on the spine tail
	const dish = [ new Vector2( 0.0, 0.0 ) ];
	for ( let i = 1; i <= 8; i ++ ) { const r = i / 8 * 0.62; dish.push( new Vector2( r, 0.9 * r * r ) ); }
	dish.push( new Vector2( 0.62, 0.9 * 0.62 * 0.62 + 0.03 ) );
	for ( let i = 7; i >= 0; i -- ) { const r = i / 8 * 0.62; dish.push( new Vector2( r, 0.9 * r * r + 0.03 ) ); }
	const dg = new LatheGeometry( dish, 24 );
	dg.applyQuaternion( new Quaternion().setFromUnitVectors( Y, new Vector3( 0, 0.72, 0.69 ).normalize() ) );
	dg.translate( 0.0, spineTop( DISH_Z ) + 0.6, DISH_Z );
	parts.push( dg );

	const flat = parts.map( ( g ) => ( g.userData.keepUV ? g : clean( g, 0.5, 1.0 ) ) );
	return mergeGeometries( flat );

}

function buildGlass() {

	const stations = [ - 7.5, - 7.0, - 6.2, - 5.2, - 4.3, - 3.7 ].map( ( z ) => canopyStation( z ) );
	const canopy = loft( stations );
	const turret = new SphereGeometry( 0.24, 20, 12 ).translate( 0, - 0.78, - 6.6 );
	return mergeGeometries( [ clean( canopy ), clean( turret, 0.5, 1 ) ] );

}

function buildGold() {

	const parts = [];
	// dorsal equipment bay, wrapped in foil
	const y = hullTop( - 0.9 ) + 0.3;
	parts.push( new RoundedBoxGeometry( 2.3, 0.8, 3.1, 5, 0.24 ).translate( 0, y, - 0.9 ) );
	// two foil-wrapped propellant tanks hung on struts from the hull sides
	for ( const side of [ - 1, 1 ] ) parts.push( capsule( 0.45, 2.2, 24 ).translate( side * 1.85, - 0.12, 2.2 ) );
	return mergeGeometries( parts.map( ( g ) => clean( g, 0.5, 1 ) ) );

}

function buildRadiators() {

	const parts = [];
	const th = 38 * DEG;
	for ( const side of [ - 1, 1 ] ) {

		const z = 3.3, hingeY = spineTop( z ) - 0.05, hx = side * 0.38;
		const g = new BoxGeometry( 2.6, 0.05, 5.0, 1, 1, 1 );
		g.rotateZ( side * th );
		g.translate( hx + side * 1.3 * Math.cos( th ), hingeY + 1.3 * Math.sin( th ), z );
		parts.push( g );

	}

	return mergeGeometries( parts.map( ( g ) => clean( g ) ) );

}

function buildMetal() {

	const parts = [];
	const th = 38 * DEG;
	// radiator hinges and braces
	for ( const side of [ - 1, 1 ] ) {

		const hx = side * 0.38, hingeY = spineTop( 3.3 ) - 0.05;
		parts.push( strut( new Vector3( hx, hingeY, 0.8 ), new Vector3( hx, hingeY, 5.8 ), 0.06, 10 ) );
		for ( const z of [ 1.4, 3.3, 5.2 ] ) {

			parts.push( strut( new Vector3( side * 0.2, spineTop( z ) - 0.1, z ), new Vector3( hx + side * 1.3 * Math.cos( th ), hingeY + 1.3 * Math.sin( th ) - 0.03, z ), 0.035 ) );

		}

	}

	// tank struts
	for ( const side of [ - 1, 1 ] ) for ( const z of [ 1.4, 3.0 ] ) parts.push( strut( new Vector3( side * 1.35, - 0.1, z ), new Vector3( side * 1.85, - 0.12, z ), 0.05 ) );

	// engines: gimbal ring, actuators
	for ( const side of [ - 1, 1 ] ) {

		const px = side * POD_X;
		parts.push( new TorusGeometry( 0.58, 0.05, 8, 40 ).translate( px, - 0.02, NOZZLE_Z + 0.34 ) );
		for ( const ang of [ 0.9, 2.6 ] ) {

			const ca = Math.cos( ang ), sa = Math.sin( ang );
			parts.push( strut( new Vector3( px + 0.72 * ca, - 0.02 + 0.72 * sa, 6.7 ), new Vector3( px + 0.55 * ca, - 0.02 + 0.55 * sa, NOZZLE_Z + 0.42 ), 0.03 ) );

		}

	}

	// RCS nozzles
	for ( const t of RCS_THRUSTERS ) {

		const apex = new Vector3( t.pos.x, t.pos.y, t.pos.z ).addScaledVector( t.dir, - 0.18 );
		const g = new ConeGeometry( 0.085, 0.2, 10, 1, true );
		g.applyQuaternion( new Quaternion().setFromUnitVectors( Y, t.dir.clone().negate() ) );
		const mid = new Vector3().addVectors( apex, t.pos ).multiplyScalar( 0.5 );
		parts.push( g.translate( mid.x, mid.y, mid.z ) );

	}

	// engine truss: cross beams between the pods with V braces back to the hull
	for ( const z of [ 6.3, 7.3 ] ) {

		parts.push( strut( new Vector3( - POD_X, 0.62, z ), new Vector3( POD_X, 0.62, z ), 0.07, 8 ) );
		parts.push( strut( new Vector3( - POD_X, - 0.66, z ), new Vector3( POD_X, - 0.66, z ), 0.06, 8 ) );
		for ( const side of [ - 1, 1 ] ) {

			parts.push( strut( new Vector3( side * 0.55, 0.62, z ), new Vector3( side * 2.7, - 0.02, z ), 0.045, 6 ) );
			parts.push( strut( new Vector3( side * 0.55, - 0.66, z ), new Vector3( side * 2.7, - 0.02, z ), 0.04, 6 ) );

		}

	}

	// comm mast and strobe mast
	parts.push( strut( new Vector3( 0, spineTop( DISH_Z ), DISH_Z ), new Vector3( 0, spineTop( DISH_Z ) + 0.55, DISH_Z ), 0.045 ) );
	parts.push( strut( new Vector3( 0, spineTop( STROBE_Z ), STROBE_Z ), new Vector3( 0, spineTop( STROBE_Z ) + 0.85, STROBE_Z ), 0.03 ) );
	// turret mount under the nose
	parts.push( strut( new Vector3( 0, - 0.55, - 6.6 ), new Vector3( 0, - 0.72, - 6.6 ), 0.12, 12 ) );
	return mergeGeometries( parts.map( ( g ) => clean( g, 0.5, 1 ) ) );

}

// bell nozzle shell (outer wall, lip, inner wall), axis +Z, exit at EXIT_Z
function buildNozzle() {

	const outer = [ [ 0.38, 0 ], [ 0.31, 0.14 ], [ 0.35, 0.34 ], [ 0.47, 0.7 ], [ 0.63, 1.1 ], [ 0.80, 1.5 ], [ 0.95, NOZZLE_LEN ] ];
	const inner = [ [ 0.90, NOZZLE_LEN ], [ 0.76, 1.5 ], [ 0.58, 1.1 ], [ 0.42, 0.7 ], [ 0.29, 0.34 ], [ 0.24, 0.14 ], [ 0.0, 0.14 ] ];
	const pts = [ ...outer, [ 0.97, NOZZLE_LEN + 0.015 ], ...inner ].map( ( p ) => new Vector2( p[ 0 ], p[ 1 ] ) );
	const parts = [];
	for ( const side of [ - 1, 1 ] ) parts.push( clean( new LatheGeometry( pts, 36 ).rotateX( Math.PI / 2 ).translate( side * POD_X, - 0.02, NOZZLE_Z ), 0.5, 1 ) );
	return mergeGeometries( parts );

}

function buildLights() {

	// nav lamps sit on the outer flanks of the engine pods (tiny domes, not blobs)
	const sphere = ( x, y, z, r ) => clean( new SphereGeometry( r, 10, 8 ).translate( x, y, z ), 0.5, 1 );
	return {
		port: sphere( - POD_X - 0.74, - 0.02, 4.7, 0.05 ),
		starboard: sphere( POD_X + 0.74, - 0.02, 4.7, 0.05 ),
		strobe: sphere( 0, spineTop( STROBE_Z ) + 0.88, STROBE_Z, 0.07 ),
	};

}

// Cockpit interior, seen only from the pilot's eye: one windshield, the dash with its six screens, the padded cabin
// shell and Mars. The geometry, merged per material, lives in src/cockpit/CockpitBuild.js; the eye is the origin.
function buildCockpit() {

	return buildCockpitGeometry();

}

// unit plume cone: base radius 1 at z = 0, apex at z = 1
export function plumeGeometry() {

	return clean( new ConeGeometry( 1, 1, 28, 10, true ).translate( 0, 0.5, 0 ).rotateX( Math.PI / 2 ), 0.5, 1 );

}

// unit exhaust sheath: open tube, z 0 at the nozzle to 1, radius 1 flaring to 1.5
export function exhaustGeometry() {

	const pts = [];
	for ( let i = 0; i <= 14; i ++ ) { const t = i / 14; pts.push( new Vector2( 1 + 0.5 * t, t ) ); }
	return clean( new LatheGeometry( pts, 24 ).rotateX( Math.PI / 2 ), 0.5, 1 );

}

// unit disc (radius 1, normal along z)
export function throatGeometry() {

	return clean( new LatheGeometry( [ new Vector2( 0, 0 ), new Vector2( 1, 0 ) ], 20 ).rotateX( Math.PI / 2 ), 0.5, 1 );

}

// four RCS quads ( nose pair, tail pair ); each has an up / down / fore / aft nozzle
export const RCS_QUADS = [
	{ name: 'nose port', x: - 1.0, y: 0.1, z: - 6.6 },
	{ name: 'nose starboard', x: 1.0, y: 0.1, z: - 6.6 },
	{ name: 'tail port', x: - 1.42, y: 0.05, z: 7.15 },
	{ name: 'tail starboard', x: 1.42, y: 0.05, z: 7.15 },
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
		glass: buildGlass(),
		gold: buildGold(),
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
