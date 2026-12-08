// Physics core tests, run in headless Chrome by test/run.mjs. GPU kernels are built from the same
// kerrModule the renderer uses; the CPU mirror (kerrCPU.js) and closed-form values are the references.
import { GPU } from '../src/engine/gpu/GPU.js';
import { ComputeKernel } from '../src/engine/gpu/Compute.js';
import { StorageBuffer } from '../src/engine/gpu/Texture.js';
import { UniformBlock } from '../src/engine/gpu/Uniforms.js';
import { readBuffer } from '../src/engine/gpu/Readback.js';
import '../src/engine/render/Frame.js'; // registers the frame uniform block that group 0 of every shader declares
import { kerrModule, setSpin } from '../src/physics/kerr.js';
import * as K from '../src/physics/kerrCPU.js';

const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const fmt = ( v, d = 5 ) => Number( v ).toPrecision( d );

// quality knob for the shadow bisection (1 = the renderer default)
const SHADOW_SCALE = 1;

function mulberry32( seed ) {

	return () => {

		seed = ( seed + 0x6D2B79F5 ) | 0;
		let t = Math.imul( seed ^ ( seed >>> 15 ), 1 | seed );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

// ---------------------------------------------------------------------------------- GPU kernels

const CAP = 1024;
const tp = new UniformBlock( 'TestParams', { count: [ 'u32', 0 ], steps: [ 'u32', 0 ], scale: [ 'f32', 1 ], pad: [ 'f32', 0 ] } );
const rayIn = new StorageBuffer( { label: 'rayIn', count: CAP * 8, type: 'f32' } );
const rayOut = new StorageBuffer( { label: 'rayOut', count: CAP * 8, type: 'f32' } );
const evalIn = new StorageBuffer( { label: 'evalIn', count: CAP * 8, type: 'f32' } );
const evalOut = new StorageBuffer( { label: 'evalOut', count: CAP * 8, type: 'f32' } );

// Traces camera rays: per ray in = ( P ks, n world, 0, 0 ), out = ( P, p, max relative |H|, status )
// with status 1 = captured (r < 1.01 rHorizon, frozen there), 2 = escaped (r > 200 and moving
// outward), 0 = still running when the steps ran out.
function makeRayKernel() {

	return new ComputeKernel( {
		label: 'test rays',
		modules: [ kerrModule ],
		bindings: {
			testParams: { uniform: tp },
			rayIn: { storage: rayIn, access: 'read' },
			rayOut: { storage: rayOut, access: 'read_write' },
		},
		code: /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let i = gid.x;
	if ( i >= testParams.count ) { return; }
	let o = i * 8u;
	let P0 = vec3f( rayIn[ o ], rayIn[ o + 1u ], rayIn[ o + 2u ] );
	let nW = vec3f( rayIn[ o + 3u ], rayIn[ o + 4u ], rayIn[ o + 5u ] );
	var st = kerrInitPhoton( P0, nW );
	let pt = 1.0;
	var maxH = 0.0;
	var status = 0.0;
	for ( var k = 0u; k < testParams.steps; k ++ ) {
		let h = kerrStepSize( st.P, testParams.scale );
		st = kerrStepRK4( st.P, st.p, pt, h );
		let H = kerrHamiltonian( st.P, st.p, pt );
		maxH = max( maxH, abs( H ) / ( 0.5 * ( pt * pt + dot( st.p, st.p ) ) ) );
		let r = kerrR( st.P );
		if ( r < kerrParams.rHorizon * 1.01 ) { status = 1.0; break; }
		if ( r > 200.0 && dot( st.P, kerrRHS( st.P, st.p, pt ).dP ) > 0.0 ) { status = 2.0; break; }
	}
	rayOut[ o ] = st.P.x; rayOut[ o + 1u ] = st.P.y; rayOut[ o + 2u ] = st.P.z;
	rayOut[ o + 3u ] = st.p.x; rayOut[ o + 4u ] = st.p.y; rayOut[ o + 5u ] = st.p.z;
	rayOut[ o + 6u ] = maxH;
	rayOut[ o + 7u ] = status;
}`,
	} );

}

// Evaluates single functions: per row in = ( kind, A.xyz, B.xyz, c ), out = 8 floats.
//   0 redshift( A, B, pt = 1 ): g, r       1 flux( A.x ): flux, temperature
//   2 RK4 step( A, B, h = c, pt = 1 ): P, p, H, r      3 observers( A ): static factor, clock rate, f
//   4 isco( A.x ), horizon( A.x )          5 initPhoton( A, nWorld = B ): P, p
//   6 RHS( A, B, pt = 1 ): dP, dp          7 toKS( A ), fromKS( B )
function makeEvalKernel() {

	return new ComputeKernel( {
		label: 'test eval',
		modules: [ kerrModule ],
		bindings: {
			testParams: { uniform: tp },
			evalIn: { storage: evalIn, access: 'read' },
			evalOut: { storage: evalOut, access: 'read_write' },
		},
		code: /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let i = gid.x;
	if ( i >= testParams.count ) { return; }
	let o = i * 8u;
	let kind = u32( evalIn[ o ] );
	let A = vec3f( evalIn[ o + 1u ], evalIn[ o + 2u ], evalIn[ o + 3u ] );
	let B = vec3f( evalIn[ o + 4u ], evalIn[ o + 5u ], evalIn[ o + 6u ] );
	let c = evalIn[ o + 7u ];
	var r = array<f32, 8>( 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 );
	switch ( kind ) {
		case 0u: { r[ 0 ] = kerrDiskRedshift( A, B, 1.0 ); r[ 1 ] = kerrR( A ); }
		case 1u: { r[ 0 ] = kerrDiskFlux( A.x ); r[ 1 ] = kerrDiskTemperature( A.x ); }
		case 2u: {
			let s = kerrStepRK4( A, B, 1.0, c );
			r[ 0 ] = s.P.x; r[ 1 ] = s.P.y; r[ 2 ] = s.P.z;
			r[ 3 ] = s.p.x; r[ 4 ] = s.p.y; r[ 5 ] = s.p.z;
			r[ 6 ] = kerrHamiltonian( A, B, 1.0 );
			r[ 7 ] = kerrR( A );
		}
		case 3u: { r[ 0 ] = kerrStaticFactor( A ); r[ 1 ] = kerrClockRate( A ); r[ 2 ] = kerrMetricF( A ); }
		case 4u: { r[ 0 ] = kerrIsco( A.x ); r[ 1 ] = kerrHorizon( A.x ); }
		case 5u: {
			let s = kerrInitPhoton( A, B );
			r[ 0 ] = s.P.x; r[ 1 ] = s.P.y; r[ 2 ] = s.P.z;
			r[ 3 ] = s.p.x; r[ 4 ] = s.p.y; r[ 5 ] = s.p.z;
		}
		case 6u: {
			let d = kerrRHS( A, B, 1.0 );
			r[ 0 ] = d.dP.x; r[ 1 ] = d.dP.y; r[ 2 ] = d.dP.z;
			r[ 3 ] = d.dp.x; r[ 4 ] = d.dp.y; r[ 5 ] = d.dp.z;
		}
		case 7u: {
			let k = kerrToKS( A );
			let w = kerrFromKS( B );
			r[ 0 ] = k.x; r[ 1 ] = k.y; r[ 2 ] = k.z;
			r[ 3 ] = w.x; r[ 4 ] = w.y; r[ 5 ] = w.z;
		}
		default: {}
	}
	for ( var j = 0u; j < 8u; j ++ ) { evalOut[ o + j ] = r[ j ]; }
}`,
	} );

}

let rayKernel, evalKernel;

// rays: [ { P: KS, nKS } ] -> [ { P, p, maxH, status } ]
async function trace( rays, steps, scale = 1 ) {

	const data = new Float32Array( rays.length * 8 );
	rays.forEach( ( r, i ) => {

		const nw = K.fromKS( r.nKS );
		data.set( [ ...r.P, ...nw, 0, 0 ], i * 8 );

	} );
	rayIn.write( data );
	tp.set( 'count', rays.length );
	tp.set( 'steps', steps );
	tp.set( 'scale', scale );
	rayKernel.dispatch( rayKernel.groups( rays.length ) );
	const out = new Float32Array( await readBuffer( rayOut, rays.length * 32 ) );
	return rays.map( ( _, i ) => ( {
		P: [ out[ i * 8 ], out[ i * 8 + 1 ], out[ i * 8 + 2 ] ],
		p: [ out[ i * 8 + 3 ], out[ i * 8 + 4 ], out[ i * 8 + 5 ] ],
		maxH: out[ i * 8 + 6 ],
		status: out[ i * 8 + 7 ],
	} ) );

}

// rows: [ [ kind, ax, ay, az, bx, by, bz, c ] ] -> Float32Array( rows * 8 )
async function evaluate( rows ) {

	const data = new Float32Array( rows.length * 8 );
	rows.forEach( ( r, i ) => data.set( r, i * 8 ) );
	evalIn.write( data );
	tp.set( 'count', rows.length );
	evalKernel.dispatch( evalKernel.groups( rows.length ) );
	return new Float32Array( await readBuffer( evalOut, rows.length * 32 ) );

}

const norm = ( v ) => Math.hypot( ...v );
const relErr = ( a, b ) => norm( a.map( ( x, i ) => x - b[ i ] ) ) / Math.max( norm( b ), 1e-12 );

// ---------------------------------------------------------------------------------- checks

// 1. null condition along rays from a camera at r = 30
async function checkNull() {

	const parts = [];
	let worst = 0;
	for ( const a of [ 0, 0.94 ] ) {

		setSpin( a );
		const rays = [];
		for ( let i = 0; i < 64; i ++ ) {

			const b = 2 + 10 * i / 63;
			const th = 1.05;
			const Phat = [ Math.sin( th ), 0, Math.cos( th ) ];
			const e1 = [ 0, 1, 0 ], e2 = [ Math.cos( th ), 0, - Math.sin( th ) ];
			const psi = 2.399963 * i;
			const ep = e1.map( ( v, j ) => Math.cos( psi ) * v + Math.sin( psi ) * e2[ j ] );
			const al = Math.asin( b / 30 );
			rays.push( { P: Phat.map( ( v ) => 30 * v ), nKS: Phat.map( ( v, j ) => - v * Math.cos( al ) + ep[ j ] * Math.sin( al ) ) } );

		}

		const out = await trace( rays, 300, 1 );
		const maxH = Math.max( ...out.map( ( o ) => o.maxH ) );
		const finite = out.every( ( o ) => Number.isFinite( o.maxH ) );
		const cap = out.filter( ( o ) => o.status === 1 ).length;
		const esc = out.filter( ( o ) => o.status === 2 ).length;
		parts.push( `a=${ a }: max rel |H| ${ maxH.toExponential( 2 ) } (${ cap } captured, ${ esc } escaped, ${ 64 - cap - esc } running)` );
		worst = finite ? Math.max( worst, maxH ) : Infinity;

	}

	check( 'null condition', worst < 1e-3, parts.join( '; ' ) + ' (captured rays frozen at 1.01 rHorizon)' );

}

// Critical equatorial impact parameters, Bardeen 1973 ("Timelike and null geodesics in the Kerr
// metric", Les Houches): the photon orbit at radius r has
//   xi = L / E = -( r^3 - 3 r^2 + a^2 r + a^2 ) / ( a ( r - 1 ) )   (M = 1)
// and for an equatorial observer the shadow edge on the axis is the eta = 0 orbit, with radii
//   r_ph = 2 ( 1 + cos( 2/3 acos( -+ a ) ) )   (upper sign: prograde, xi > 0).
function bardeenXi( a ) {

	const xi = ( r ) => - ( r ** 3 - 3 * r * r + a * a * r + a * a ) / ( a * ( r - 1 ) );
	return {
		pro: xi( 2 * ( 1 + Math.cos( 2 / 3 * Math.acos( - a ) ) ) ),
		retro: xi( 2 * ( 1 + Math.cos( 2 / 3 * Math.acos( a ) ) ) ),
	};

}

// Bisect the capture boundary of equatorial rays from X = 1000 aimed along -X with offset Y.
// side -1: Y < 0 (xi > 0, prograde); +1: Y > 0 (retrograde). Each round classifies 513 offsets and
// narrows to the captured / escaped pair. Returns the real-photon xi = -( X pY - Y pX ) of the
// boundary ray (L / E, conserved exactly), taken from the CPU initial momentum.
async function shadowEdge( a, side ) {

	setSpin( a );
	let lo = 0, hi = side * 12;
	let anomalies = 0, unresolved = 0;
	for ( let round = 0; round < 3; round ++ ) {

		const N = 513;
		const ys = Array.from( { length: N }, ( _, k ) => lo + ( hi - lo ) * k / ( N - 1 ) );
		const out = await trace( ys.map( ( y ) => ( { P: [ 1000, y, 0 ], nKS: [ - 1, 0, 0 ] } ) ), 4000, SHADOW_SCALE );
		const captured = out.map( ( o ) => o.status !== 2 );
		unresolved += out.filter( ( o ) => o.status === 0 ).length;
		let first = captured.indexOf( false );
		if ( first < 1 ) first = first === 0 ? 1 : N - 1;
		for ( let k = first; k < N; k ++ ) if ( captured[ k ] ) anomalies ++;
		hi = ys[ first ];
		lo = ys[ first - 1 ];

	}

	const y = 0.5 * ( lo + hi );
	K.setSpinCPU( a );
	const s = K.initPhoton( [ 1000, y, 0 ], K.fromKS( [ - 1, 0, 0 ] ) );
	return { xi: - ( 1000 * s.p[ 1 ] - y * s.p[ 0 ] ), y, anomalies, unresolved };

}

async function checkShadows() {

	const s0 = await shadowEdge( 0, - 1 );
	const s0b = await shadowEdge( 0, 1 );
	const target = 3 * Math.sqrt( 3 );
	const e0 = Math.max( Math.abs( Math.abs( s0.xi ) - target ), Math.abs( Math.abs( s0b.xi ) - target ) );
	check( 'Schwarzschild shadow', e0 < 0.02, `b = ${ fmt( Math.abs( s0.xi ), 5 ) } / ${ fmt( Math.abs( s0b.xi ), 5 ) } vs 3 sqrt 3 = ${ fmt( target, 5 ) } (err ${ fmt( e0, 2 ) }, step scale ${ SHADOW_SCALE }, non-monotone ${ s0.anomalies + s0b.anomalies }, unresolved ${ s0.unresolved + s0b.unresolved })` );

	// the exact formula against its a -> 0 limit
	const small = bardeenXi( 1e-3 );
	const limErr = Math.max( Math.abs( small.pro - target ), Math.abs( small.retro + target ) );
	check( 'Bardeen formula, a -> 0 limit', limErr < 0.01, `xi(a = 1e-3) = ${ fmt( small.pro ) } / ${ fmt( small.retro ) } vs +-${ fmt( target ) }` );

	const a = 0.94;
	const ex = bardeenXi( a );
	const sp = await shadowEdge( a, - 1 );
	const sr = await shadowEdge( a, 1 );
	const ep = Math.abs( sp.xi - ex.pro ), er = Math.abs( sr.xi - ex.retro );
	check( 'Kerr shadow a = 0.94', ep < 0.03 && er < 0.03, `prograde ${ fmt( sp.xi ) } vs ${ fmt( ex.pro ) } (err ${ fmt( ep, 2 ) }), retrograde ${ fmt( sr.xi ) } vs ${ fmt( ex.retro ) } (err ${ fmt( er, 2 ) }), step scale ${ SHADOW_SCALE }, non-monotone ${ sp.anomalies + sr.anomalies }, unresolved ${ sp.unresolved + sr.unresolved }` );

}

// 4. ISCO and horizon, CPU and GPU
async function checkIsco() {

	const as = [ 0, 0.998, 0.94 ];
	const gpu = await evaluate( as.map( ( a ) => [ 4, a, 0, 0, 0, 0, 0, 0 ] ) );
	const cI0 = K.isco( 0 ), cI998 = K.isco( 0.998 ), cH = K.horizon( 0.94 );
	const gI0 = gpu[ 0 ], gI998 = gpu[ 8 ], gH = gpu[ 8 * 2 + 1 ];
	const ok = Math.abs( cI0 - 6 ) < 1e-9 && Math.abs( cI998 - 1.2370 ) < 0.001 && Math.abs( cH - 1.3412 ) < 0.001
		&& Math.abs( gI0 - 6 ) < 1e-3 && Math.abs( gI998 - 1.2370 ) < 0.001 && Math.abs( gH - 1.3412 ) < 0.001;
	check( 'ISCO and horizon', ok, `isco(0) cpu ${ fmt( cI0 ) } gpu ${ fmt( gI0 ) }; isco(0.998) cpu ${ fmt( cI998 ) } gpu ${ fmt( gI998 ) } (1.2370); horizon(0.94) cpu ${ fmt( cH ) } gpu ${ fmt( gH ) } (1.3412)` );

}

// 5. disk redshift at a = 0
async function checkRedshift() {

	setSpin( 0 );
	K.setSpinCPU( 0 );
	const r = 10;
	const ut = 1 / Math.sqrt( 1 - 3 / r ), omega = Math.pow( r, - 1.5 );
	// real photon travels along +X to a distant edge-on observer, so the traced (flipped) one starts along -X
	const nX = K.fromKS( [ - 1, 0, 0 ] ), nZ = K.fromKS( [ 0, 0, - 1 ] );
	const cases = [
		{ P: [ r, 0, 0 ], n: nX, label: 'transverse (radial photon)' },
		{ P: [ r, 0, 0 ], n: nZ, label: 'transverse (polar photon)' },
		{ P: [ 0, r, 0 ], n: nX, label: 'receding side' },
		{ P: [ 0, - r, 0 ], n: nX, label: 'approaching side' },
	];
	const rows = cases.map( ( c ) => {

		const s = K.initPhoton( c.P, c.n );
		c.p = s.p;
		return [ 0, ...c.P, ...s.p, 0 ];

	} );
	const gpu = await evaluate( rows );
	const g = cases.map( ( _, i ) => gpu[ i * 8 ] );
	const expect = cases.map( ( c ) => 1 / ( ut * ( 1 + omega * ( - c.P[ 1 ] * c.p[ 0 ] + c.P[ 0 ] * c.p[ 1 ] ) ) ) );
	const cpu = cases.map( ( c ) => K.diskRedshift( c.P, c.p, 1 ) );
	const tr = Math.sqrt( 1 - 3 / r );
	const ok = Math.abs( g[ 0 ] - tr ) < 1e-3 && Math.abs( g[ 1 ] - tr ) < 1e-3 && g[ 3 ] > 1 && g[ 2 ] < 1
		&& g.every( ( v, i ) => Math.abs( v - expect[ i ] ) < 1e-3 && Math.abs( cpu[ i ] - expect[ i ] ) < 1e-9 );
	check( 'disk redshift', ok, `sqrt(1-3/r) = ${ fmt( tr ) }; gpu transverse ${ fmt( g[ 0 ] ) } / ${ fmt( g[ 1 ] ) }; approaching ${ fmt( g[ 3 ] ) } (> 1), receding ${ fmt( g[ 2 ] ) } (< 1); closed form ${ fmt( expect[ 3 ] ) } / ${ fmt( expect[ 2 ] ) }` );

}

// 6. GPU vs CPU, plus CPU self-consistency of the dual-number flow
async function checkGpuVsCpu() {

	const a = 0.94;
	setSpin( a );
	K.setSpinCPU( a );
	const rnd = mulberry32( 12345 );
	const states = [];
	for ( let i = 0; i < 32; i ++ ) {

		const d = [ rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 ];
		const dl = norm( d );
		const rad = 2.5 + 37 * rnd();
		const P = d.map( ( v ) => v / dl * rad );
		const q = [ rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 ];
		const ql = norm( q );
		const mag = 0.5 + rnd();
		states.push( { P, p: q.map( ( v ) => v / ql * mag ), h: K.stepSize( P ) } );

	}

	const gpuStep = await evaluate( states.map( ( s ) => [ 2, ...s.P, ...s.p, s.h ] ) );
	const gpuRhs = await evaluate( states.map( ( s ) => [ 6, ...s.P, ...s.p, 0 ] ) );
	let eP = 0, ep = 0, eR = 0;
	states.forEach( ( s, i ) => {

		const c = K.stepRK4( s.P, s.p, 1, s.h );
		eP = Math.max( eP, relErr( [ ...gpuStep.subarray( i * 8, i * 8 + 3 ) ], c.P ) );
		ep = Math.max( ep, relErr( [ ...gpuStep.subarray( i * 8 + 3, i * 8 + 6 ) ], c.p ) );
		const d = K.rhs( s.P, s.p, 1 );
		eR = Math.max( eR, relErr( [ ...gpuRhs.subarray( i * 8, i * 8 + 3 ) ], d.dP ), relErr( [ ...gpuRhs.subarray( i * 8 + 3, i * 8 + 6 ) ], d.dp ) );

	} );

	// initial photon momentum and the frame helpers
	const cams = states.slice( 0, 16 ).map( ( s ) => ( { P: s.P, n: s.p } ) );
	const gpuInit = await evaluate( cams.map( ( c ) => [ 5, ...c.P, ...c.n, 0 ] ) );
	let eI = 0;
	cams.forEach( ( c, i ) => {

		eI = Math.max( eI, relErr( [ ...gpuInit.subarray( i * 8 + 3, i * 8 + 6 ) ], K.initPhoton( c.P, c.n ).p ) );

	} );
	const gpuFrame = await evaluate( cams.map( ( c ) => [ 7, ...c.P, ...c.n, 0 ] ) );
	let eF = 0;
	cams.forEach( ( c, i ) => {

		eF = Math.max( eF, relErr( [ ...gpuFrame.subarray( i * 8, i * 8 + 3 ) ], K.toKS( c.P ) ), relErr( [ ...gpuFrame.subarray( i * 8 + 3, i * 8 + 6 ) ], K.fromKS( c.n ) ) );

	} );

	check( 'GPU vs CPU', Math.max( eP, ep, eR, eI, eF ) < 1e-4, `32 RK4 steps: max rel err P ${ eP.toExponential( 2 ) }, p ${ ep.toExponential( 2 ) }; RHS ${ eR.toExponential( 2 ) }; initPhoton ${ eI.toExponential( 2 ) }; toKS/fromKS ${ eF.toExponential( 2 ) }` );

	// CPU: dual gradient vs central difference, H vs explicit inverse metric, g g^-1 = 1
	let eG = 0, eH = 0, eM = 0;
	for ( const s of states ) {

		const par = K.cpuParams;
		const d = K.rhs( s.P, s.p, 1 );
		const fd = [ 0, 1, 2 ].map( ( i ) => {

			const e = 1e-5 * Math.max( 1, Math.abs( s.P[ i ] ) );
			const Pp = [ ...s.P ], Pm = [ ...s.P ];
			Pp[ i ] += e;
			Pm[ i ] -= e;
			return - ( K.hamiltonian( Pp, s.p, 1, par ) - K.hamiltonian( Pm, s.p, 1, par ) ) / ( 2 * e );

		} );
		eG = Math.max( eG, relErr( d.dp, fd ) );
		const gi = K.inverseMetric( s.P ), p4 = [ 1, ...s.p ];
		let H = 0;
		for ( let i = 0; i < 4; i ++ ) for ( let j = 0; j < 4; j ++ ) H += 0.5 * gi[ i ][ j ] * p4[ i ] * p4[ j ];
		eH = Math.max( eH, Math.abs( H - K.hamiltonian( s.P, s.p, 1 ) ) / Math.max( Math.abs( H ), 1 ) );
		const g = K.metric( s.P );
		for ( let i = 0; i < 4; i ++ ) for ( let j = 0; j < 4; j ++ ) {

			let sum = 0;
			for ( let k = 0; k < 4; k ++ ) sum += g[ i ][ k ] * gi[ k ][ j ];
			eM = Math.max( eM, Math.abs( sum - ( i === j ? 1 : 0 ) ) );

		}

	}

	check( 'CPU consistency', eG < 1e-6 && eH < 1e-10 && eM < 1e-10, `dual gradient vs finite difference ${ eG.toExponential( 2 ) }; H vs g^-1 p p ${ eH.toExponential( 2 ) }; g g^-1 - 1 ${ eM.toExponential( 2 ) }` );

}

// 7. ship (CPU)
function checkShip() {

	// 7a: coasting circular orbit
	const a = 0.94;
	K.setSpinCPU( a );
	const sp = K.shipParams;
	const s = K.circularOrbitState( 10, a, 0 );
	const h0 = K.hamiltonian( s.P, s.p, s.pt, sp );
	const omega = 1 / ( Math.pow( 10, 1.5 ) + a );
	const ut = K.shipTimeRate( s.P, s.p, s.pt );
	const tauOrbit = 2 * Math.PI / ( omega * ut );
	const steps = Math.ceil( 10 * tauOrbit / 0.05 );
	let dev = 0;
	for ( let i = 0; i < steps; i ++ ) {

		K.shipStep( s, [ 0, 0, 0 ], 0.05 );
		dev = Math.max( dev, Math.abs( K.radius( s.P ) - 10 ) / 10 );

	}

	const hEnd = K.hamiltonian( s.P, s.p, s.pt, sp );
	check( 'ship: circular orbit', Math.abs( h0 + 0.5 ) < 1e-9 && dev < 0.01, `H + 1/2 at start ${ ( h0 + 0.5 ).toExponential( 1 ) }, end ${ ( hEnd + 0.5 ).toExponential( 1 ) }; 10 orbits (tau ${ fmt( 10 * tauOrbit, 6 ) }, ${ steps } steps, h = 0.05): max |r - 10| / 10 = ${ dev.toExponential( 2 ) }; t/tau ${ fmt( s.t / s.tau, 5 ) } vs u^t ${ fmt( ut, 5 ) }` );

	// 7b: dropped from rest at r = 20
	const par = sp;
	const rho = Math.sqrt( 400 + a * a );
	const d = K.staticState( [ rho, 0, 0 ] );
	let n = 0;
	while ( K.radius( d.P ) >= par.rHorizon && n < 20000 ) {

		K.shipStep( d, [ 0, 0, 0 ], 0.05 );
		n ++;

	}

	check( 'ship: infall from rest', K.radius( d.P ) < par.rHorizon, `r = 20 -> ${ fmt( K.radius( d.P ), 4 ) } < rHorizon ${ fmt( par.rHorizon, 4 ) } after tau = ${ fmt( d.tau, 5 ) } (${ n } steps), t = ${ fmt( d.t, 5 ) }, H + 1/2 = ${ ( K.hamiltonian( d.P, d.p, d.pt, sp ) + 0.5 ).toExponential( 1 ) }` );

	// 7c: inside the horizon with full outward thrust. The ship starts with zero spatial covariant
	// momentum (future-directed, ingoing). r must fall until the inner horizon, where r may legitimately
	// turn around, so the run stops there (or after 50 M, or at a non-finite state).
	const r0 = 0.9 * par.rHorizon;
	const w = { P: [ Math.sqrt( r0 * r0 + a * a ), 0, 0 ], p: [ 0, 0, 0 ], pt: 0, tau: 0, t: 0 };
	w.pt = K.solvePt( w.P, w.p );
	const rMinus = 1 - Math.sqrt( 1 - a * a );
	let rPrev = K.radius( w.P ), rises = 0, k = 0;
	for ( ; k < 1000; k ++ ) {

		const out = K.fromKS( w.P );
		const ol = norm( out );
		K.shipStep( w, out.map( ( v ) => 0.5 * v / ol ), 0.05 );
		const r = K.radius( w.P );
		if ( ! Number.isFinite( r ) ) break;
		if ( r >= rPrev ) rises ++;
		rPrev = r;
		if ( r <= rMinus ) break;

	}

	check( 'ship: thrust inside horizon', rises === 0 && rPrev < r0, `r ${ fmt( r0, 4 ) } -> ${ fmt( rPrev, 4 ) } over tau = ${ fmt( w.tau, 4 ) } (${ k } steps, stopped at the inner horizon ${ fmt( rMinus, 4 ) } or 50 M), steps with r not decreasing: ${ rises }` );

}

// 8. flux
async function checkFlux() {

	const parts = [];
	let ok = true;
	for ( const a of [ 0, 0.5, 0.94, 0.998 ] ) {

		const par = setSpin( a );
		K.setSpinCPU( a );
		let peak = 0, peakR = 0;
		const N = 20000;
		for ( let i = 0; i <= N; i ++ ) {

			const r = par.rIsco + ( par.rDiskOut - par.rIsco ) * i / N;
			const f = K.diskFlux( r );
			if ( f > peak ) {

				peak = f;
				peakR = r;

			}

		}

		const below = [ 0.5 * par.rIsco, 0.9 * par.rIsco, par.rIsco * 0.999 ];
		const radii = [ ...below, par.rIsco, 1.05 * par.rIsco, 1.5 * par.rIsco, 3 * par.rIsco, par.rDiskOut ];
		const gpu = await evaluate( radii.map( ( r ) => [ 1, r, 0, 0, 0, 0, 0, 0 ] ) );
		let eG = 0;
		radii.forEach( ( r, i ) => {

			eG = Math.max( eG, Math.abs( gpu[ i * 8 ] - K.diskFlux( r ) ) );

		} );
		const zeroBelow = below.every( ( r, i ) => K.diskFlux( r ) === 0 && gpu[ i * 8 ] === 0 );
		const tmax = K.diskTemperature( peakR );
		const good = Math.abs( peak - 1 ) < 0.01 && zeroBelow && eG < 2e-3 && Math.abs( tmax - 9000 ) < 10;
		ok = ok && good;
		parts.push( `a=${ a }: peak ${ fmt( peak, 5 ) } at r = ${ fmt( peakR, 4 ) }, T ${ fmt( tmax, 5 ) } K, zero below ISCO ${ zeroBelow }, gpu-cpu max abs ${ eG.toExponential( 1 ) }` );

	}

	check( 'disk flux', ok, parts.join( '; ' ) );

}

// ---------------------------------------------------------------------------------- main

try {

	await GPU.init( { canvas: document.createElement( 'canvas' ) } );
	rayKernel = makeRayKernel();
	evalKernel = makeEvalKernel();
	await checkNull();
	await checkShadows();
	await checkIsco();
	await checkRedshift();
	await checkGpuVsCpu();
	checkShip();
	await checkFlux();
	window.__result = { checks };

} catch ( e ) {

	console.error( e && e.stack || String( e ) );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
