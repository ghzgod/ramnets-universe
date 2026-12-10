// Everything orbital navigation draws, through the HudLayer's line passes and ball: the predicted path ( colour per frame, a second
// colour after a burn ), the planets' orbits and spheres of influence ( map ), the apsis / SOI / closest-approach / impact markers, the
// node and its six handles, the ship, and the attitude ball with its markers. Text goes to the panel's DOM labels.
//
//   overlay.update( { camera, map, res, tau, timeRate, ship, ball } )   per frame; rebuilds the world-space nodes only when the prediction changed
import { Matrix4 } from '../engine/math/index.js';
import { STRIDE } from './predict.js';
import { orbitPosition, TAU } from './bodies.js';
import { ballLayout } from './NavBall.js';
import { formatSpan } from './maneuver.js';

const INK = [ 0.96, 0.95, 0.92 ];
export const AMBER = [ 0.88, 0.63, 0.25 ];
const FRAME_COL = [ [ 0.48, 0.78, 0.86 ], [ 0.67, 0.59, 0.92 ], [ 0.52, 0.86, 0.6 ], [ 0.92, 0.59, 0.67 ], [ 0.9, 0.78, 0.47 ], [ 0.43, 0.67, 0.94 ] ];
const GREEN = [ 0.5, 0.9, 0.6 ], VIOLET = [ 0.72, 0.6, 0.95 ], CYAN = [ 0.43, 0.78, 0.9 ];
const MAX_PATH_NODES = 1400;
const MAX_SAMPLES = 4000; // path samples kept for the map's label placement
const LABEL_H = 16; // a map label's line, CSS px
const ORBIT_POINTS = 96;
const FAINT = 0.3; // flight views: the path and markers show at this alpha ( the path itself 0.85 of that: about 25 % )
const ORBIT_FAINT = 0.015, ORBIT_EMPH = 0.08; // the map's planet orbits, and those of the focus and the bodies the path meets ( the ink gain is 1.6 and sRGB lifts it: these read as about 12 % and 45 % )
const PRIORITY = { impact: 0, 'soi-in': 1, 'soi-out': 1, closest: 2, periapsis: 3, apoapsis: 4 }; // which label survives a collision
const FLIGHT_SPAN = 120; // flight views draw only this much path ahead ( M ), fading out
const HANDLE_PX = 46;

const frameColor = ( slot ) => ( slot === 0 ? INK : FRAME_COL[ ( slot - 1 ) % FRAME_COL.length ] );
const circle = ( x, y, r, n = 14 ) => Array.from( { length: n }, ( _, i ) => [ x + r * Math.cos( i / n * TAU ), y + r * Math.sin( i / n * TAU ) ] );
const _vp = new Matrix4();

export class NavOverlay {

	constructor( nav ) {

		this.nav = nav;
		this.offsets = new Float32Array( 256 );
		this.orbitCache = null;
		this.orbitModel = null;
		this._builtVersion = - 1;
		this._builtModel = null;
		this._p = [ 0, 0, 0 ];
		this._q = [ 0, 0 ];
		this._seen = new Set();
		this._cand = [];
		this._rel = [ 0, 0, 0 ];
		this.pathPx = []; // the drawn path as x y pairs in CSS px, map view only
		this.emph = new Set(); // body indices drawn out ( brighter orbit, SOI ring )
		this._builtFocus = - 2;
		this._builtFrame = - 2;
		this.labels = []; // { lx, ly, w, text, kind } for the panel: the top left of each label, on screen
		this.handles = []; // { k, x, y, dx, dy }: the node's handles on screen
		this.flightTau = Infinity; // flight views: where the drawn path ends

	}

	// CSS px of a world point, or false behind the camera ( minW: the nearest view depth that counts, world units; the chase hull sits closer than the default )
	project( x, y, z, out, minW = 0.05 ) {

		const e = _vp.elements;
		const w = e[ 3 ] * x + e[ 7 ] * y + e[ 11 ] * z + e[ 15 ];
		if ( w < minW ) return false;
		const cx = e[ 0 ] * x + e[ 4 ] * y + e[ 8 ] * z + e[ 12 ], cy = e[ 1 ] * x + e[ 5 ] * y + e[ 9 ] * z + e[ 13 ];
		const hud = this.nav.hud;
		out[ 0 ] = ( cx / w * 0.5 + 0.5 ) * hud.width;
		out[ 1 ] = ( 0.5 - cy / w * 0.5 ) * hud.height;
		out[ 2 ] = w;
		return true;

	}

	clear() {

		const h = this.nav.hud;
		if ( h.navLines.n || h.navMarks.n || h.navBall.visible ) {

			h.navLines.begin(); h.navMarks.begin(); h.navLines.upload(); h.navMarks.upload();
			h.navBall.visible = false;

		}

		this._builtVersion = - 1;
		this.labels.length = 0;
		this.handles.length = 0;

	}

	// world position of a body-relative point
	_world( slot, rel, out ) {

		if ( slot === 0 ) { out[ 0 ] = rel[ 0 ]; out[ 1 ] = rel[ 1 ]; out[ 2 ] = rel[ 2 ]; return out; }
		const o = this.offsets, k = slot * 4;
		out[ 0 ] = o[ k ] + rel[ 0 ]; out[ 1 ] = o[ k + 1 ] + rel[ 1 ]; out[ 2 ] = o[ k + 2 ] + rel[ 2 ];
		return out;

	}

	// one planet's orbit as a run of nodes
	_orbit( lines, b, alpha ) {

		const pt = this._p;
		for ( let i = 0; i <= ORBIT_POINTS; i ++ ) {

			orbitPosition( b.r, i / ORBIT_POINTS * TAU, b.tilt, 0, 0, pt );
			lines.node( pt[ 0 ], pt[ 1 ], pt[ 2 ], 0, INK, alpha, 1 );

		}

		lines.cut();

	}

	// the planets' orbits: faint, one cached run per body; the emphasised bodies ( the focus, the ones the path meets ) are written brighter
	_orbits( lines ) {

		const model = this.nav.model, bodies = model.bodies;
		if ( this.orbitModel !== model ) {

			this.orbitCache = bodies.map( ( b ) => { const from = lines.n; this._orbit( lines, b, ORBIT_FAINT ); const s = lines.snapshot( from ); lines.n = from; return s; } );
			this.orbitModel = model;

		}

		for ( let i = 0; i < bodies.length; i ++ ) {

			if ( this.emph.has( i ) ) this._orbit( lines, bodies[ i ], ORBIT_EMPH );
			else lines.append( this.orbitCache[ i ] );

		}

	}

	// a dashed circle at a body's sphere of influence, facing the screen ( the sphere's limb ), for the emphasised bodies
	_soiRings( M, cam ) {

		const bodies = this.nav.model.bodies, e = cam.matrixWorld.elements, o = this.offsets, q = this._q, q2 = [ 0, 0, 0 ];
		for ( const i of this.emph ) {

			const b = bodies[ i ], k = ( i + 1 ) * 4, R = b.frame;
			if ( ! this.project( o[ k ], o[ k + 1 ], o[ k + 2 ], q2 ) || ! this.project( o[ k ] + e[ 0 ] * R, o[ k + 1 ] + e[ 1 ] * R, o[ k + 2 ] + e[ 2 ] * R, q ) ) continue;
			const r = Math.hypot( q[ 0 ] - q2[ 0 ], q[ 1 ] - q2[ 1 ] );
			if ( r < 6 || r > 4000 ) continue;
			const n = 2 * Math.min( 60, Math.max( 12, Math.round( r / 8 ) ) ), col = frameColor( i + 1 );
			for ( let j = 0; j < n; j += 2 ) {

				const a0 = j / n * TAU, a1 = ( j + 1 ) / n * TAU;
				M.screen( [ [ q2[ 0 ] + r * Math.cos( a0 ), q2[ 1 ] + r * Math.sin( a0 ) ], [ q2[ 0 ] + r * Math.cos( a1 ), q2[ 1 ] + r * Math.sin( a1 ) ] ], col, 0.35, 1 );

			}

		}

	}

	// the bodies worth drawing out: the map's focus, the ship's frame, and every body the path meets
	_emphasis( res ) {

		const s = this.emph;
		s.clear();
		const nav = this.nav, f = nav.map.active ? nav.map.focusBody() : - 1;
		if ( f >= 0 ) s.add( f );
		if ( nav.motion.frame >= 0 ) s.add( nav.motion.frame );
		if ( res ) for ( const e of res.events ) if ( e.body >= 0 && e.kind !== 'periapsis' && e.kind !== 'apoapsis' ) s.add( e.body );

	}

	_path( lines, res, map ) {

		const pts = res.points, n = res.count, step = Math.max( 1, Math.ceil( n / MAX_PATH_NODES ) );
		const width = map ? 1.5 : 1;
		const last = n - 1;
		let run = 0; // flight views: only the first FLIGHT_SPAN M of the path, fading out along it
		this.flightTau = Infinity;
		for ( let i = 0; i < n; i += step ) {

			const o = Math.min( i, last ) * STRIDE;
			if ( ! map && i > 0 ) {

				const q = ( Math.min( i, last ) - step ) * STRIDE;
				run += Math.hypot( pts[ o ] - pts[ q ], pts[ o + 1 ] - pts[ q + 1 ], pts[ o + 2 ] - pts[ q + 2 ] );
				if ( run > FLIGHT_SPAN ) { this.flightTau = pts[ o + 5 ]; break; }

			}

			const slot = pts[ o + 3 ], post = pts[ o + 6 ] > 0;
			const taper = map ? 1 : 1 - run / FLIGHT_SPAN;
			lines.node( pts[ o ], pts[ o + 1 ], pts[ o + 2 ], slot, post ? AMBER : frameColor( slot ), ( post ? 0.95 : 0.85 ) * taper, width );

		}

		if ( map && last % step ) { const o = last * STRIDE; lines.node( pts[ o ], pts[ o + 1 ], pts[ o + 2 ], pts[ o + 3 ], pts[ o + 6 ] > 0 ? AMBER : frameColor( pts[ o + 3 ] ), 0.85, width ); }
		lines.cut();

	}

	// per frame. s: { camera, map ( bool ), res ( prediction or null ), tau, timeRate, ship ( world Vector3 or null ), ball ( data or null ) }
	update( s ) {

		const hud = this.nav.hud;
		this._syncCamera( s.camera );
		this._syncOffsets();
		this._setViews( s.map );
		this._rebuildGeometry( s.res, s.map );

		// screen-space marks, every frame
		const M = hud.navMarks;
		M.begin();
		this.labels.length = 0;
		this.pathPx.length = 0;
		this.handles.length = 0;
		if ( s.res ) { this._markEvents( M, s ); this._markNode( M, s ); }
		if ( s.ship ) this._markShip( M, s.ship );
		if ( s.map ) this._soiRings( M, s.camera );
		if ( s.ball ) this._ball( hud, M, s.ball, hud.width, hud.height ); else hud.navBall.visible = false;
		M.upload();

	}

	_syncCamera( cam ) {

		cam.updateMatrixWorld();
		cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		_vp.multiplyMatrices( cam.projectionMatrix, cam.matrixWorldInverse );

	}

	// where the model's bodies are now ( the line passes add these to a path stored relative to a body )
	_syncOffsets() {

		const model = this.nav.model, world = this.nav.app.world;
		for ( let i = 0; i < model.bodies.length; i ++ ) {

			const p = world.bodies[ model.bodies[ i ].index ].position, k = ( i + 1 ) * 4;
			this.offsets[ k ] = p.x; this.offsets[ k + 1 ] = p.y; this.offsets[ k + 2 ] = p.z;

		}

	}

	_setViews( map ) {

		const hud = this.nav.hud, W = hud.width * hud.dpr, H = hud.height * hud.dpr, dpr = hud.dpr;
		const mapDist = map ? this.nav.map.dist : 0;
		const view = { viewProj: _vp.elements, width: W, height: H, dpr, offsets: this.offsets,
			fade: map ? [ mapDist * 1.1, mapDist * 3, 0.4 ] : [ 20, 160, 0.15 ], alpha: map ? 1 : FAINT };
		hud.navLines.view( view );
		hud.navMarks.view( { ...view, fade: [ 1e9, 1, 1 ], alpha: map ? 1 : FAINT } );
		hud.navBall.view( { width: W, height: H, dpr } );

	}

	// world-space nodes: rewritten when the prediction, the view kind or the model changed
	_rebuildGeometry( res, map ) {

		const nav = this.nav, model = nav.model, L = nav.hud.navLines;
		const ver = ( res ? nav.predictor.version : - 2 ) + ( map ? 0.5 : 0 );
		const focus = map ? nav.map.focusBody() : - 1, frame = nav.motion.frame;
		if ( ver === this._builtVersion && this._builtModel === model && focus === this._builtFocus && frame === this._builtFrame ) return;
		this._builtVersion = ver; this._builtModel = model; this._builtFocus = focus; this._builtFrame = frame;
		this._emphasis( res );
		L.begin();
		if ( map ) this._orbits( L );
		if ( res ) this._path( L, res, map );
		L.upload();

	}

	// the events' glyphs on the path, and ( map ) their labels in priority order
	_markEvents( M, s ) {

		const hud = this.nav.hud, W = hud.width, H = hud.height, q = this._q, p = this._p, seen = this._seen, cand = this._cand;
		seen.clear();
		cand.length = 0;
		for ( const e of s.res.events ) {

			if ( e.kind === 'inner' || e.tau < s.tau - 1e-6 || ( ! s.map && e.tau > this.flightTau ) ) continue;
			if ( e.kind === 'periapsis' || e.kind === 'apoapsis' ) { const key = e.kind + e.slot + e.branch; if ( seen.has( key ) ) continue; seen.add( key ); } // the first of each, not one per revolution
			this._world( e.slot, e.rel, p );
			if ( ! this.project( p[ 0 ], p[ 1 ], p[ 2 ], q ) ) continue;
			const rgb = e.kind === 'impact' ? [ 1, 0.35, 0.3 ] : e.kind === 'closest' ? CYAN : frameColor( e.slot );
			this._glyph( M, e.kind, q[ 0 ], q[ 1 ], rgb, s.map ? 0.95 : 1 );
			if ( s.map && q[ 0 ] > 4 && q[ 0 ] < W - 4 && q[ 1 ] > 4 && q[ 1 ] < H - 4 ) cand.push( { x: q[ 0 ], y: q[ 1 ], e } );

		}

		if ( s.map ) this._samplePath( s.res );
		cand.sort( ( a, b ) => PRIORITY[ a.e.kind ] - PRIORITY[ b.e.kind ] );
		for ( const c of cand ) this._addLabel( c.x, c.y, this._label( c.e, s ), c.e.kind );

	}

	_markNode( M, s ) {

		const ni = s.res.node;
		if ( ! ni ) return;
		const q = this._q, p = this._p;
		this._world( ni.slot, ni.rel, p );
		if ( ! this.project( p[ 0 ], p[ 1 ], p[ 2 ], q ) ) return;
		M.screen( circle( q[ 0 ], q[ 1 ], 7 ), AMBER, 1, 1.6, true );
		M.screen( circle( q[ 0 ], q[ 1 ], 2.2, 8 ), AMBER, 1, 1.6, true );
		if ( s.map ) this._handles( M, ni, p, q );

	}

	_markShip( M, sp ) {

		const q = this._q;
		if ( this.project( sp.x, sp.y, sp.z, q ) ) M.screen( [ [ q[ 0 ], q[ 1 ] - 6 ], [ q[ 0 ] + 5, q[ 1 ] ], [ q[ 0 ], q[ 1 ] + 6 ], [ q[ 0 ] - 5, q[ 1 ] ] ], INK, 1, 1.6, true );

	}

	// the drawn path in CSS px, as a polyline sampled at most 5 px apart ( map view ): labels keep off it, and the overlap test reads it
	_samplePath( res ) {

		const out = this.pathPx, pts = res.points, n = res.count, step = Math.max( 1, Math.ceil( n / MAX_PATH_NODES ) ), q = this._q, p = this._p, rel = this._rel;
		out.length = 0;
		let px = NaN, py = NaN;
		for ( let i = 0; i < n && out.length < MAX_SAMPLES * 2; i += step ) {

			const o = i * STRIDE;
			rel[ 0 ] = pts[ o ]; rel[ 1 ] = pts[ o + 1 ]; rel[ 2 ] = pts[ o + 2 ];
			this._world( pts[ o + 3 ], rel, p );
			if ( ! this.project( p[ 0 ], p[ 1 ], p[ 2 ], q ) ) { px = NaN; continue; }
			const gap = Math.hypot( q[ 0 ] - px, q[ 1 ] - py );
			if ( gap > 5 && gap < 400 ) for ( let k = 1, m = Math.ceil( gap / 5 ); k < m; k ++ ) out.push( px + ( q[ 0 ] - px ) * k / m, py + ( q[ 1 ] - py ) * k / m );
			out.push( q[ 0 ], q[ 1 ] );
			px = q[ 0 ]; py = q[ 1 ];

		}

	}

	// how many path samples fall in the rect, grown by pad
	_pathHits( x0, y0, x1, y1, pad ) {

		const a = this.pathPx;
		let n = 0;
		for ( let i = 0; i < a.length; i += 2 ) if ( a[ i ] > x0 - pad && a[ i ] < x1 + pad && a[ i + 1 ] > y0 - pad && a[ i + 1 ] < y1 + pad ) n ++;
		return n;

	}

	// a map label ( about 7.8 px a character, 16 px a line ) beside its marker at ( x, y ): pushed out perpendicular to the path there, to
	// whichever side and distance clears the path and the labels already placed, and kept on screen. Stored as its top left ( lx, ly ).
	_addLabel( x, y, text, kind ) {

		const w = text.length * 7.8, h = LABEL_H, W = this.nav.hud.width, H = this.nav.hud.height, a = this.pathPx;
		let best = null, bestHits = Infinity, tx = 1, ty = 0, near = Infinity;
		for ( let i = 2; i < a.length - 2; i += 2 ) {

			const d = ( a[ i ] - x ) ** 2 + ( a[ i + 1 ] - y ) ** 2;
			if ( d < near ) { near = d; tx = a[ i + 2 ] - a[ i - 2 ]; ty = a[ i + 3 ] - a[ i - 1 ]; }

		}

		const tl = Math.hypot( tx, ty ) || 1, nx = - ty / tl, ny = tx / tl;
		const reach = Math.abs( nx ) * w / 2 + Math.abs( ny ) * h / 2; // how far the label's centre sits from its near edge, along the normal
		const ux = tx / tl, uy = ty / tl;
		// each distance off the path tries both sides, then slid along it, so a long label on a narrow screen still finds a clear spot
		search: for ( const dist of [ 12, 26, 42, 60, 84, 112 ] ) for ( const slide of [ 0, 60, - 60, 120, - 120 ] ) for ( const side of [ 1, - 1 ] ) {

			const cx = x + nx * side * ( dist + reach ) + ux * slide, cy = y + ny * side * ( dist + reach ) + uy * slide;
			const lx = Math.max( 8, Math.min( W - 8 - w, cx - w / 2 ) ), ly = Math.max( 4, Math.min( H - h - 4, cy - h / 2 ) );
			if ( this.labels.some( ( l ) => lx < l.lx + l.w + 6 && l.lx < lx + w + 6 && ly < l.ly + h + 4 && l.ly < ly + h + 4 ) ) continue;
			const hits = this._pathHits( lx, ly, lx + w, ly + h, 3 );
			if ( hits < bestHits ) { bestHits = hits; best = [ lx, ly ]; }
			if ( ! hits ) break search;

		}

		if ( best ) this.labels.push( { lx: best[ 0 ], ly: best[ 1 ], w, text, kind } );

	}

	_label( e, s ) {

		const t = formatSpan( ( e.tau - s.tau ) / s.timeRate );
		switch ( e.kind ) {

			case 'periapsis': return `Periapsis ${ e.dist.toFixed( e.dist < 10 ? 2 : 1 ) } M, in ${ t }`;
			case 'apoapsis': return `Apoapsis ${ e.dist.toFixed( e.dist < 100 ? 1 : 0 ) } M, in ${ t }`;
			case 'soi-in': return `Enters ${ e.name }, in ${ t }`;
			case 'soi-out': return `Leaves ${ e.name }, in ${ t }`;
			case 'closest': return `Closest ${ e.dist.toFixed( 1 ) } M, in ${ t }`;
			default: return `Impact ${ e.body >= 0 ? e.name : 'horizon' }, in ${ t }`;

		}

	}

	_glyph( M, kind, x, y, rgb, a ) {

		const r = 6;
		switch ( kind ) {

			case 'periapsis': M.screen( [ [ x - r, y - r * 0.7 ], [ x + r, y - r * 0.7 ], [ x, y + r ] ], rgb, a, 1.6, true ); break;
			case 'apoapsis': M.screen( [ [ x - r, y + r * 0.7 ], [ x + r, y + r * 0.7 ], [ x, y - r ] ], rgb, a, 1.6, true ); break;
			case 'soi-in': case 'soi-out': M.screen( [ [ x, y - r ], [ x + r, y ], [ x, y + r ], [ x - r, y ] ], rgb, a, 1.6, true ); break;
			case 'closest': M.screen( circle( x, y, r ), rgb, a, 1.6, true ); M.screen( [ [ x - r - 3, y ], [ x + r + 3, y ] ], rgb, a, 1.4 ); M.screen( [ [ x, y - r - 3 ], [ x, y + r + 3 ] ], rgb, a, 1.4 ); break;
			default: M.screen( [ [ x - r, y - r ], [ x + r, y + r ] ], rgb, a, 2 ); M.screen( [ [ x + r, y - r ], [ x - r, y + r ] ], rgb, a, 2 );

		}

	}

	// the node's six handles: a small plus / minus ring at HANDLE_PX along each axis' direction on screen
	_handles( M, ni, p, q ) {

		const b = ni.basis, dirs = [ b.pro, b.nrm, b.rad ];
		const qq = [ 0, 0, 0 ], cols = [ GREEN, VIOLET, CYAN ];
		for ( let k = 0; k < 6; k ++ ) {

			const d = dirs[ k >> 1 ], sg = k & 1 ? - 1 : 1;
			if ( ! this.project( p[ 0 ] + d[ 0 ] * sg, p[ 1 ] + d[ 1 ] * sg, p[ 2 ] + d[ 2 ] * sg, qq ) ) continue;
			let dx = qq[ 0 ] - q[ 0 ], dy = qq[ 1 ] - q[ 1 ];
			const l = Math.hypot( dx, dy );
			if ( l < 1e-6 ) { dx = 0; dy = - 1; } else { dx /= l; dy /= l; }
			const hx = q[ 0 ] + dx * HANDLE_PX, hy = q[ 1 ] + dy * HANDLE_PX;
			this.handles.push( { k, x: hx, y: hy, dx, dy } );
			M.screen( [ [ q[ 0 ] + dx * 9, q[ 1 ] + dy * 9 ], [ hx - dx * 7, hy - dy * 7 ] ], cols[ k >> 1 ], 0.55, 1.2 );
			M.screen( circle( hx, hy, 6.5 ), cols[ k >> 1 ], 1, 1.6, true );
			M.screen( [ [ hx - 3, hy ], [ hx + 3, hy ] ], cols[ k >> 1 ], 1, 1.4 );
			if ( ! ( k & 1 ) ) M.screen( [ [ hx, hy - 3 ], [ hx, hy + 3 ] ], cols[ k >> 1 ], 1, 1.4 );

		}

	}

	// the ball: sphere uniforms and the markers drawn over it. d: { radS, northS, eastS, marks: [ { id, s: [ x y z ] ship axes, col } ] }
	_ball( hud, M, d, W, H ) {

		const L = ballLayout( W, H );
		hud.navBall.set( { cx: L.cx, cy: L.cy, radius: L.R, radS: d.radS, northS: d.northS, eastS: d.eastS } );
		for ( const m of d.marks ) {

			const front = m.s[ 2 ] < 0;
			const x = L.cx + m.s[ 0 ] * L.R * 0.92, y = L.cy - m.s[ 1 ] * L.R * 0.92;
			const a = front ? 1 : 0.4, r = ( front ? 5.5 : 4.2 ) * Math.min( 1.1, L.s + 0.2 );
			this._ballMark( M, m.id, x, y, r, m.col, a, front );

		}

	}

	_ballMark( M, id, x, y, r, col, a, front ) {

		const w = 1.5;
		switch ( id ) {

			case 'prograde': M.screen( circle( x, y, r ), col, a, w, true ); M.screen( circle( x, y, 1.2, 6 ), col, a, w, true ); if ( front ) for ( let i = 0; i < 4; i ++ ) { const c = Math.cos( i * 1.5708 ), s = Math.sin( i * 1.5708 ); M.screen( [ [ x + c * r, y + s * r ], [ x + c * ( r + 3.5 ), y + s * ( r + 3.5 ) ] ], col, a, w ); } break;
			case 'retrograde': M.screen( circle( x, y, r ), col, a, w, true ); M.screen( [ [ x - r * 0.7, y - r * 0.7 ], [ x + r * 0.7, y + r * 0.7 ] ], col, a, w ); M.screen( [ [ x + r * 0.7, y - r * 0.7 ], [ x - r * 0.7, y + r * 0.7 ] ], col, a, w ); break;
			case 'normal': M.screen( [ [ x, y - r - 1 ], [ x + r, y + r * 0.7 ], [ x - r, y + r * 0.7 ] ], col, a, w, true ); break;
			case 'antinormal': M.screen( [ [ x, y + r + 1 ], [ x + r, y - r * 0.7 ], [ x - r, y - r * 0.7 ] ], col, a, w, true ); M.screen( [ [ x - r * 0.5, y ], [ x + r * 0.5, y ] ], col, a, w ); break;
			case 'radialout': M.screen( circle( x, y, r ), col, a, w, true ); M.screen( [ [ x, y + r * 0.6 ], [ x, y - r * 0.6 ] ], col, a, w ); M.screen( [ [ x - r * 0.4, y - r * 0.2 ], [ x, y - r * 0.6 ], [ x + r * 0.4, y - r * 0.2 ] ], col, a, w ); break;
			case 'radialin': M.screen( circle( x, y, r ), col, a, w, true ); M.screen( [ [ x, y + r * 0.6 ], [ x, y - r * 0.6 ] ], col, a, w ); M.screen( [ [ x - r * 0.4, y + r * 0.2 ], [ x, y + r * 0.6 ], [ x + r * 0.4, y + r * 0.2 ] ], col, a, w ); break;
			default: M.screen( [ [ x, y - r - 1 ], [ x + r + 1, y ], [ x, y + r + 1 ], [ x - r - 1, y ] ], col, a, w + 0.3, true ); M.screen( circle( x, y, r + 3.5 ), col, a * 0.8, 1.2, true );

		}

	}

}
