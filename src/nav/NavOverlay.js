// Everything orbital navigation draws, through the HudLayer's line passes and ball: the predicted path ( colour per frame, a second
// colour after a burn ), the planets' orbits and spheres of influence ( map ), the apsis / SOI / closest-approach / impact markers, the
// node and its six handles, the ship, and the attitude ball with its markers. Text goes to the panel's DOM labels.
//
//   overlay.update( { camera, map, showPath, showBall, ... } )   per frame; rebuilds the world-space nodes only when the prediction changed
import { Matrix4 } from '../engine/math/index.js';
import { STRIDE } from './predict.js';
import { orbitPosition } from './bodies.js';
import { ballLayout } from './NavBall.js';
import { formatSpan } from './maneuver.js';

export const INK = [ 0.96, 0.95, 0.92 ];
export const AMBER = [ 0.88, 0.63, 0.25 ];
const FRAME_COL = [ [ 0.48, 0.78, 0.86 ], [ 0.67, 0.59, 0.92 ], [ 0.52, 0.86, 0.6 ], [ 0.92, 0.59, 0.67 ], [ 0.9, 0.78, 0.47 ], [ 0.43, 0.67, 0.94 ] ];
const GREEN = [ 0.5, 0.9, 0.6 ], VIOLET = [ 0.72, 0.6, 0.95 ], CYAN = [ 0.43, 0.78, 0.9 ];
const MAX_PATH_NODES = 1400;
const ORBIT_POINTS = 96;
const FAINT = 0.42; // flight views: the path and markers show at this alpha
const FLIGHT_SPAN = 120; // flight views draw only this much path ahead ( M ), fading out
const HANDLE_PX = 46;

const frameColor = ( slot ) => ( slot === 0 ? INK : FRAME_COL[ ( slot - 1 ) % FRAME_COL.length ] );
const circle = ( x, y, r, n = 14 ) => Array.from( { length: n }, ( _, i ) => [ x + r * Math.cos( i / n * 6.2832 ), y + r * Math.sin( i / n * 6.2832 ) ] );
const _vp = new Matrix4();

export class NavOverlay {

	constructor( nav ) {

		this.nav = nav;
		this.offsets = new Float32Array( 256 );
		this.orbitCache = null;
		this.orbitModel = null;
		this._builtVersion = - 1;
		this._builtMap = null;
		this._builtModel = null;
		this._p = [ 0, 0, 0 ];
		this._q = [ 0, 0 ];
		this._seen = new Set();
		this.labels = []; // { x, y, text, kind } for the panel
		this.handles = []; // { k, x, y, dx, dy }: the node's handles on screen
		this.nodePx = null;
		this.flightTau = Infinity; // flight views: where the drawn path ends

	}

	// CSS px of a world point, or false behind the camera
	project( x, y, z, out ) {

		const e = _vp.elements;
		const w = e[ 3 ] * x + e[ 7 ] * y + e[ 11 ] * z + e[ 15 ];
		if ( w < 0.05 ) return false;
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

	// the planets' orbits as one cached run of nodes per body
	_orbits( lines ) {

		const model = this.nav.model;
		if ( this.orbitModel !== model ) {

			const from = lines.n;
			const pt = [ 0, 0, 0 ];
			for ( const b of model.bodies ) {

				for ( let i = 0; i <= ORBIT_POINTS; i ++ ) {

					orbitPosition( b.r, i / ORBIT_POINTS * 6.2831853, b.tilt, 0, 0, pt );
					lines.node( pt[ 0 ], pt[ 1 ], pt[ 2 ], 0, INK, 0.09, 1 );

				}

				lines.cut();

			}

			this.orbitCache = lines.snapshot( from );
			lines.n = from;
			this.orbitModel = model;

		}

		lines.append( this.orbitCache );

	}

	_path( lines, res, map ) {

		const pts = res.points, n = res.count, step = Math.max( 1, Math.ceil( n / MAX_PATH_NODES ) );
		const width = map ? 1.5 : 1.4;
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

	// three faint great circles of a body's sphere of influence, drawn about the body ( its own slot )
	_spheres( lines, res ) {

		const bodies = this.nav.model.bodies, used = new Set();
		for ( const e of res ? res.events : [] ) if ( ( e.kind === 'soi-in' || e.kind === 'soi-out' ) && e.body >= 0 ) used.add( e.body );
		const near = this.nav.motion.frame;
		if ( near >= 0 ) used.add( near );
		const f = this.nav.map.focusBody();
		if ( f >= 0 && f < bodies.length ) used.add( f );
		for ( const i of used ) {

			const R = bodies[ i ].frame, n = 36;
			for ( let ax = 0; ax < 3; ax ++ ) {

				for ( let k = 0; k <= n; k ++ ) {

					const a = k / n * 6.2831853, c = R * Math.cos( a ), s = R * Math.sin( a );
					lines.node( ax === 0 ? 0 : c, ax === 1 ? 0 : ax === 0 ? c : s, ax === 2 ? 0 : s, i + 1, FRAME_COL[ i % FRAME_COL.length ], 0.2, 1 );

				}

				lines.cut();

			}

		}

	}

	// per frame. s: { camera, map ( bool ), res ( prediction or null ), tau, timeRate, ship ( world Vector3 or null ), ball ( data or null ), flight ( bool ) }
	update( s ) {

		const nav = this.nav, hud = nav.hud, cam = s.camera;
		cam.updateMatrixWorld();
		cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		_vp.multiplyMatrices( cam.projectionMatrix, cam.matrixWorldInverse );
		const model = nav.model, world = nav.app.world;
		for ( let i = 0; i < model.bodies.length; i ++ ) {

			const p = world.bodies[ model.bodies[ i ].index ].position, k = ( i + 1 ) * 4;
			this.offsets[ k ] = p.x; this.offsets[ k + 1 ] = p.y; this.offsets[ k + 2 ] = p.z;

		}

		const W = hud.width, H = hud.height, dpr = hud.dpr;
		const mapDist = s.map ? nav.map.dist : 0;
		const view = { viewProj: _vp.elements, width: W * dpr, height: H * dpr, dpr, offsets: this.offsets,
			fade: s.map ? [ mapDist * 1.1, mapDist * 3, 0.4 ] : [ 40, 600, 0.3 ], alpha: s.map ? 1 : FAINT };
		hud.navLines.view( view );
		hud.navMarks.view( { ...view, fade: [ 1e9, 1, 1 ], alpha: s.map ? 1 : FAINT } );
		hud.navBall.view( { width: W * dpr, height: H * dpr, dpr } );

		// world-space nodes: rewritten when the prediction, the view kind or the model changed
		const res = s.res;
		const ver = ( res ? nav.predictor.version : - 2 ) + ( s.map ? 0.5 : 0 );
		if ( ver !== this._builtVersion || this._builtModel !== model ) {

			this._builtVersion = ver; this._builtModel = model;
			const L = hud.navLines;
			L.begin();
			if ( s.map ) this._orbits( L );
			if ( res ) this._path( L, res, s.map );
			if ( s.map ) this._spheres( L, res );
			L.upload();

		}

		// screen-space marks, every frame
		const M = hud.navMarks;
		M.begin();
		this.labels.length = 0;
		this.handles.length = 0;
		this.nodePx = null;
		const q = this._q, p = this._p, seen = this._seen;
		seen.clear();
		if ( res ) {

			for ( const e of res.events ) {

				if ( e.kind === 'inner' || e.tau < s.tau - 1e-6 || ( ! s.map && e.tau > this.flightTau ) ) continue;
					if ( e.kind === 'periapsis' || e.kind === 'apoapsis' ) { const key = e.kind + e.slot + e.branch; if ( seen.has( key ) ) continue; seen.add( key ); } // the first of each, not one per revolution
				this._world( e.slot, e.rel, p );
				if ( ! this.project( p[ 0 ], p[ 1 ], p[ 2 ], q ) ) continue;
				const rgb = e.kind === 'impact' ? [ 1, 0.35, 0.3 ] : e.kind === 'closest' ? CYAN : frameColor( e.slot );
				this._glyph( M, e.kind, q[ 0 ], q[ 1 ], rgb, s.map ? 0.95 : 1 );
				if ( s.map ) this._addLabel( q[ 0 ], q[ 1 ], this._label( e, s ), e.kind );

			}

			const ni = res.node;
			if ( ni ) {

				this._world( ni.slot, ni.rel, p );
				if ( this.project( p[ 0 ], p[ 1 ], p[ 2 ], q ) ) {

					this.nodePx = [ q[ 0 ], q[ 1 ] ];
					M.screen( circle( q[ 0 ], q[ 1 ], 7 ), AMBER, 1, 1.6, true );
					M.screen( circle( q[ 0 ], q[ 1 ], 2.2, 8 ), AMBER, 1, 1.6, true );
					if ( s.map ) this._handles( M, ni, p, q );

				}

			}

		}

		if ( s.ship ) {

			const sp = s.ship;
			if ( this.project( sp.x, sp.y, sp.z, q ) ) M.screen( [ [ q[ 0 ], q[ 1 ] - 6 ], [ q[ 0 ] + 5, q[ 1 ] ], [ q[ 0 ], q[ 1 ] + 6 ], [ q[ 0 ] - 5, q[ 1 ] ] ], INK, 1, 1.6, true );

		}

		if ( s.ball ) this._ball( hud, M, s.ball, W, H ); else hud.navBall.visible = false;
		M.upload();

	}

	// a map label, unless it would sit on one already placed ( about 6.5 px a character, 15 px a line )
	_addLabel( x, y, text, kind ) {

		const w = text.length * 6.5;
		for ( const l of this.labels ) if ( Math.abs( l.y - y ) < 15 && x < l.x + l.w + 24 && l.x < x + w + 24 ) return;
		this.labels.push( { x, y, w, text, kind } );

	}

	_label( e, s ) {

		const t = formatSpan( ( e.tau - s.tau ) / s.timeRate );
		switch ( e.kind ) {

			case 'periapsis': return `Periapsis ${ e.dist.toFixed( e.dist < 10 ? 2 : 1 ) } M  ${ t }`;
			case 'apoapsis': return `Apoapsis ${ e.dist.toFixed( e.dist < 100 ? 1 : 0 ) } M  ${ t }`;
			case 'soi-in': return `${ e.name } sphere in  ${ t }`;
			case 'soi-out': return `${ e.name } sphere out  ${ t }`;
			case 'closest': return `${ e.name } closest ${ e.dist.toFixed( 1 ) } M  ${ t }`;
			default: return `Impact ${ e.body >= 0 ? e.name : 'horizon' }  ${ t }`;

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
