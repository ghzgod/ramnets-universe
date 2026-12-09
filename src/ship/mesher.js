import { BufferGeometry, Float32BufferAttribute, mergeGeometries, ShapeUtils, Vector2, Vector3 } from '../engine/index.js';

// Flat-shaded triangle soup and the small 2D helpers the ship builders share.
//
// A hint orients each face: a Vector3 is a point inside the solid (the normal points away from it), { n } is the wanted
// normal direction, { toward } is a point the normal should face.

export const V3 = ( x, y, z ) => new Vector3( x, y, z );

export class Mesher {

	constructor() { this.p = []; this.n = []; }

	tri( a, b, c, h ) {

		const n = new Vector3().crossVectors( new Vector3().subVectors( b, a ), new Vector3().subVectors( c, a ) );
		if ( n.lengthSq() < 1e-14 ) return;
		n.normalize();
		const mid = new Vector3().add( a ).add( b ).add( c ).multiplyScalar( 1 / 3 );
		let d;
		if ( h.isVector3 ) d = n.dot( mid.clone().sub( h ) );
		else if ( h.toward ) d = n.dot( h.toward.clone().sub( mid ) );
		else d = n.dot( h.n );
		if ( d < 0 ) { n.negate(); [ b, c ] = [ c, b ]; }
		this.p.push( a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z );
		for ( let i = 0; i < 3; i ++ ) this.n.push( n.x, n.y, n.z );

	}

	// quad a b c d ( in order ), cut into cells no longer than `cell` metres ( bilinear )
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

	box( c, hx, hy, hz ) {

		const faces = [ [ 1, 0, 0 ], [ - 1, 0, 0 ], [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, 1 ], [ 0, 0, - 1 ] ];
		const ax = [ V3( 1, 0, 0 ), V3( 0, 1, 0 ), V3( 0, 0, 1 ) ], hs = [ hx, hy, hz ];
		for ( const f of faces ) {

			const n = V3( ...f );
			const k = f.findIndex( ( v ) => v !== 0 );
			const o = ( k + 1 ) % 3, q = ( k + 2 ) % 3;
			const ctr = c.clone().addScaledVector( n, hs[ k ] );
			const e1 = ax[ o ].clone().multiplyScalar( hs[ o ] ), e2 = ax[ q ].clone().multiplyScalar( hs[ q ] );
			this.quad( ctr.clone().sub( e1 ).sub( e2 ), ctr.clone().add( e1 ).sub( e2 ), ctr.clone().add( e1 ).add( e2 ), ctr.clone().sub( e1 ).add( e2 ), { n }, 9 );

		}

	}

	// an arbitrary mesh in: positions in triples, hint per triangle
	addGeometry( g, h ) {

		const n = g.index ? g.toNonIndexed() : g;
		const pos = n.attributes.position;
		for ( let i = 0; i < pos.count; i += 3 ) {

			const a = new Vector3().fromBufferAttribute( pos, i ), b = new Vector3().fromBufferAttribute( pos, i + 1 ), c = new Vector3().fromBufferAttribute( pos, i + 2 );
			this.tri( a, b, c, h );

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
export function clean( g ) {

	const n = g.index ? g.toNonIndexed() : g;
	const out = new BufferGeometry();
	out.setAttribute( 'position', new Float32BufferAttribute( n.attributes.position.array.slice(), 3 ) );
	if ( ! n.attributes.normal ) n.computeVertexNormals();
	out.setAttribute( 'normal', new Float32BufferAttribute( n.attributes.normal.array.slice(), 3 ) );
	out.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( n.attributes.position.count * 2 ), 2 ) );
	return out;

}

export const merge = ( list ) => mergeGeometries( list.filter( Boolean ) );

// give a geometry a constant colour attribute ( the seat and lamp materials read it )
export function colored( g, color ) {

	const cnt = g.attributes.position.count;
	const c = new Float32Array( cnt * 3 );
	for ( let i = 0; i < cnt; i ++ ) c.set( color, i * 3 );
	g.setAttribute( 'color', new Float32BufferAttribute( c, 3 ) );
	g.userData.keepUV = true;
	return g;

}

// ---------------------------------------------------------------------------------------------- planar faces

// a plane basis from a normal
export function basisOf( n ) {

	const ref = Math.abs( n.y ) < 0.9 ? V3( 0, 1, 0 ) : V3( 1, 0, 0 );
	const ex = new Vector3().crossVectors( ref, n ).normalize();
	const ey = new Vector3().crossVectors( n, ex ).normalize();
	return { ex, ey };

}

// a planar face with holes: contour and holes are Vector3 lists on the plane with normal n; the faces point along n
export function faceWithHoles( mesher, contour, holes, n ) {

	const { ex, ey } = basisOf( n );
	const to2 = ( p ) => new Vector2( p.dot( ex ), p.dot( ey ) );
	const c2 = contour.map( to2 ), h2 = holes.map( ( h ) => h.map( to2 ) );
	const tris = ShapeUtils.triangulateShape( c2.map( ( p ) => p.clone() ), h2.map( ( h ) => h.map( ( p ) => p.clone() ) ) );
	const all = contour.concat( ...holes );
	for ( const t of tris ) mesher.tri( all[ t[ 0 ] ], all[ t[ 1 ] ], all[ t[ 2 ] ], { n } );

}

// ---------------------------------------------------------------------------------------------- 2D polygons ( arrays of [ x, y ] )

export function area2( p ) {

	let a = 0;
	for ( let i = 0; i < p.length; i ++ ) { const q = p[ ( i + 1 ) % p.length ]; a += p[ i ][ 0 ] * q[ 1 ] - q[ 0 ] * p[ i ][ 1 ]; }
	return a / 2;

}

// keep the part with nx x + ny y >= c ( Sutherland-Hodgman, any polygon )
export function clip2( poly, nx, ny, c ) {

	const out = [];
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const da = nx * a[ 0 ] + ny * a[ 1 ] - c, db = nx * b[ 0 ] + ny * b[ 1 ] - c;
		if ( da >= 0 ) out.push( a );
		if ( ( da >= 0 ) !== ( db >= 0 ) ) { const t = da / ( da - db ); out.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ] ); }

	}

	return out;

}

// clip a polygon against a convex polygon
export function clipConvex( poly, conv ) {

	const ccw = area2( conv ) > 0;
	let out = poly;
	for ( let i = 0; i < conv.length && out.length; i ++ ) {

		const a = conv[ i ], b = conv[ ( i + 1 ) % conv.length ];
		let nx = - ( b[ 1 ] - a[ 1 ] ), ny = b[ 0 ] - a[ 0 ];
		if ( ! ccw ) { nx = - nx; ny = - ny; }
		out = clip2( out, nx, ny, nx * a[ 0 ] + ny * a[ 1 ] );

	}

	return out;

}

// move every edge of a convex polygon inward by d ( a number or one per edge; negative grows it )
export function insetConvex( poly, d ) {

	const n = poly.length, ccw = area2( poly ) > 0;
	const lines = [];
	for ( let i = 0; i < n; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % n ];
		let nx = - ( b[ 1 ] - a[ 1 ] ), ny = b[ 0 ] - a[ 0 ];
		const l = Math.hypot( nx, ny );
		nx /= l; ny /= l;
		if ( ! ccw ) { nx = - nx; ny = - ny; }
		const di = Array.isArray( d ) ? d[ i ] : d;
		lines.push( { nx, ny, c: nx * a[ 0 ] + ny * a[ 1 ] + di } );

	}

	const out = [];
	for ( let i = 0; i < n; i ++ ) {

		const A = lines[ ( i + n - 1 ) % n ], B = lines[ i ];
		const det = A.nx * B.ny - A.ny * B.nx;
		out.push( [ ( A.c * B.ny - A.ny * B.c ) / det, ( A.nx * B.c - A.c * B.nx ) / det ] );

	}

	return out;

}

// convex hull, counter-clockwise
export function hull2( pts ) {

	const p = pts.map( ( q ) => q.slice() ).sort( ( a, b ) => a[ 0 ] - b[ 0 ] || a[ 1 ] - b[ 1 ] );
	const cross = ( o, a, b ) => ( a[ 0 ] - o[ 0 ] ) * ( b[ 1 ] - o[ 1 ] ) - ( a[ 1 ] - o[ 1 ] ) * ( b[ 0 ] - o[ 0 ] );
	const lo = [];
	for ( const q of p ) { while ( lo.length >= 2 && cross( lo[ lo.length - 2 ], lo[ lo.length - 1 ], q ) <= 0 ) lo.pop(); lo.push( q ); }
	const up = [];
	for ( let i = p.length - 1; i >= 0; i -- ) { const q = p[ i ]; while ( up.length >= 2 && cross( up[ up.length - 2 ], up[ up.length - 1 ], q ) <= 0 ) up.pop(); up.push( q ); }
	lo.pop(); up.pop();
	return lo.concat( up );

}

export const centroid2 = ( p ) => [ p.reduce( ( s, q ) => s + q[ 0 ], 0 ) / p.length, p.reduce( ( s, q ) => s + q[ 1 ], 0 ) / p.length ];

// x range of a convex polygon ( [x, z] ) on the line z = const
export function xRangeAt( poly, z ) {

	let lo = Infinity, hi = - Infinity;
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const za = a[ 1 ], zb = b[ 1 ];
		if ( Math.abs( za - zb ) < 1e-9 ) { if ( Math.abs( za - z ) < 1e-6 ) { lo = Math.min( lo, a[ 0 ], b[ 0 ] ); hi = Math.max( hi, a[ 0 ], b[ 0 ] ); } continue; }
		if ( z < Math.min( za, zb ) - 1e-9 || z > Math.max( za, zb ) + 1e-9 ) continue;
		const t = ( z - za ) / ( zb - za ), x = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t;
		lo = Math.min( lo, x ); hi = Math.max( hi, x );

	}

	return [ lo, hi ];

}

// ---------------------------------------------------------------------------------------------- 3D convex helpers

// keep the part of a convex polygon ( Vector3 list ) with n . p >= d
export function clip3( poly, n, d ) {

	const out = [];
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const da = n.dot( a ) - d, db = n.dot( b ) - d;
		if ( da >= 0 ) out.push( a );
		if ( ( da >= 0 ) !== ( db >= 0 ) ) out.push( a.clone().lerp( b, da / ( da - db ) ) );

	}

	return out;

}

// the faces of the convex polyhedron { n . p <= d } ( planes: { n: Vector3, d } ): one polygon per plane, or null
export function convexFaces( planes, big = 40 ) {

	return planes.map( ( pl, i ) => {

		const { ex, ey } = basisOf( pl.n );
		const c = pl.n.clone().multiplyScalar( pl.d );
		let poly = [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ].map( ( [ s, t ] ) => c.clone().addScaledVector( ex, s * big ).addScaledVector( ey, t * big ) );
		for ( let j = 0; j < planes.length && poly.length; j ++ ) {

			if ( j === i ) continue;
			const q = planes[ j ];
			if ( q.n.distanceToSquared( pl.n ) < 1e-10 && Math.abs( q.d - pl.d ) < 1e-6 ) { if ( j > i ) continue; }
			poly = clip3( poly, q.n.clone().negate(), - q.d );

		}

		return poly.length >= 3 ? poly : null;

	} );

}

// the parts of a convex polygon outside the convex region { n . p <= d }: disjoint convex pieces
export function diff3( poly, planes ) {

	const out = [];
	let rest = poly;
	for ( const pl of planes ) {

		if ( rest.length < 3 ) break;
		const piece = clip3( rest, pl.n, pl.d );
		if ( piece.length >= 3 && polyArea3( piece ) > 1e-7 ) out.push( piece );
		rest = clip3( rest, pl.n.clone().negate(), - pl.d );

	}

	return out;

}

export function polyArea3( p ) {

	const s = new Vector3();
	for ( let i = 1; i < p.length - 1; i ++ ) s.add( new Vector3().crossVectors( new Vector3().subVectors( p[ i ], p[ 0 ] ), new Vector3().subVectors( p[ i + 1 ], p[ 0 ] ) ) );
	return s.length() / 2;

}

// 2D convex subject minus convex conv: disjoint convex pieces ( arrays of [ x, y ] )
export function diff2( subject, conv ) {

	const ccw = area2( conv ) > 0, out = [];
	let rest = subject;
	for ( let i = 0; i < conv.length && rest.length >= 3; i ++ ) {

		const a = conv[ i ], b = conv[ ( i + 1 ) % conv.length ];
		let nx = b[ 1 ] - a[ 1 ], ny = - ( b[ 0 ] - a[ 0 ] );
		if ( ! ccw ) { nx = - nx; ny = - ny; }
		const c = nx * a[ 0 ] + ny * a[ 1 ];
		const piece = clip2( rest, nx, ny, c );
		if ( piece.length >= 3 && Math.abs( area2( piece ) ) > 1e-7 ) out.push( piece );
		rest = clip2( rest, - nx, - ny, - c );

	}

	return out;

}

// a convex polygon [ x, z ] cut across z into trapezoids ( [ x, z ] quads ), stations at its vertices and every `step`
export function slabs( poly, step = 2 ) {

	const zs = new Set( poly.map( ( p ) => + p[ 1 ].toFixed( 6 ) ) );
	const z0 = Math.min( ...zs ), z1 = Math.max( ...zs );
	for ( let z = Math.ceil( z0 / step ) * step; z < z1; z += step ) if ( z - z0 > 0.2 && z1 - z > 0.2 ) zs.add( + z.toFixed( 6 ) );
	const list = [ ...zs ].sort( ( a, b ) => a - b ), out = [];
	for ( let i = 0; i < list.length - 1; i ++ ) {

		const za = list[ i ], zb = list[ i + 1 ];
		if ( zb - za < 1e-6 ) continue;
		const ea = 1e-5 * ( zb - za );
		const ra = xRangeAt( poly, za + ea ), rb = xRangeAt( poly, zb - ea );
		out.push( [ [ ra[ 0 ], za ], [ ra[ 1 ], za ], [ rb[ 1 ], zb ], [ rb[ 0 ], zb ] ] );

	}

	return out;

}

// a convex ( x, z ) polygon laid at height yOf( x, z ), faces toward hint, cut into slab quads
export function layPlan( mesher, poly, yOf, hint, step = 2, cell = 3.2 ) {

	for ( const q of slabs( poly, step ) ) {

		const P = q.map( ( p ) => V3( p[ 0 ], yOf( p[ 0 ], p[ 1 ] ), p[ 1 ] ) );
		mesher.quad( P[ 0 ], P[ 1 ], P[ 2 ], P[ 3 ], hint, cell );

	}

}
