import { Group, Mesh, Vector3, Quaternion, Matrix4, Color } from '../engine/index.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import '../cockpit/marsPlace.js';
import { dashMaterial, marsMaterial, lampMaterial as cockpitLampMaterial } from '../cockpit/CockpitMaterials.js';
import { buildShipGeometry, RCS_THRUSTERS, NOZZLES, EXIT_Z, THROAT_Z, COCKPIT_EYE, HULL_OFFSET } from './ShipGeometry.js';
import { bakeShipTextures } from './ShipTextures.js';
import {
	hullMaterial, tileMaterial, carbonMaterial, cabinMaterial, cabinLightMaterial, lidMaterial, glassMaterial, metalMaterial, nozzleMaterial, lampMaterial, plumeMaterial, exhaustMaterial, throatMaterial,
	installSpaceLighting, tideActive,
} from './ShipMaterials.js';

// World scale: the craft is modelled in metres (18.4 m long) and drawn under a Group scaled by 1/300, so
// one world unit (one black hole mass M) is 300 m of ship and the hull is about 0.061 units long.
export const SHIP_SCALE = 1 / 300;

const Z = new Vector3( 0, 0, 1 );
const _q = new Quaternion();
const _v = new Vector3();

// The survey craft: meshes, materials and the animation of plumes, RCS puffs and running lights.
// Plain fields drive it from outside (the flight model owns them): `position`, `quaternion`,
// `velocity`, `throttle`. update( dt, { throttle, rcs } ) animates; rcs = ( x pitch, y yaw, z roll )
// torque command in -1..1, each thruster fires when its torque lines up with the command.
export class Ship {

	constructor( { blackbody } ) {

		this.blackbody = blackbody;
		installSpaceLighting();
		this.group = new Group();
		this.group.name = 'ship';
		this.group.scale.setScalar( SHIP_SCALE );
		this.position = this.group.position; // world units
		this.quaternion = this.group.quaternion;
		this.velocity = new Vector3(); // world units / s
		this.throttle = 0; // 0 .. 1
		this.time = 0;
		this.cockpitEye = COCKPIT_EYE; // ship space, metres ( the group origin is the pilot's eye )

		// the exterior hangs off a child group offset so the hull's own frame sits behind the eye
		this.hull = new Group();
		this.hull.name = 'ship hull';
		this.hull.position.copy( HULL_OFFSET );
		this.group.add( this.hull );

		this.parts = {};
		this.plumes = [];
		this.throats = [];
		this.puffs = [];
		this.built = false;
		this.eyeMeshes = []; // the furniture in the pilot's frame: not stretched by the tide, so hidden while it acts
		this.stats = { buildMs: 0, textureBytes: 0 };
		this.view = 'external';
		this.group.quaternion.set( 0, 0, 0, 1 );

	}

	// the whole craft ( textures, materials, hull, cabin, furniture, plumes ), built the first time it is drawn or entered
	build() {

		if ( this.built ) return;
		this.built = true;
		const t0 = performance.now();
		const blackbody = this.blackbody;
		const tex = this.textures = bakeShipTextures();
		this.stats.textureBytes = tex.bytes;
		const geo = this.geometry = buildShipGeometry();
		const none = new Color().setRGB( 0, 0, 0 );
		const mat = this.materials = {
			hull: hullMaterial( tex ), tiles: tileMaterial( tex ), carbon: carbonMaterial(), glass: glassMaterial(),
			metal: metalMaterial(), nozzle: nozzleMaterial(),
			port: lampMaterial( 'port light', none ), starboard: lampMaterial( 'starboard light', none ), strobe: lampMaterial( 'strobe', none ),
			panel: cabinMaterial( 'panel' ), frame: cabinMaterial( 'frame' ), lid: lidMaterial(), quilt: cabinMaterial( 'quilt' ), seat: cabinMaterial( 'seat' ),
			warm: cabinLightMaterial( 'warm', [ 3.0, 2.4, 1.65 ] ), cool: cabinLightMaterial( 'cool', [ 1.7, 2.0, 2.5 ] ), amber: cabinLightMaterial( 'amber', [ 3.0, 1.5, 0.35 ] ),
		};

		const solid = ( key, geometry, material, shadow = true ) => {

			const m = new Mesh( geometry, material );
			m.castShadow = shadow;
			m.name = 'ship ' + key;
			this.hull.add( m );
			this.parts[ key ] = m;
			return m;

		};

		solid( 'hull', geo.hull, mat.hull );
		solid( 'tiles', geo.tiles, mat.tiles );
		solid( 'carbon', geo.carbon, mat.carbon );
		solid( 'metal', geo.metal, mat.metal );
		solid( 'nozzle', geo.duct, mat.nozzle );
		solid( 'glass', geo.glass, mat.glass, false ).layers.set( LAYERS.TRANSPARENT );
		solid( 'lights', geo.lights.port, mat.port, false );
		solid( 'lights2', geo.lights.starboard, mat.starboard, false );
		solid( 'lights3', geo.lights.strobe, mat.strobe, false );
		for ( const [ k, m ] of [ [ 'panel', mat.panel ], [ 'frame', mat.frame ], [ 'lid', mat.lid ], [ 'quilt', mat.quilt ], [ 'seat', mat.seat ], [ 'lights', mat.warm ], [ 'cool', mat.cool ], [ 'lamps', mat.amber ] ] ) {

			const g = geo.cabin[ k ];
			if ( g.attributes.position.count ) solid( 'cabin_' + k, g, m, false );

		}

		// the pilot's console, seat, lamps and Mars, in the eye frame
		const ck = geo.cockpit;
		this.cockpitQuads = ck.quads; // screen quads and Mars, ship space
		const cmat = this.cockpitMaterials = { dash: dashMaterial(), mars: marsMaterial(), lamps: cockpitLampMaterial() };
		for ( const k of [ 'dash', 'mars', 'lamps' ] ) this.addInterior( 'cockpit_' + k, new Mesh( ck[ k ], cmat[ k ] ) );
		this.addInterior( 'cockpit_seat', new Mesh( ck.seat, cabinMaterial( 'seat', true ) ) );

		// engine exhaust per duct: a throat glow quad inside plus three nested violet-blue sheaths
		// ( x, y: fraction of the duct half size, lengths as a fraction of the full length, brightness )
		this.plumeLayers = [
			{ mat: exhaustMaterial( 'exhaust outer', { ef: 4.5, sharp: 1.6 } ), f: 1.25, lenF: 0.55, seed: 0, power: 0.022 },
			{ mat: exhaustMaterial( 'exhaust mid', { ef: 6, sharp: 1.3 } ), f: 0.85, lenF: 0.8, seed: 3.1, power: 0.05 },
			{ mat: exhaustMaterial( 'exhaust core', { ef: 7.4, sharp: 1.0, diamonds: 1.2 } ), f: 0.45, lenF: 1.0, seed: 7.7, power: 0.14 },
		];
		this.throatMat = throatMaterial();
		for ( const n of NOZZLES ) {

			const th = new Mesh( geo.throat, this.throatMat );
			th.position.set( n.x, n.y, THROAT_Z );
			th.scale.set( n.w * 0.45, n.h * 0.45, 1 );
			th.layers.set( LAYERS.TRANSPARENT );
			th.frustumCulled = false;
			this.hull.add( th );
			this.throats.push( th );

			for ( const L of this.plumeLayers ) {

				const m = new Mesh( geo.exhaust, L.mat );
				m.position.set( n.x, n.y, EXIT_Z - 0.1 );
				m.layers.set( LAYERS.TRANSPARENT );
				m.frustumCulled = false;
				m.visible = false;
				m.userData.layer = L;
				m.userData.ax = n.w / 2 * L.f;
				m.userData.ay = n.h / 2 * L.f;
				this.hull.add( m );
				this.plumes.push( m );

			}

		}

		// RCS puffs: a small additive cone per thruster, pointing along the exhaust
		this.puffMat = plumeMaterial( 'rcs puff', blackbody, { falloff: 1.2, sharp: 1.0, power: 7, temp: 10000 } );
		this.puffs = RCS_THRUSTERS.map( ( t ) => {

			const m = new Mesh( geo.plume, this.puffMat );
			m.position.copy( t.pos );
			m.quaternion.setFromUnitVectors( Z, t.dir );
			m.layers.set( LAYERS.TRANSPARENT );
			m.frustumCulled = false;
			m.visible = false;
			this.hull.add( m );
			return { mesh: m, level: 0, thruster: t };

		} );

		this.stats.buildMs = performance.now() - t0;

	}

	// an eye-frame mesh ( dash, seat, screens, Mars ): never culled, no shadow, hidden while the tide stretches the hull
	addInterior( key, mesh ) {

		mesh.name = 'ship ' + key;
		mesh.castShadow = false;
		mesh.frustumCulled = false;
		this.group.add( mesh );
		this.parts[ key ] = mesh;
		this.eyeMeshes.push( mesh );
		return mesh;

	}

	// the one model is drawn in both views; entering the cockpit builds it if it is not yet
	setView( view ) {

		this.view = view;
		if ( view === 'cockpit' ) this.build();

	}

	// point the nose at a world position (keeps the current up as close to +Y as possible)
	lookAt( target ) {

		_q.setFromRotationMatrix( new Matrix4().lookAt( this.position, target, _v.set( 0, 1, 0 ) ) );
		this.quaternion.copy( _q );

	}

	update( dt, { throttle = this.throttle, rcs = null } = {} ) {

		this.time += dt;
		this.throttle = Math.min( 1, Math.max( 0, throttle ) );
		if ( ! this.built ) return;
		const stretched = tideActive();
		for ( const m of this.eyeMeshes ) m.visible = ! stretched;
		const th = this.throttle;
		const t = this.time;

		// ---- exhaust: length and brightness follow the throttle; at idle only the throat glow and a short wisp remain
		const flick = 1 + 0.08 * Math.sin( t * 61 ) + 0.06 * Math.sin( t * 97 + 1.3 ) + 0.05 * Math.sin( t * 143 + 0.4 );
		const full = 36; // metres, about two ship lengths
		const len = ( 2.2 + ( full - 2.2 ) * Math.pow( th, 1.1 ) ) * ( 0.97 + 0.03 * Math.sin( t * 37 ) );
		const bright = 0.12 + 0.88 * Math.pow( th, 0.8 );
		for ( let i = 0; i < this.plumes.length; i ++ ) {

			const m = this.plumes[ i ], L = m.userData.layer;
			m.visible = true;
			const g = 0.8 + 0.2 * th;
			m.scale.set( m.userData.ax * g, m.userData.ay * g, len * L.lenF );
			const u = L.mat.uniforms;
			u.power.value = L.power * bright;
			u.len.value = m.scale.z;
			u.seed.value = L.seed + ( i & 1 ) * 1.7;
			u.flick.value = flick;

		}

		this.throatMat.uniforms.power.value = 0.9 + 0.7 * th;

		this.materials.nozzle.uniforms.heat.value += ( th - this.materials.nozzle.uniforms.heat.value ) * Math.min( 1, dt * 1.5 );

		// ---- RCS puffs
		for ( const p of this.puffs ) {

			let want = 0;
			if ( rcs ) {

				const T = p.thruster.torque;
				const along = ( T.x * rcs.x + T.y * rcs.y + T.z * rcs.z ) / ( T.length() + 1e-6 );
				want = along > 0.35 ? Math.min( 1, along ) : 0;

			}

			p.level = Math.max( want, p.level - dt * 7 );
			const lv = p.level;
			p.mesh.visible = lv > 0.04;
			p.mesh.scale.set( 0.07 + 0.06 * lv, 0.07 + 0.06 * lv, 0.25 + 0.9 * lv );
			this.puffMat.uniforms.len.value = 0.5;
			this.puffMat.uniforms.flick.value = 0.7 + 0.5 * lv;

		}

		// ---- running lights: red port, green starboard (tiny, short blinks, alternating), white strobe blinking twice every 2 s
		const bp = ( t % 1.4 ) < 0.22 ? 1 : 0.05, bs = ( ( t + 0.7 ) % 1.4 ) < 0.22 ? 1 : 0.05;
		const ph = t % 2;
		const strobe = ( ph < 0.07 || ( ph > 0.27 && ph < 0.34 ) ) ? 1 : 0;
		this.materials.port.emissive.setRGB( 14 * bp, 0.2 * bp, 0.07 * bp );
		this.materials.starboard.emissive.setRGB( 0.1 * bs, 11 * bs, 1.4 * bs );
		this.materials.strobe.emissive.setRGB( 60 * strobe + 0.05, 60 * strobe + 0.05, 60 * strobe + 0.06 );

	}

}
