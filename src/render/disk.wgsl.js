import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { kerrModule } from '../physics/kerr.js';

// Turbulent structure of the accretion disk: an optical-depth density field advected with the gas.
//
// The orbit is differentially rotating ( Omega = 1 / ( r^1.5 + a ) ), so a fixed pattern carried by
// the gas winds into ever tighter spirals: after a time t the shear between radii r and r + dr is
// dOmega * t, unbounded. Instead every pattern copy lives for one period P only, rotating with the gas
// during that time (bounded winding, about dOmega * P), then restarts with a fresh noise seed. Two
// copies run half a period apart and are blended with triangle weights that are zero exactly when a
// copy restarts, so the seed swap is invisible. The weights sum to 1; the blend is renormalised by
// sqrt( wA^2 + wB^2 ) so the contrast does not dip when both copies contribute.
//
// Noise coordinates: u = 6 ln r (a radial feature spans r / 6), and the azimuth on a circle of radius
// AZ in the other two axes (seam free). A unit of circle is r / AZ of arc, so AZ = 6 / 8 makes the
// features eight times longer along the orbit than across it: long arcs.

export const DISK_PERIOD = 40;

export const diskModule = new ShaderModule( {
	name: 'disk',
	deps: [ commonModule, kerrModule ],
	code: /* wgsl */`
const DISK_PERIOD: f32 = ${ DISK_PERIOD.toFixed( 1 ) };
const DISK_AZ: f32 = 0.75;

// Band-limited fractal: octave i has 6 * 2.2^i cycles per unit of ln r, so once a pixel spans more than
// about half a cycle of it the octave only aliases (the dotted, stair-stepped streak edges seen from
// above, where the ray crosses the slab at a steep angle). fpl is the pixel footprint in ln r; octaves
// fade out between 0.3 and 0.7 cycles per pixel and the loop stops at the first dead one.
fn diskFractal( p: vec3f, fpl: f32 ) -> f32 {
	var r = 0.0;
	var amp = 1.0;
	var q = p;
	var cpp = 6.0 * fpl;
	for ( var i = 0; i < 8; i ++ ) {
		let w = 1.0 - smoothstep( 0.3, 0.7, cpp );
		if ( w <= 0.0 ) { break; }
		r += amp * w * perlin3( q );
		amp *= 0.62;
		q *= 2.2;
		cpp *= 2.2;
	}
	return r;
}

// ( signed noise, copy weight ) of copy k at gas time t
fn diskPattern( lr: f32, phi: f32, r: f32, t: f32, k: u32, fpl: f32 ) -> vec2f {
	let s = t + 0.5 * DISK_PERIOD * f32( k );
	let cyc = floor( s / DISK_PERIOD );
	let tau = s - cyc * DISK_PERIOD;
	let w = 1.0 - abs( 2.0 * tau / DISK_PERIOD - 1.0 );
	// co-rotating azimuth: the pattern at tau = 0 carried round by the local orbit
	let ph = phi - tau / ( pow( r, 1.5 ) + kerrParams.spin );
	let hs = hash33( vec3f( cyc, f32( k ), 7.0 ) );
	let p = vec3f( lr * 6.0 + hs.x * 53.0, DISK_AZ * cos( ph ) + hs.y * 41.0, DISK_AZ * sin( ph ) + hs.z * 37.0 );
	return vec2f( diskFractal( p, fpl ), w );
}

// Optical-depth density 0..1 at radius r (>= rIsco) and Kerr-Schild azimuth phi, gas time t.
// Smooth in from the ISCO, faded out toward the outer edge.
fn diskDensityAA( r: f32, phi: f32, t: f32, fpl: f32 ) -> f32 {
	let lr = log( r );
	let a = diskPattern( lr, phi, r, t, 0u, fpl );
	let b = diskPattern( lr, phi, r, t, 1u, fpl );
	let n = ( a.x * a.y + b.x * b.y ) * inverseSqrt( a.y * a.y + b.y * b.y );
	// never fully clear: thin spots stay translucent, so the structure reads as streaks, not holes
	let dens = mix( 0.1, 1.0, smoothstep( - 0.5, 0.55, n * 1.2 ) );
	let env = smoothstep( kerrParams.rIsco, kerrParams.rIsco * 1.25, r )
		* ( 1.0 - smoothstep( 0.55 * kerrParams.rDiskOut, kerrParams.rDiskOut, r ) );
	return dens * env;
}

fn diskDensity( r: f32, phi: f32, t: f32 ) -> f32 {
	return diskDensityAA( r, phi, t, 0.0 );
}
`,
} );
