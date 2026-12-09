// The planets' gravity as the flight integrator sees it: ShipFlight calls pull( T, P ) after every substep and applies the
// returned magnitude along `acc` as a kick ( the same place the engine force enters ). The same object answers the navigation
// questions of that moment: which body's frame the ship is in, which body is nearest, whether the ship touched a surface.
//
//   field.pull( T, Pworld )   Newtonian magnitude sum m / d^2 ( G = 1 ), the unit direction in field.acc; sets hit
//   field.hit                 index of the body whose surface the ship is inside, or -1
//   field.frame / field.near  body index of the frame the ship is in ( d < frame radius ), nearest body; -1 for none
//   field.rel                 ship position relative to the frame body ( the near body when no frame ), field.dist its length
//   field.T / field.pos       the time and world position of the last pull
//
// Bodies farther than PULL_RANGE are not summed ( the pull there is under 3e-7 ); their orbit radius is the cheap cull.
import { orbitPosition, orbitVelocity } from './bodies.js';

export const PULL_RANGE = 25;

export class PlanetField {

	constructor( model ) {

		this.bodies = model.bodies;
		this.acc = [ 0, 0, 1 ];
		this.hit = - 1;
		this.cap = Infinity;
		this.frame = - 1;
		this.near = - 1;
		this.rel = [ 0, 0, 0 ];
		this.dist = Infinity;
		this.T = 0;
		this.pos = [ 0, 0, 0 ];
		this._b = [ 0, 0, 0 ];

	}

	pull( T, P ) {

		const bodies = this.bodies, b = this._b;
		const rs = Math.hypot( P[ 0 ], P[ 1 ], P[ 2 ] );
		let ax = 0, ay = 0, az = 0, hit = - 1, frame = - 1, near = - 1, nearD = Infinity, frameK = Infinity, gap = Infinity;
		let fx = 0, fy = 0, fz = 0, nx = 0, ny = 0, nz = 0;
		for ( let i = 0; i < bodies.length; i ++ ) {

			const o = bodies[ i ];
			if ( Math.abs( rs - o.r ) > PULL_RANGE ) continue;
			orbitPosition( o.r, o.phase, o.tilt, o.omega, T, b );
			const dx = b[ 0 ] - P[ 0 ], dy = b[ 1 ] - P[ 1 ], dz = b[ 2 ] - P[ 2 ];
			const d = Math.hypot( dx, dy, dz );
			if ( d > PULL_RANGE ) continue;
			if ( d < o.radius ) hit = i;
			if ( d - o.radius < gap ) gap = d - o.radius;
			if ( d < nearD ) { nearD = d; near = i; nx = - dx; ny = - dy; nz = - dz; }
			if ( d < o.frame && d / o.frame < frameK ) { frameK = d / o.frame; frame = i; fx = - dx; fy = - dy; fz = - dz; }
			const k = o.mass / ( d * d * d ); // m / d^2 along the unit ( dx, dy, dz ) / d
			ax += dx * k; ay += dy * k; az += dz * k;

		}

		const a = Math.hypot( ax, ay, az );
		if ( a > 0 ) { this.acc[ 0 ] = ax / a; this.acc[ 1 ] = ay / a; this.acc[ 2 ] = az / a; }
		this.hit = hit;
		this.cap = Math.max( 0.02, gap ); // the largest substep that cannot carry a 0.5 c ship through a surface unseen
		this.frame = frame;
		this.near = near;
		const rel = this.rel;
		if ( frame >= 0 ) { rel[ 0 ] = fx; rel[ 1 ] = fy; rel[ 2 ] = fz; this.dist = frameK * bodies[ frame ].frame; }
		else if ( near >= 0 ) { rel[ 0 ] = nx; rel[ 1 ] = ny; rel[ 2 ] = nz; this.dist = nearD; }
		else { rel[ 0 ] = P[ 0 ]; rel[ 1 ] = P[ 1 ]; rel[ 2 ] = P[ 2 ]; this.dist = rs; }
		this.T = T;
		this.pos[ 0 ] = P[ 0 ]; this.pos[ 1 ] = P[ 1 ]; this.pos[ 2 ] = P[ 2 ];
		return a;

	}

	reason( i ) {

		return 'Crashed into ' + ( this.bodies[ i ] ? this.bodies[ i ].name : 'a planet' );

	}

	position( i, T, out ) {

		const o = this.bodies[ i ];
		return orbitPosition( o.r, o.phase, o.tilt, o.omega, T, out );

	}

	velocity( i, T, out ) {

		const o = this.bodies[ i ];
		return orbitVelocity( o.r, o.phase, o.tilt, o.omega, T, out );

	}

}
