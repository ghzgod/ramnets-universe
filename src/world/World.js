import { Vector3 } from '../engine/math/index.js';
import { kerrParams, setSpin } from '../physics/kerr.js';
import * as K from '../physics/kerrCPU.js';
import { blackbodyRGB } from '../render/Blackbody.js';
import { BODY_KIND, MAX_BODIES, LIGHT_COUNT, BODY_BINS } from '../render/bodies.wgsl.js';
import { bodyParams, moonParams, planSystem, fnv1a } from '../data/seed.js';
import { orbitOmega, orbitPosition } from '../nav/bodies.js';

// The world of orbiting bodies: the home system's planets and forks, the focused planet's moons, and
// the wormholes to other accounts. Positions come from the circular-orbit model: every body circles
// the hole at its orbitRadius in a plane inclined by orbitTilt, at the Kerr circular-orbit rate
// Omega( r ) = 1 / ( r^1.5 + a ), driven by timeM. Moons circle their planet at a small Newtonian rate.
//
// Body order is stable: planets, forks, wormholes, then moons (so focusing a planet only rewrites the
// tail). The index of a body here is its index in the tracer's storage buffer and its pick id.
//
//   world.bodies   [ { index, kind: 'planet' | 'fork' | 'moon' | 'wormhole', position: Vector3, radius,
//                      repo | login, params, parent } ]
//   world.focus( index )     moons for that planet (-1 for none)
//   world.skySeed( login ) / hasSystem( login )
//   world.setSystem( login ) rebuild from another account: new bodies, sky and spin
//   world.update( dt, timeM ) positions, GPU buffers, broad-phase bounds, the disk light ring

const SURFACE_KIND = {
	barren: BODY_KIND.ROCKY, gas: BODY_KIND.GAS, ice: BODY_KIND.ICE, terran: BODY_KIND.OCEAN, lava: BODY_KIND.LAVA,
	water: BODY_KIND.WATER, desert: BODY_KIND.DESERT, haze: BODY_KIND.HAZE, iceGiant: BODY_KIND.ICEGIANT,
	city: BODY_KIND.CITY, crystal: BODY_KIND.CRYSTAL, eyeball: BODY_KIND.EYEBALL
};
const HOME = 'Ramnet-Lab';
const HOME_SPIN = 0.94;
const MAX_MOONS = 7;
const MAX_PLANETS = 24; // systems of other accounts: keeps planets + wormholes + moons under MAX_BODIES
const WORMHOLE_RADIUS = 3;
const WORMHOLE_RING = [ 90, 110 ];
const MOON_RATE = 0.5; // moon omega = MOON_RATE / r^1.5 (r in world units)
const BOUND_MARGIN = 0.3; // Boyer-Lindquist r against |centre| differs by this much at most out here
const LIGHT_TOTAL = 2200; // sum of the ring's intensities: a planet at r = 20 gets daylight-like irradiance
const GOLDEN = 2.399963229728653;

const TAU = Math.PI * 2;
const _pos = [ 0, 0, 0 ];
const fract = ( x ) => x - Math.floor( x );

export class World {

	constructor( { trace, starfield, home, galaxy } ) {

		this.trace = trace;
		this.starfield = starfield;
		this.home = home;
		this.galaxy = galaxy;
		this.bodies = [];
		this.focused = - 1;
		this.login = HOME;
		this.timeM = 0;
		this._bodyData = new Float32Array( MAX_BODIES * 8 );
		this._bins = new Uint32Array( BODY_BINS * 2 );
		this._lightPos = new Float32Array( LIGHT_COUNT * 4 );
		this._lightCol = new Float32Array( LIGHT_COUNT * 4 );
		this._lights = [];
		this._homeSeed = starfield.seed; // the sky the app booted with (?seed=), restored when coming home
		this._build( HOME );

	}

	// Rebuild the world from loadGalaxy().system( login ): planets from the account's starred and own
	// repos, wormholes to the accounts it follows. The home account uses the full home snapshot (real
	// planet and fork counts). Another account gets its own sky (Starfield.setSeed, a rotation of the same sky) and a spin
	// seeded from the login.
	setSystem( login ) {

		if ( ! this._build( login ) ) return false;
		this.starfield.setSeed( this.skySeed( login ) );
		return true;

	}

	// the sky seed of a system: the booted sky at home, a login-derived rotation elsewhere
	skySeed( login ) {

		return login === HOME ? this._homeSeed : ( fnv1a( login ) % 9973 ) + 2;

	}

	hasSystem( login ) {

		return login === HOME || !! this.galaxy.system( login );

	}

	// bodies, spin and lights of a system (the sky is setSystem's business)
	_build( login ) {

		const isHome = login === HOME;
		const sys = this.galaxy.system( login );
		if ( ! isHome && ! sys ) return false;
		this.login = login;
		this.focused = - 1;
		this.bodies = [];

		let planets, forks, specials = [];

		if ( isHome ) {

			planets = this.home.repos.filter( ( r ) => r.kind === 'planet' && ! r.special );
			forks = this.home.repos.filter( ( r ) => r.kind === 'fork' );
			specials = this.home.repos.filter( ( r ) => r.special ); // bodies of no repository ( data/special.js ): outside the system plan, so the others keep their looks and orbits

		} else {

			// graph repos use short field names: adapt the ones bodyParams reads
			planets = sys.planets.slice( 0, MAX_PLANETS ).map( ( p ) => ( { ...p, name: p.n, stars: p.sg, language: p.lang, branches: p.moons, size: 0 } ) );
			forks = [];

		}

		// one archetype and palette position per body for the whole system ( no two bodies share a look )
		const [ planPlanets, planForks ] = planSystem( planets, forks );
		planets.forEach( ( repo, i ) => this._addBody( 'planet', repo, bodyParams( repo, i, 'planet', planets.length, planPlanets[ i ] ) ) );
		forks.forEach( ( repo, i ) => this._addBody( 'fork', repo, bodyParams( repo, i, 'fork', forks.length, planForks[ i ] ) ) );
		specials.forEach( ( repo ) => this._addBody( 'planet', repo, bodyParams( repo, 0, 'planet', 1, null ) ) );

		const logins = sys ? sys.wormholes : [];
		logins.forEach( ( name, i ) => this._addWormhole( name, i, logins.length ) );
		this._moonStart = this.bodies.length;

		setSpin( isHome ? HOME_SPIN : 0.3 + 0.65 * ( ( fnv1a( login ) >>> 8 ) / 16777216 ) );
		this._rebuildLights();
		this._placeAll();
		return true;

	}

	_addBody( kind, repo, params ) {

		this.bodies.push( {
			index: this.bodies.length,
			kind,
			repo,
			params,
			radius: params.radius,
			surface: SURFACE_KIND[ params.surface ] ?? BODY_KIND.ROCKY,
			reach: params.reach,
			position: new Vector3(),
			parent: null,
		} );

	}

	_addWormhole( login, i, n ) {

		const account = this.galaxy.accounts.get( login );
		const seed = fnv1a( login );
		// a ring at r = 90 .. 110, alternately tilted either way so the ring is not a plane
		let r = WORMHOLE_RING[ 0 ] + ( WORMHOLE_RING[ 1 ] - WORMHOLE_RING[ 0 ] ) * ( i % 2 ? 1 : 0.2 );
		// never inside the outermost body's reach ( a big system pushes the whole ring out )
		const outer = this.bodies.reduce( ( m, b ) => ( b.kind === 'wormhole' ? m : Math.max( m, b.params.orbitRadius + ( b.reach ?? b.radius ) ) ), 0 );
		r += Math.max( 0, outer + WORMHOLE_RADIUS + 1.5 - WORMHOLE_RING[ 0 ] - ( WORMHOLE_RING[ 1 ] - WORMHOLE_RING[ 0 ] ) * 0.2 );
		const phase = TAU * i / n + 0.4;
		const tilt = ( i % 2 ? - 0.3 : 0.3 ) * ( 0.6 + 0.4 * fract( seed / 977 ) );
		const community = account && account.c != null ? account.c : seed;
		this.bodies.push( {
			index: this.bodies.length,
			kind: 'wormhole',
			login,
			account,
			params: { seed, radius: WORMHOLE_RADIUS, orbitRadius: r, orbitPhase: phase, orbitTilt: tilt, hue: fract( community * 0.61803398875 ) },
			radius: WORMHOLE_RADIUS,
			surface: BODY_KIND.WORMHOLE,
			position: new Vector3(),
			parent: null,
		} );

	}

	// Moons for the planet or fork at `index` (up to 7, from its branches); -1 clears them.
	focus( index ) {

		this.bodies.length = this._moonStart;
		this.focused = - 1;
		const planet = this.bodies[ index ];

		if ( planet && ( planet.kind === 'planet' || planet.kind === 'fork' ) ) {

			this.focused = index;
			const branches = ( planet.repo.branches || planet.repo.moons || [] ).slice( 0, MAX_MOONS );
			branches.forEach( ( name, i ) => {

				const m = moonParams( name, i, planet.radius, planet.params.ringOuter || 0 );
				this.bodies.push( {
					index: this.bodies.length,
					kind: 'moon',
					branch: name,
					params: m,
					radius: m.radius,
					surface: BODY_KIND.MOON,
					position: new Vector3(),
					parent: index,
				} );

			} );

		}

		this._placeAll();

	}

	_placeAll() {

		this._place( this.timeM );

	}

	// planets, forks and wormholes on their orbit planes, then moons about their planet
	_place( t ) {

		const a = kerrParams.get( 'spin' );
		for ( const b of this.bodies ) {

			const p = b.params;
			if ( b.kind === 'moon' ) continue;
			const omega = b.kind === 'wormhole' ? 0 : orbitOmega( p.orbitRadius, a );
			// disk sense: phi_KS = atan2( Y, X ) with ( X, Y ) = ( x, - z ) grows with t
			orbitPosition( p.orbitRadius, p.orbitPhase, p.orbitTilt, omega, t, _pos );
			b.position.set( _pos[ 0 ], _pos[ 1 ], _pos[ 2 ] );

		}

		for ( const b of this.bodies ) {

			if ( b.kind !== 'moon' ) continue;
			const p = b.params;
			const th = p.phase + MOON_RATE * t / Math.pow( p.orbitRadius, 1.5 );
			b.position.set( p.orbitRadius * Math.cos( th ), 0.25 * p.orbitRadius * Math.sin( th ), - p.orbitRadius * Math.sin( th ) ).add( this.bodies[ b.parent ].position );

		}

	}

	// the disk's light: LIGHT_COUNT points over the bright inner annulus, log-spaced in radius, each
	// weighted by flux x annulus area, coloured by the blackbody at its temperature
	_rebuildLights() {

		const par = K.cpuParams;
		const r0 = 1.15 * par.rIsco, r1 = 10;
		const lights = [];
		let sum = 0;
		for ( let i = 0; i < LIGHT_COUNT; i ++ ) {

			const r = r0 * Math.pow( r1 / r0, ( i + 0.5 ) / LIGHT_COUNT );
			const w = K.diskFlux( r ) * r * r;
			lights.push( { r, w, rgb: blackbodyRGB( K.diskTemperature( r ) ), omega: 1 / ( Math.pow( r, 1.5 ) + par.spin ), phi: GOLDEN * i } );
			sum += w;

		}

		for ( const l of lights ) l.scale = LIGHT_TOTAL * l.w / sum;
		this._lights = lights;

	}

	_updateLights( t ) {

		this._lights.forEach( ( l, i ) => {

			const phi = l.phi + l.omega * t;
			this._lightPos.set( [ l.r * Math.cos( phi ), 0, - l.r * Math.sin( phi ), 1 ], i * 4 );
			this._lightCol.set( [ l.rgb[ 0 ] * l.scale, l.rgb[ 1 ] * l.scale, l.rgb[ 2 ] * l.scale, 1 ], i * 4 );

		} );
		this.trace.params.set( 'lightPos', this._lightPos );
		this.trace.params.set( 'lightCol', this._lightCol );

	}

	update( dt, timeM ) {

		this.timeM = timeM;
		kerrParams.set( 'timeM', timeM );
		this._place( timeM );

		const data = this._bodyData;
		let rMin = Infinity, rMax = 0;
		this.bodies.forEach( ( b, i ) => {

			const o = i * 8;
			const p = b.position;
			data[ o ] = p.x; data[ o + 1 ] = p.y; data[ o + 2 ] = p.z; data[ o + 3 ] = b.radius;
			data[ o + 4 ] = b.surface;
			data[ o + 5 ] = b.params.seed & 0xffffff;
			data[ o + 6 ] = b.params.hue ?? fract( b.params.seed * 0.0001 );
			data[ o + 7 ] = b.params.flags | 0; // ring bit and radii, see bodies.wgsl.js
			const d = p.length();
			const reach = b.reach ?? b.radius; // a ring reaches farther than the sphere
			rMin = Math.min( rMin, d - reach );
			rMax = Math.max( rMax, d + reach );

		} );

		this.trace.bodyBuffer.write( data );
		const prm = this.trace.params;
		const lo = this.bodies.length ? Math.max( rMin - BOUND_MARGIN, 0 ) : 0, hi = rMax + BOUND_MARGIN;
		prm.set( 'bodyCount', this.bodies.length );
		prm.set( 'bodyRMin', lo );
		prm.set( 'bodyRMax', hi );

		// the tracer's radial bins: body i sets bit i of the masks of every bin its shell touches
		const bins = this._bins.fill( 0 );
		const inv = BODY_BINS / Math.max( hi - lo, 1e-3 );
		this.bodies.forEach( ( b, i ) => {

			const d = b.position.length();
			const reach = b.reach ?? b.radius;
			const first = Math.max( Math.floor( ( d - reach - BOUND_MARGIN - lo ) * inv ), 0 );
			const last = Math.min( Math.floor( ( d + reach + BOUND_MARGIN - lo ) * inv ), BODY_BINS - 1 );
			for ( let k = first; k <= last; k ++ ) bins[ k * 2 + ( i >> 5 ) ] |= 1 << ( i & 31 );

		} );
		prm.set( 'binMask', bins );
		this._updateLights( timeM );

	}

}
