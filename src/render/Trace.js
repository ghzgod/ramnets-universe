import { ComputeKernel } from '../engine/gpu/Compute.js';
import { Texture, StorageBuffer } from '../engine/gpu/Texture.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { Readback } from '../engine/gpu/Readback.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { FrameUniforms } from '../engine/render/Frame.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { kerrModule, kerrParams } from '../physics/kerr.js';
import { toKS } from '../physics/kerrCPU.js';
import { exploreTetrad, boostTetrad } from '../flight/tetrad.js';
import { diskModule } from './disk.wgsl.js';
import { createBodiesModule, MAX_BODIES, LIGHT_COUNT, BODY_BINS, BODY_KIND } from './bodies.wgsl.js';
import { seedRotation } from './Starfield.js';

// The Kerr tracer. For every internal-resolution pixel it builds the world ray from
// frame.invViewProj (the jittered camera, reversed-Z), aberrates it for a moving observer, and
// integrates the null geodesic backwards with kerrStepRK4 until it is captured, escapes to the
// starfield, or is stopped by an opaque body. Writes
//   color     linear HDR, front to back: disk layers, bodies, the sky seen through the hole's lensing
//   depth     reversed-Z of the apparent position C + n s (s = path length to the first opaque hit or
//             the first disk crossing with opacity > 0.5), 0 for sky, shadow and wormhole views
//   velocity  uv motion of that apparent position (current uv minus previous, uv y down, history uv =
//             uv - velocity), sky keeps the rotation-only reprojection
// into the textures TemporalUpscale reads. Compute shaders can't write depth32float, so a small
// fullscreen pass copies the r32float depth into the depth32float target with frag_depth.
//
// Frames: world space is the outgoing Kerr-Schild Cartesian chart through the axis remap of
// kerrToKS / kerrFromKS (hole at the origin, M = 1, spin axis +Y). Rays and the disk are handled in
// KS, bodies in world space (the remap is a pure rotation, so both agree).
//
// Camera: ONE photon path for every mode. The pixel's world direction is split on the tetrad's world axes
// (camRight / camUp / camBack) and kerrInitPhotonTetrad turns it into the backward photon of that observer;
// gravitational shift, aberration and Doppler all come from the tetrad. Ship mode supplies the ship's tetrad
// (setCameraTetrad); explore mode uses a static observer ( ZAMO inside the ergosurface ) at the camera, boosted by
// obsBeta ( kept for tests: the observer's velocity as a fraction of c in world axes ).
// ( older note, same convention: ) obsBeta is the camera's velocity as a fraction of c in world space. The pixel direction
// n is what the moving observer sees; the static-frame direction cos( th_s ) = ( cos th_o - beta ) /
// ( 1 - beta cos th_o ) (th measured from beta). Check of the sign: at cos th_o = beta the static ray
// is perpendicular to the motion, so the observer's forward hemisphere of the static sky is squeezed
// into the cone cos th_o > beta around the heading: stars crowd ahead. The Doppler factor is
// D = 1 / ( gamma ( 1 - beta cos th_o ) ), above 1 ahead (blueshift).
//
// Disk: opacity from the advected turbulence of disk.wgsl.js, emission from Page-Thorne flux and
// temperature shifted by g = camFactor * D * kerrDiskRedshift (intensity g^4, colour of a blackbody
// at g T), composited front to back so the far side and the higher-order images show through gaps.
//
// Bodies: broad phase on the radial range, then the straight step segment against each sphere. The
// nearest opaque hit shades the surface and stops. A wormhole (kind WORMHOLE) is an Ellis throat of
// radius rho0 = radius / 3 inside an influence sphere of the full radius: a ray with impact
// parameter b < rho0 sees the destination sky (rotated by a seed-derived rotation, deflected by
// pi ( 1 - b / rho0 )), one with rho0 <= b < radius is bent toward the centre once, at its closest
// approach, by ( pi / 4 ) ( rho0 / b )^2 and keeps integrating.
//
// bodyRMin / bodyRMax already include the body radii (they bound |centre| - radius .. |centre| +
// radius over all bodies), so the broad phase is a plain overlap of the step's radial range. Inside
// it, 32 radial bins hold a 64-bit mask of the bodies whose shell touches them: a step ORs the masks
// of the bins it spans and tests only those bodies (the loop over all of them cost more than the RK4).

const TAU0 = 3;
const NO_PICK = 0xffffffff;

export class Trace {

	// color / velocity: rgba16float Textures with 'storage'; depth: depth32float Texture with 'render'
	constructor( { starfield, blackbody, color, velocity, depth } ) {

		this.starfield = starfield;
		this.cameraTetrad = null; // ship mode: set by setCameraTetrad; null = the explore camera ( static / ZAMO tetrad )
		this.color = color;
		this.velocity = velocity;
		this.depth = depth;
		this.depthStore = new Texture( { label: 'trace depth', format: 'r32float', usage: [ 'sample', 'storage' ] } );
		// body index of the nearest body each pixel's bent ray reached ( surfaces and wormhole views, lensed ones included ),
		// 0xffffffff for none ( disk, sky, shadow ): the same value picking reads, from the same frame. Sized like the other targets.
		this.hitTexture = new Texture( { label: 'trace hits', format: 'r32uint', usage: [ 'sample', 'storage' ] } );

		this.params = new UniformBlock( 'TraceParams', {
			obsBeta: [ 'vec3f', [ 0, 0, 0 ] ], // explore camera: velocity / c in world axes, boosts the default tetrad (zero in ship mode)
			camE0: [ 'vec4f', [ 1, 0, 0, 0 ] ], // camera tetrad ( t, X, Y, Z ) in the outgoing chart, filled by render()
			camE1: [ 'vec4f', [ 0, 1, 0, 0 ] ],
			camE2: [ 'vec4f', [ 0, 0, 1, 0 ] ],
			camE3: [ 'vec4f', [ 0, 0, 0, 1 ] ],
			camRight: [ 'vec4f', [ 1, 0, 0, 0 ] ], // world axes the tetrad legs follow ( right, up, back )
			camUp: [ 'vec4f', [ 0, 1, 0, 0 ] ],
			camBack: [ 'vec4f', [ 0, 0, 1, 0 ] ],
			fade: [ 'f32', 1 ], // output multiplier ( the ship's last seconds )
			maxSteps: [ 'u32', 600 ],
			quality: [ 'f32', 1 ], // scales every affine step
			diskBrightness: [ 'f32', 9 ],
			bodyCount: [ 'u32', 0 ],
			bodyRMin: [ 'f32', 0 ],
			bodyRMax: [ 'f32', 0 ],
			cursor: [ 'vec2i', [ - 1, - 1 ] ], // internal-resolution pixel whose body id is written to pickBuffer
			rEscape: [ 'f32', 400 ],
			farStep: [ 'f32', 1.2 ], // extra step growth far from the hole ( 1 + farStep at r > 30 )
			// bodies by radial shell: 32 bins over bodyRMin .. bodyRMax, each two u32 masks of the bodies touching it
			binMask: [ 'vec4u[' + BODY_BINS / 2 + ']' ],
			lightPos: [ 'vec4f[' + LIGHT_COUNT + ']' ],
			lightCol: [ 'vec4f[' + LIGHT_COUNT + ']' ],
		} );
		this.bodyBuffer = new StorageBuffer( { label: 'trace bodies', count: MAX_BODIES * 2, type: 'vec4f' } );
		// bodiesAux: four vec4f per body, [ 4 i ] the centre one frame ago, [ 4 i + 1 .. 3 ] a wormhole's sky rotation
		this.bodyAux = new StorageBuffer( { label: 'trace bodies aux', count: MAX_BODIES * 4, type: 'vec4f' } );
		this._auxData = new Float32Array( MAX_BODIES * 16 );
		this._centres = new Float32Array( MAX_BODIES * 4 ); // centres of the last write
		this._wormSeeds = []; // [ body index, 24 bit seed ] of the wormholes of the last write
		this._rotKey = '';
		this._hasCentres = false;
		this.maxStepsRest = 600; // rays are cut at this many steps while the picture is still ( TAAU converges )
		this.maxStepsMoving = 300; // ... and at this many while the camera moves
		this._lastView = null;
		this._stepsOwned = 600; // the default in the params block
		// World writes the bodies once per frame, before the trace: the write is where the previous centres are kept
		const write = this.bodyBuffer.write.bind( this.bodyBuffer );
		this.bodyBuffer.write = ( data, byteOffset = 0 ) => {

			if ( byteOffset === 0 ) this._onBodies( data );
			write( data, byteOffset );

		};

		this.pickBuffer = new StorageBuffer( { label: 'trace pick', count: 1, type: 'u32', data: new Uint32Array( [ NO_PICK ] ) } );
		this.pickReadback = new Readback( { byteLength: 4, label: 'trace pick' } );
		this._pickWaiting = [];
		this._pickInflight = [];
		this.pickReadback.onData = ( data ) => {

			const id = new Uint32Array( data )[ 0 ];
			for ( const resolve of this._pickInflight ) resolve( id === NO_PICK ? null : id );
			this._pickInflight = [];

		};

		const bodiesModule = createBodiesModule( { params: this.params, buffer: this.bodyBuffer, aux: this.bodyAux, blackbody } );

		this.kernel = new ComputeKernel( {
			label: 'trace',
			modules: [ commonModule, kerrModule, starfield.module, blackbody.module, diskModule, bodiesModule ],
			bindings: {
				trColor: { storageTexture: () => this.color },
				trDepth: { storageTexture: () => this.depthStore },
				trHit: { storageTexture: () => this.hitTexture },
				trVelocity: { storageTexture: () => this.velocity },
				trPick: { storage: this.pickBuffer, access: 'read_write' },
			},
			workgroupSize: [ 8, 8, 1 ],
			code: /* wgsl */`
const TAU0: f32 = ${ TAU0.toFixed( 1 ) };
const BODY_BINS: u32 = ${ BODY_BINS }u;
const HIT_NONE: u32 = 0u;
const HIT_SURFACE: u32 = 1u;
const HIT_PORTAL: u32 = 2u;

// uv (0..1, y down) and clip w of a homogeneous point; w <= 0 means behind the lens
fn trProject( m: mat4x4f, v: vec4f ) -> vec3f {
	let c = m * v;
	return vec3f( c.x / c.w * 0.5 + 0.5, 0.5 - c.y / c.w * 0.5, c.w );
}

// the sky seen with a total frequency factor gD: intensity gD^4 (clamped to 50), colour tinted by the
// blackbody ratio at 6500 K * gD so gD = 1 is neutral
fn trSky( dir: vec3f, gD: f32, lod: f32 ) -> vec3f {
	let boost = min( pow4( gD ), 50.0 );
	let tint = blackbodyColor( 6500.0 * gD ) / blackbodyColor( 6500.0 );
	return starsSample( dir, lod ) * ( boost * tint );
}

struct TrHit {
	t: f32, // step fraction of the nearest opaque hit or portal view, 2 = none
	id: u32,
	kind: u32,
	b: f32, // portal impact parameter
	toC: vec3f, // portal: unit vector from the closest approach to the centre
	bendAxis: vec3f, // unit axis of the strongest wormhole bend this step
	bendAngle: f32,
	ringT: f32, // step fraction of the nearest planetary ring crossing, 2 = none
	ringId: u32,
};

// the straight step w0 -> w1 (world) against the bodies in the radial bins it spans
fn trBodies( w0: vec3f, w1: vec3f, rLo: f32, rHi: f32 ) -> TrHit {
	var hit: TrHit;
	hit.t = 2.0;
	hit.id = NO_BODY;
	hit.kind = HIT_NONE;
	hit.b = 0.0;
	hit.toC = vec3f( 0.0, 1.0, 0.0 );
	hit.bendAxis = vec3f( 0.0, 1.0, 0.0 );
	hit.bendAngle = 0.0;
	hit.ringT = 2.0;
	hit.ringId = NO_BODY;
	let d = w1 - w0;
	let dd = max( dot( d, d ), 1e-12 );
	let dh = d * inverseSqrt( dd );
	let inv = 1.0 / dd;
	let invBin = f32( BODY_BINS ) / max( traceParams.bodyRMax - traceParams.bodyRMin, 1e-3 );
	let b0 = u32( clamp( floor( ( rLo - traceParams.bodyRMin ) * invBin ), 0.0, f32( BODY_BINS - 1u ) ) );
	let b1 = u32( clamp( floor( ( rHi - traceParams.bodyRMin ) * invBin ), 0.0, f32( BODY_BINS - 1u ) ) );
	var mask = vec2u( 0u );
	for ( var b = b0; b <= b1; b ++ ) {
		let e = traceParams.binMask[ b >> 1u ];
		mask |= select( e.xy, e.zw, ( b & 1u ) == 1u );
	}

	for ( var word = 0u; word < 2u; word ++ ) {
		var m = select( mask.x, mask.y, word == 1u );
		while ( m != 0u ) {
			let i = word * 32u + firstTrailingBit( m );
			m &= m - 1u;
			let cr = bodies[ 2u * i ];
			let R = cr.w;
			// closest approach first: most candidates die here. A ringed body is bounded by its ring's outer radius
			let flags = u32( bodies[ 2u * i + 1u ].w + 0.5 );
			let ringed = ( flags & 1u ) != 0u;
			let Rb = select( R, R * bodyRingOuter( flags ), ringed );
			let tc = dot( cr.xyz - w0, d ) * inv;
			let oc = cr.xyz - ( w0 + d * clamp( tc, 0.0, 1.0 ) );
			if ( dot( oc, oc ) >= Rb * Rb ) { continue; }
			let kind = u32( bodies[ 2u * i + 1u ].x + 0.5 );
			if ( kind == BODY_WORMHOLE ) {
				// the closest approach of the whole line must fall inside this step: once per ray
				if ( tc < 0.0 || tc >= 1.0 ) { continue; }
				let b = length( oc );
				let rho = R / 3.0;
				let toC = oc / max( b, 1e-4 );
				if ( b < rho ) {
					if ( tc < hit.t ) {
						hit.t = tc;
						hit.id = i;
						hit.kind = HIT_PORTAL;
						hit.b = b;
						hit.toC = toC;
					}
				} else {
					// bent once toward the centre at the closest approach; the bend fades to nothing at the influence sphere
					// so the lens has no visible outline. No glow is added: the rim is the sky's own light
					let alpha = 0.7853982 * pow2( rho / b ) * ( 1.0 - smoothstep( 0.0, 1.0, ( b - rho ) / ( R - rho ) ) );
					if ( alpha > hit.bendAngle ) {
						hit.bendAngle = alpha;
						hit.bendAxis = normalize( cross( dh, toC ) );
					}
				}
			} else {
				if ( ringed ) {
					// the ring: the equatorial plane ( the spin axis of bodyShade ) crossed inside the annulus
					let ax = bodyAxis( u32( bodies[ 2u * i + 1u ].y + 0.5 ) );
					let dn = dot( d, ax );
					if ( abs( dn ) > 1e-9 ) {
						let tr = dot( cr.xyz - w0, ax ) / dn;
						if ( tr >= 0.0 && tr <= 1.0 && tr < hit.ringT ) {
							let rr = length( w0 + d * tr - cr.xyz ) / R;
							if ( rr > bodyRingInner( flags ) && rr < bodyRingOuter( flags ) ) {
								hit.ringT = tr;
								hit.ringId = i;
							}
						}
					}
				}
				let o = w0 - cr.xyz;
				let bq = dot( o, d );
				let cq = dot( o, o ) - R * R;
				if ( cq < 0.0 ) { continue; } // the step starts inside: the camera is in the body
				let disc = bq * bq - dd * cq;
				if ( disc < 0.0 ) { continue; }
				let t = ( - bq - sqrt( disc ) ) / dd;
				if ( t < 0.0 || t > 1.0 || t >= hit.t ) { continue; }
				hit.t = t;
				hit.id = i;
				hit.kind = HIT_SURFACE;
			}
		}
	}

	return hit;
}

// What a ray with impact parameter b < rho0 sees through wormhole i: the destination's sky, deflected by the
// Ellis lens. Rays through the middle go straight on; toward the throat edge the deflection diverges (the rays
// wind round the throat), so the whole destination sky crowds into a thin rim: the Einstein-ring-like edge is
// that sky's own light. The destination is another galaxy: its seed rotation ( bodiesAux, relative to the
// current sky ), a slightly brighter and hue-tinted overall light so the lens reads from far away.
// dxPix: impact parameter change per pixel over rho0, it sets the sky mip where the sky is compressed.
fn trPortalSky( i: u32, dh: vec3f, b: f32, toC: vec3f, gD: f32, dxPix: f32 ) -> vec3f {
	let pr = bodies[ 2u * i + 1u ];
	let rho = bodies[ 2u * i ].w / 3.0;
	let x = clamp( b / rho, 0.0, 0.9995 );
	let alpha = 0.9 * ( inverseSqrt( 1.0 - x * x ) - 1.0 );
	let slope = 0.9 * x * pow( 1.0 - x * x, - 1.5 );
	var axis = cross( dh, toC );
	if ( dot( axis, axis ) < 1e-8 ) { axis = cross( dh, vec3f( 0.0, 1.0, 0.1 ) ); }
	let bent = bodyRotate( dh, normalize( axis ), alpha );
	let dir = vec3f( dot( bodiesAux[ 4u * i + 1u ].xyz, bent ), dot( bodiesAux[ 4u * i + 2u ].xyz, bent ), dot( bodiesAux[ 4u * i + 3u ].xyz, bent ) );
	// angular sweep per pixel over one texel of the sky cube ( 2048 per face, 7.9e-4 rad )
	let lod = clamp( log2( max( slope * dxPix / 7.9e-4, 1.0 ) ), 0.0, 5.0 );
	let hc = bodyHueColor( pr.z );
	let hn = hc / max( max( hc.x, hc.y ), max( hc.z, 1e-3 ) );
	let tint = mix( vec3f( 1.0 ), hn, 0.3 );
	// a faint wash of the destination's diffuse light ( its Milky Way, mip 5 ) on top of the sharp stars
	return ( trSky( dir, gD, lod ) * 2.5 + trSky( dir, gD, 5.0 ) * 12.0 + vec3f( 0.01, 0.012, 0.016 ) * min( pow4( gD ), 50.0 ) ) * tint;
}

@compute @workgroup_size( WG_X, WG_Y, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let size = textureDimensions( trColor );
	if ( gid.x >= size.x || gid.y >= size.y ) { return; }
	let px = vec2i( gid.xy );
	let uv = ( vec2f( gid.xy ) + 0.5 ) / vec2f( size );
	let nView = viewRay( uv );
	let C = frame.cameraPos;
	let nLoc = normalize( vec3f( dot( nView, traceParams.camRight.xyz ), dot( nView, traceParams.camUp.xyz ), dot( nView, traceParams.camBack.xyz ) ) );
	let P0 = kerrToKS( C );
	let gCam = kerrTetradEnergy( P0, traceParams.camE0, traceParams.camE1, traceParams.camE2, traceParams.camE3, nLoc );
	// negative energy at infinity (inside the ergosphere): the ray cannot come from the sky
	let dark = ! ( gCam > 0.0 && gCam < 1.0e4 );
	let timeM = kerrParams.timeM;
	let rHorizon = kerrParams.rHorizon;
	let rIsco = kerrParams.rIsco;
	let rCapture = 1.01 * rHorizon;
	let hasBodies = traceParams.bodyCount > 0u;
	// pixel footprint: angle per pixel, for the band limit of the disk noise and the wormhole sky mip
	let pxAng = length( viewRay( uv + vec2f( 1.0 / f32( size.x ), 0.0 ) ) - nView );

	var st = kerrInitPhotonTetrad( P0, traceParams.camE0, traceParams.camE1, traceParams.camE2, traceParams.camE3, nLoc );
	var rPrev = kerrR( P0 );
	var acc = vec3f( 0.0 );
	var T = 1.0;
	var s = 0.0; // coordinate path length so far
	var sDepth = - 1.0;
	var pickId = NO_BODY;
	var velBody = NO_BODY; // the body that set the depth ( its own motion goes into the velocity )
	var escaped = false;

	for ( var i = 0u; i < select( traceParams.maxSteps, 0u, dark ); i ++ ) {
		// far from the hole the field is weak and the step may grow: the shadow and the photon ring ( r < 12 ) keep the
		// original step, the far sky gets up to 2.2x
		let h = kerrStepSize( st.P, traceParams.quality ) * ( 1.0 + traceParams.farStep * smoothstep( 12.0, 30.0, rPrev ) );
		var nx = kerrStepRK4( st.P, st.p, 1.0, h );
		let r1 = kerrR( nx.P );
		let seg = length( nx.P - st.P );
		var stop = false;

		var hit: TrHit;
		hit.t = 2.0;
		hit.kind = HIT_NONE;
		hit.bendAngle = 0.0;
		hit.ringT = 2.0;
		hit.ringId = NO_BODY;
		let w0 = kerrFromKS( st.P );
		let w1 = kerrFromKS( nx.P );
		if ( hasBodies && max( rPrev, r1 ) >= traceParams.bodyRMin && min( rPrev, r1 ) <= traceParams.bodyRMax ) {
			hit = trBodies( w0, w1, min( rPrev, r1 ), max( rPrev, r1 ) );
		}

		// the disk plane Z = 0, unless an opaque body is in front of the crossing
		if ( ( st.P.z > 0.0 ) != ( nx.P.z > 0.0 ) ) {
			var td = st.P.z / ( st.P.z - nx.P.z );
			var Pc = mix( st.P, nx.P, td );
			// the ray curves inside a step, so the chord crossing moves with the step phase: at grazing views that showed as
			// contour lines in the disk, and as stair steps along streak edges. Where the crossing matters, intersect the plane
			// with the cubic Hermite curve through the end points and their tangents instead ( two extra derivative
			// evaluations, only at disk crossings )
			let rcl = kerrR( Pc );
			if ( rcl > 0.9 * rHorizon && rcl < 1.05 * kerrParams.rDiskOut ) {
				let m0 = kerrRHS( st.P, st.p, 1.0 ).dP * h;
				let m1 = kerrRHS( nx.P, nx.p, 1.0 ).dP * h;
				for ( var k = 0; k < 3; k ++ ) {
					let t2 = td * td;
					let z = st.P.z * ( 2.0 * t2 * td - 3.0 * t2 + 1.0 ) + m0.z * ( t2 * td - 2.0 * t2 + td ) + nx.P.z * ( 3.0 * t2 - 2.0 * t2 * td ) + m1.z * ( t2 * td - t2 );
					let dz = st.P.z * ( 6.0 * t2 - 6.0 * td ) + m0.z * ( 3.0 * t2 - 4.0 * td + 1.0 ) + nx.P.z * ( 6.0 * td - 6.0 * t2 ) + m1.z * ( 3.0 * t2 - 2.0 * td );
					if ( abs( dz ) > 1e-5 ) { td = clamp( td - z / dz, 0.0, 1.0 ); }
				}
				let t2 = td * td;
				Pc = st.P * ( 2.0 * t2 * td - 3.0 * t2 + 1.0 ) + m0 * ( t2 * td - 2.0 * t2 + td ) + nx.P * ( 3.0 * t2 - 2.0 * t2 * td ) + m1 * ( t2 * td - t2 );
			}
			let rc = kerrR( Pc );
			if ( td < hit.t && rc > rHorizon && rc < kerrParams.rDiskOut ) {
				let pc = mix( st.p, nx.p, td );
				// inside the ISCO there is only a faint plunging glow, so the photon ring and the shadow edge stay crisp.
				// No circular orbit exists there: the glow is shifted as if it moved on the ISCO orbit (the crossing
				// point scaled out along the plane to r = rIsco; in the plane r^2 + a^2 = X^2 + Y^2)
				let plunge = rc < rIsco;
				let a2 = kerrParams.spin * kerrParams.spin;
				let Po = select( Pc, Pc * sqrt( ( rIsco * rIsco + a2 ) / ( rc * rc + a2 ) ), plunge );
				let g = gCam * kerrDiskRedshift( Po, pc, 1.0 );
				let rEm = select( rc, 1.12 * rIsco, plunge );
				// footprint of the pixel on the disk in ln r: path length so far times the pixel angle, stretched at grazing incidence
				let dz = abs( ( nx.P.z - st.P.z ) / max( seg, 1e-6 ) );
				let fpl = min( pxAng * ( s + seg * td ) / ( max( dz, 0.3 ) * rc ), 0.6 );
				let dens = select( diskDensityAA( rc, atan2( Pc.y, Pc.x ), timeM, fpl ), 0.05 * smoothstep( rHorizon, rIsco, rc ), plunge );
				let flux = kerrDiskFlux( rEm ) * select( 1.0, 0.5, plunge );
				let emission = blackbodyColor( g * kerrDiskTemperature( rEm ) ) * ( traceParams.diskBrightness * flux * pow4( g ) );
				let opacity = 1.0 - exp( - dens * TAU0 );
				acc += T * opacity * emission;
				T *= 1.0 - opacity;
				if ( sDepth < 0.0 && opacity > 0.5 ) { sDepth = s + seg * td; }
				if ( T < 0.01 ) { stop = true; }
			}
		}

		// a planetary ring in front of the surface hit ( or alone ): a translucent layer
		if ( hit.ringId != NO_BODY && hit.ringT < hit.t ) {
			let rg = bodyRing( hit.ringId, mix( w0, w1, hit.ringT ), normalize( w0 - w1 ) );
			acc += T * rg.a * rg.rgb;
			T *= 1.0 - rg.a;
			if ( rg.a > 0.3 && pickId == NO_BODY ) { pickId = hit.ringId; }
			if ( rg.a > 0.5 && ( sDepth < 0.0 || ( s + seg * hit.ringT ) < sDepth ) ) { sDepth = s + seg * hit.ringT; velBody = hit.ringId; }
			if ( T < 0.01 ) { stop = true; }
		}

		if ( hit.kind == HIT_SURFACE ) {
			let cr = bodies[ 2u * hit.id ];
			let Pw = mix( w0, w1, hit.t );
			let N = normalize( Pw - cr.xyz );
			acc += T * bodyShade( hit.id, Pw, N, normalize( w0 - w1 ) );
			T = 0.0;
			if ( pickId == NO_BODY ) { pickId = hit.id; }
			if ( sDepth < 0.0 || ( s + seg * hit.t ) < sDepth ) { sDepth = s + seg * hit.t; velBody = hit.id; }
			stop = true;
		} else if ( hit.kind == HIT_PORTAL ) {
			let cw = bodies[ 2u * hit.id ];
			let dxPix = pxAng * length( cw.xyz - C ) / ( cw.w / 3.0 );
			acc += T * trPortalSky( hit.id, normalize( w1 - w0 ), hit.b, hit.toC, gCam, dxPix );
			T = 0.0;
			pickId = hit.id;
			stop = true;
		} else if ( hit.bendAngle > 0.0 ) {
			nx.p = bodyRotate( nx.p, kerrToKS( hit.bendAxis ), hit.bendAngle );
		}

		let outward = r1 > rPrev;
		s += seg;
		rPrev = r1;
		st = nx;
		if ( stop || r1 < rCapture ) { break; }
		if ( outward && r1 > traceParams.rEscape ) {
			escaped = true;
			break;
		}
	}

	if ( escaped ) {
		var dir = kerrFromKS( normalize( kerrRHS( st.P, st.p, 1.0 ).dP ) );
		// the ray left the loop at rEscape, not at infinity: the rest of the weak-field bend, ( 2 M / b ) ( 1 - x / r ) toward
		// the hole, is added here ( b the impact parameter, x the distance along the ray past the closest approach )
		let Pw = kerrFromKS( st.P );
		let xAlong = dot( Pw, dir );
		let perp = Pw - dir * xAlong;
		let bImp = max( length( perp ), 1e-3 );
		dir = normalize( dir - ( perp / bImp ) * ( 2.0 / bImp ) * max( 1.0 - xAlong / length( Pw ), 0.0 ) );
		acc += T * trSky( dir, gCam, 0.0 );
	}

	// depth and velocity: the apparent position along the pixel ray, or the sky's rotation only
	var depth = 0.0;
	var vel = vec2f( 0.0 );
	if ( sDepth >= 0.0 ) {
		let A = vec4f( C + nView * sDepth, 1.0 );
		let clip = frame.viewProj * A;
		depth = select( 0.0, clamp( clip.z / clip.w, 0.0, 1.0 ), clip.w > 1e-4 );
		// a body carries its surface point along: the same apparent point one frame ago sat one body step back
		var Ap = A;
		if ( velBody != NO_BODY ) { Ap = vec4f( A.xyz - ( bodies[ 2u * velBody ].xyz - bodiesAux[ 4u * velBody ].xyz ), 1.0 ); }
		let cur = trProject( frame.viewProjNoJitter, A );
		let prev = trProject( frame.prevViewProjNoJitter, Ap );
		vel = cur.xy - prev.xy;
		if ( prev.z <= 1e-4 || cur.z <= 1e-4 ) { vel = vec2f( 8.0 ); }
	} else {
		let cur = trProject( frame.viewProjNoJitter, vec4f( nView, 0.0 ) );
		let prev = trProject( frame.prevViewProjNoJitter, vec4f( nView, 0.0 ) );
		// behind last frame's camera (a turn of more than 90 degrees in one frame): no history
		vel = cur.xy - prev.xy;
		if ( prev.z <= 1e-4 ) { vel = vec2f( 8.0 ); }
	}

	if ( all( px == traceParams.cursor ) ) { trPick[ 0 ] = pickId; }
	textureStore( trColor, px, vec4f( max( acc, vec3f( 0.0 ) ) * traceParams.fade, 1.0 ) );
	textureStore( trDepth, px, vec4f( depth, 0.0, 0.0, 0.0 ) );
	textureStore( trVelocity, px, vec4f( vel, 0.0, 0.0 ) );
	textureStore( trHit, px, vec4u( pickId, 0u, 0u, 0u ) );
}
`,
		} );

		this.depthCopy = new FullscreenPass( {
			label: 'trace depth copy',
			colorFormats: [],
			depthFormat: 'depth32float',
			depthCompare: 'always',
			depthWrite: true,
			bindings: { trDepthSrc: { texture: () => this.depthStore } },
			code: /* wgsl */`
struct DepthOut { @builtin( frag_depth ) depth: f32 };
@fragment fn fs( in: FSIn ) -> DepthOut {
	var o: DepthOut;
	o.depth = textureLoad( trDepthSrc, vec2i( in.pos.xy ), 0 ).r;
	return o;
}
`,
		} );

	}

	// the pixel (internal resolution) whose body id the next frames write to pickBuffer
	setCursor( x, y ) {

		this.params.set( 'cursor', [ Math.floor( x ), Math.floor( y ) ] );

	}

	// Id (index into the body buffer) under the cursor pixel, or null for none: resolves a few frames
	// after the call, from the buffer the next render() records.
	pick() {

		return new Promise( ( resolve ) => this._pickWaiting.push( resolve ) );

	}

	// the camera frame for ship mode ( buildTetrad / ShipFlight output ), or null for the explore camera
	setCameraTetrad( tetrad ) {

		this.cameraTetrad = tetrad;

	}

	// upload the camera tetrad: the ship's, or for exploring a static observer ( ZAMO inside the ergosurface )
	// at the camera, boosted by obsBeta. One photon path serves both modes.
	_uploadTetrad() {

		let t = this.cameraTetrad;
		if ( ! t ) {

			const c = FrameUniforms.fields.cameraPos.value;
			t = exploreTetrad( toKS( [ c.x, c.y, c.z ] ) );
			const b = this.params.fields.obsBeta.value;
			const beta = Array.isArray( b ) || ArrayBuffer.isView( b ) ? [ b[ 0 ], b[ 1 ], b[ 2 ] ] : [ b.x, b.y, b.z ];
			t = boostTetrad( t, beta );

		}

		const P = this.params;
		P.set( 'camE0', t.e0 );
		P.set( 'camE1', t.e1 );
		P.set( 'camE2', t.e2 );
		P.set( 'camE3', t.e3 );
		P.set( 'camRight', [ ...t.basis[ 0 ], 0 ] );
		P.set( 'camUp', [ ...t.basis[ 1 ], 0 ] );
		P.set( 'camBack', [ ...t.basis[ 2 ], 0 ] );

	}

	// the body buffer is about to be overwritten with this frame's bodies ( float32 x 8 each: centre, radius, kind, seed, hue, spare ):
	// keep the centres it holds as the previous ones, and list the wormholes for the sky rotation
	_onBodies( data ) {

		const aux = this._auxData, cen = this._centres;
		this._wormSeeds.length = 0;
		for ( let i = 0; i < MAX_BODIES; i ++ ) {

			const o = i * 8;
			const x = data[ o ] || 0, y = data[ o + 1 ] || 0, z = data[ o + 2 ] || 0;
			// the first write has no past: the previous centre is the current one ( no motion )
			aux[ i * 16 ] = this._hasCentres ? cen[ i * 4 ] : x;
			aux[ i * 16 + 1 ] = this._hasCentres ? cen[ i * 4 + 1 ] : y;
			aux[ i * 16 + 2 ] = this._hasCentres ? cen[ i * 4 + 2 ] : z;
			cen[ i * 4 ] = x; cen[ i * 4 + 1 ] = y; cen[ i * 4 + 2 ] = z;
			if ( Math.round( data[ o + 4 ] ) === BODY_KIND.WORMHOLE && data[ o + 3 ] > 0 ) this._wormSeeds.push( [ i, Math.round( data[ o + 5 ] ) ] );

		}

		this._hasCentres = true;
		this._rotKey = ''; // force the rotation rows below to be rewritten with the new body order
		this.bodyAux.write( aux );

	}

	// a wormhole's sky lookup: the destination's seed rotation applied to the pixel direction, then undone by the current sky's
	// own rotation ( starsSample applies it ): C = Rcur^T Rdest, rows C[ i ][ j ] = sum_k Rcur[ k ][ i ] Rdest[ k ][ j ]
	_uploadWormholeRotations() {

		const f = this.starfield.view && this.starfield.view.fields;
		const cur = f ? [ f.row0.value, f.row1.value, f.row2.value ].map( ( v ) => [ v.x ?? v[ 0 ], v.y ?? v[ 1 ], v.z ?? v[ 2 ] ] ) : [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
		const key = cur.flat().join( ',' ) + '|' + this._wormSeeds.join( ',' );
		if ( key === this._rotKey && this._rotWritten ) return;
		this._rotKey = key;
		this._rotWritten = true;
		const aux = this._auxData;
		for ( const [ i, seed ] of this._wormSeeds ) {

			const d = seedRotation( seed );
			for ( let r = 0; r < 3; r ++ ) for ( let c = 0; c < 3; c ++ ) {

				let v = 0;
				for ( let k = 0; k < 3; k ++ ) v += cur[ k ][ r ] * d[ k ][ c ];
				aux[ i * 16 + 4 * ( r + 1 ) + c ] = v;

			}

		}

		this.bodyAux.write( aux );

	}

	// record the trace for an internal resolution of width x height (the color / velocity / depth
	// textures already have that size: SpacePost.beginFrame sized them)
	render( width, height ) {

		this.depthStore.resize( width, height );
		this.hitTexture.resize( width, height );
		this._uploadTetrad();
		this._uploadWormholeRotations();
		// a ray counts as escaped once it is outbound beyond the outermost body shell and the disk: an outbound photon past
		// 6 M cannot turn round, and the rest of its bend is added analytically in the shader
		const P = this.params, F = P.fields;
		const rOut = Math.max( kerrParams.fields.rDiskOut.value + 4, F.bodyCount.value > 0 ? F.bodyRMax.value + 2 : 0, 30 );
		P.set( 'rEscape', rOut );
		// fewer steps while the view changes ( the temporal upscale converges the missing rays at rest )
		const vp = FrameUniforms.fields.viewProjNoJitter.value.elements;
		// a slow drift ( the ship always falls ) still counts as still: under about 1e-4 relative change a frame, the
		// temporal upscale keeps up, so the full step budget is affordable
		let moving = ! this._lastView;
		if ( ! this._lastView ) this._lastView = new Float32Array( 16 );
		else for ( let k = 0; k < 16; k ++ ) if ( Math.abs( vp[ k ] - this._lastView[ k ] ) > 1e-4 * ( 1 + Math.abs( vp[ k ] ) ) ) moving = true;
		this._lastView.set( vp );
		this._stillFrames = moving ? 0 : ( this._stillFrames || 0 ) + 1;
		// ( a maxSteps set from outside, as the tests do, is left alone )
		if ( F.maxSteps.value === this._stepsOwned ) {

			this._stepsOwned = this._stillFrames > 8 ? this.maxStepsRest : this.maxStepsMoving;
			P.set( 'maxSteps', this._stepsOwned );

		}
		this.kernel.dispatch( this.kernel.groups( width, height ) );
		this.depthCopy.render( { colorViews: [], depthView: this.depth.view( { dimension: '2d', mipLevelCount: 1 } ) } );
		if ( this._pickWaiting.length && ! this._pickInflight.length && this.pickReadback.request( this.pickBuffer ) ) {

			this._pickInflight = this._pickWaiting;
			this._pickWaiting = [];

		}

	}

}
