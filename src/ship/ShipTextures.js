import { Texture } from '../engine/gpu/Texture.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { RING_P, HULL_WIDE } from './ShipGeometry.js';

// plan-view window of the top map ( x, z metres ) and the metres one repeat of the tile map covers ( 8 x 8 tiles of 0.3 m )
export const TOP_MAP = { x0: - 3.2 * HULL_WIDE, x1: 3.2 * HULL_WIDE, z0: - 9.2, z1: 9.6 };
export const TILE_METRES = 2.4;

// The hull's baked PBR maps, drawn once on the GPU by fullscreen fragment passes the first time the ship is drawn
// ( about 2 ms of GPU, no CPU pixel work ), then mipmapped.
//
//   top   1024 x 2048, plan view of the deck ( u = x, v = z, see TOP_MAP ): panel layout, quilting-free ceramic blankets,
//         seams, rivets, grime, scorch aft, scuffs.  albedo ( sRGB ) + roughness in alpha;  normal gradient ( x, z ) + AO
//   tile  1024 x 1024, a square 2.4 m patch of 0.3 m heat-shield tiles, repeating: per tile tone, gaps, bevel,
//         soot and scratches.  albedo + roughness;  normal gradient ( x, y ) + a spare channel
//
// The gradient maps store the height slope ( metres per metre ) as 0.5 + slope * GRAD in the red and green channels.

export const GRAD = 0.4;
const f = ( x ) => x.toFixed( 5 );

const ringWgsl = `
const RING_N: i32 = ${ RING_P.length };
var<private> RING: array<vec2f, ${ RING_P.length }> = array<vec2f, ${ RING_P.length }>( ${ RING_P.map( ( p ) => `vec2f( ${ f( p[ 0 ] ) }, ${ f( p[ 1 ] ) } )` ).join( ', ' ) } );
// signed distance to the hump footprint ( negative inside ), convex polygon
fn ringSd( p: vec2f ) -> f32 {
	var d = -1e9;
	for ( var i = 0; i < RING_N; i ++ ) {
		let a = RING[ i ];
		let b = RING[ ( i + 1 ) % RING_N ];
		let e = normalize( b - a );
		let n = vec2f( e.y, -e.x );
		d = max( d, dot( p - a, n ) );
	}
	return d;
}
`;

const TOP = /* wgsl */`
${ ringWgsl }
// deck half width ( the white deck edge ) by z
fn deckW( z: f32 ) -> f32 {
	return ${ HULL_WIDE.toFixed( 4 ) } * select( select( mix( 2.6, 2.35, ( z - 3.0 ) / 3.0 ), mix( 3.0, 2.6, z / 3.0 ), z < 3.0 ), 3.0, z < 0.0 );
}
struct Pan { line: f32, id: vec2f, heavy: f32, rivet: f32 }
fn panelGrid( p: vec2f ) -> Pan {
	var o: Pan;
	let hump = ringSd( p );
	// rows along z: 1.9 m on the aft deck, 0.85 m over the hump; panels staggered by row
	let rowH = select( 1.9, 0.85, hump < 0.35 );
	let row = floor( p.y / rowH );
	let colW = select( 1.25, 0.8, hump < 0.35 );
	let off = hash21( vec2f( row, 3.0 ) ) * colW;
	let cx = ( p.x + off ) / colW;
	let dz = abs( fract( p.y / rowH + 0.5 ) - 0.5 ) * rowH;
	let dx = abs( fract( cx + 0.5 ) - 0.5 ) * colW;
	let w = 0.0055;
	let aa = 0.0035;
	let lz = 1.0 - smoothstep( w - aa, w + aa, dz );
	let lx = 1.0 - smoothstep( w - aa, w + aa, dx );
	o.line = max( lz, lx );
	o.id = vec2f( floor( cx + 0.5 ), row );
	// the one transverse seam, a wider step, at z = 1.0, plus the outline of a hatch panel on the aft deck
	let hz = abs( p.y - 1.0 );
	var heavy = 1.0 - smoothstep( 0.012, 0.02, hz );
	let hx = abs( abs( p.x ) - 1.45 );
	let inHatch = step( 2.6, p.y ) * step( p.y, 5.4 );
	heavy = max( heavy, ( 1.0 - smoothstep( 0.008, 0.014, hx ) ) * inHatch * step( abs( p.x ), 1.6 ) );
	heavy = max( heavy, ( 1.0 - smoothstep( 0.008, 0.014, abs( p.y - 2.6 ) ) ) * step( abs( p.x ), 1.5 ) );
	heavy = max( heavy, ( 1.0 - smoothstep( 0.008, 0.014, abs( p.y - 5.4 ) ) ) * step( abs( p.x ), 1.5 ) );
	o.heavy = heavy * step( 0.0, hump );
	// rivets every 0.12 m along the lines
	let rv = length( vec2f( dx, dz ) - vec2f( 0.0 ) );
	let along = select( p.y, p.x, lz > 0.5 );
	let rp = abs( fract( along / 0.12 + 0.5 ) - 0.5 ) * 0.12;
	o.rivet = ( 1.0 - smoothstep( 0.003, 0.0055, length( vec2f( rp, min( dx, dz ) ) ) ) ) * 0.0 + ( 1.0 - smoothstep( 0.0022, 0.0042, length( vec2f( rp, select( dz, dx, lz > 0.5 ) ) ) ) );
	return o;
}
fn deckHeight( p: vec2f ) -> f32 {
	let g = panelGrid( p );
	let step_ = ( hash21( g.id + vec2f( 11.0, 5.0 ) ) - 0.5 ) * 0.0012;
	let fine = mx_noise_float2( p * 90.0 ) * 0.00018 + mx_noise_float2( p * 22.0 ) * 0.0004;
	return step_ - 0.0035 * g.line - 0.0065 * g.heavy + fine;
}
struct BakeOut { @location( 0 ) a: vec4f, @location( 1 ) n: vec4f }
@fragment fn fs( in: FSIn ) -> BakeOut {
	let p = vec2f( mix( ${ f( TOP_MAP.x0 ) }, ${ f( TOP_MAP.x1 ) }, in.uv.x ), mix( ${ f( TOP_MAP.z0 ) }, ${ f( TOP_MAP.z1 ) }, in.uv.y ) );
	let g = panelGrid( p );
	let n1 = mx_fractal_noise_float3( vec3f( p.x * 2.2, p.y * 0.35, 1.7 ), 4, 2.0, 0.5 );
	let n2 = mx_fractal_noise_float3( vec3f( p * 7.0, 4.1 ), 3, 2.0, 0.5 );
	let streak = mx_fractal_noise_float3( vec3f( p.x * 5.0, p.y * 0.18, 9.3 ), 3, 2.0, 0.55 );
	let fine = mx_noise_float2( p * 160.0 );
	let tone = hash21( g.id + vec2f( 2.0, 7.0 ) );
	var alb = vec3f( 0.605, 0.598, 0.575 ) * ( 0.95 + 0.1 * tone );
	// panels a touch warmer or cooler
	alb *= mix( vec3f( 1.0 ), mix( vec3f( 1.03, 1.0, 0.95 ), vec3f( 0.96, 0.99, 1.04 ), step( 0.5, hash21( g.id.yx + 13.0 ) ) ), 0.6 * step( 0.7, tone ) );
	alb *= 1.0 - 0.1 * sat( n1 * 1.4 + 0.25 ) - 0.05 * sat( n2 * 1.6 );
	// soot and scorch: heavy aft, streaked along the flow, along the deck edges
	let aft = smoothstep( 1.5, 8.6, p.y );
	alb *= 1.0 - aft * ( 0.14 + 0.22 * sat( streak * 1.6 + 0.4 ) );
	let edge = deckW( p.y ) - abs( p.x );
	alb *= 1.0 - 0.3 * exp( - max( edge, 0.0 ) / 0.22 ) * sat( n2 * 1.5 + 0.55 );
	// grime in the seams, the heavy seam darker still
	alb = mix( alb, alb * vec3f( 0.28, 0.28, 0.3 ), g.line * 0.65 );
	alb = mix( alb, alb * vec3f( 0.2, 0.2, 0.22 ), g.heavy * 0.8 );
	alb = mix( alb, vec3f( 0.32, 0.32, 0.33 ), g.rivet * 0.55 * ( 1.0 - g.heavy ) );
	// scuffs: short pale and dark strokes
	let sc = mx_noise_float3( vec3f( p.x * 34.0, p.y * 3.4, 2.2 ) );
	let sc2 = mx_noise_float3( vec3f( p.x * 4.0, p.y * 40.0, 8.8 ) );
	let scuff = smoothstep( 0.44, 0.62, sc ) + smoothstep( 0.46, 0.66, sc2 );
	alb *= 1.0 + 0.1 * scuff * ( fine * 0.5 + 0.8 ) * ( 1.0 - 0.8 * aft );
	var rough = 0.62 + 0.1 * n1 + 0.05 * fine - 0.1 * scuff * 0.5;
	rough = mix( rough, 0.9, g.line * 0.6 );
	rough = clamp( rough, 0.4, 0.92 );

	// slope of the height field
	let e = 0.012;
	let hx = ( deckHeight( p + vec2f( e, 0.0 ) ) - deckHeight( p - vec2f( e, 0.0 ) ) ) / ( 2.0 * e );
	let hz = ( deckHeight( p + vec2f( 0.0, e ) ) - deckHeight( p - vec2f( 0.0, e ) ) ) / ( 2.0 * e );
	// ambient occlusion: the canopy foot, the deck edges, the seams
	let sd = ringSd( p );
	var ao = 1.0 - 0.55 * exp( - max( sd, 0.0 ) / 0.3 ) * step( 0.0, sd );
	ao *= 1.0 - 0.25 * exp( - max( edge, 0.0 ) / 0.12 );
	ao *= 1.0 - 0.4 * g.line - 0.3 * g.heavy;
	ao *= 1.0 - 0.15 * aft * sat( streak + 0.5 );
	var o: BakeOut;
	o.a = vec4f( alb, rough );
	o.n = vec4f( clamp( 0.5 + hx * ${ GRAD.toFixed( 3 ) }, 0.0, 1.0 ), clamp( 0.5 + hz * ${ GRAD.toFixed( 3 ) }, 0.0, 1.0 ), clamp( ao, 0.0, 1.0 ), 1.0 );
	return o;
}
`;

// periodic value noise on an integer lattice of `per` cells ( the tile texture repeats )
const TILE = /* wgsl */`
fn lat( c: vec2i, per: i32 ) -> f32 {
	let w = vec2u( u32( ( ( c.x % per ) + per ) % per ), u32( ( ( c.y % per ) + per ) % per ) );
	return hashU( w.x * 7919u + 13u, w.y * 104729u + 7u );
}
fn pnoise( p: vec2f, per: i32 ) -> f32 {
	let q = p * f32( per );
	let i = vec2i( floor( q ) );
	let u = fract( q );
	let s = u * u * ( 3.0 - 2.0 * u );
	return mix( mix( lat( i, per ), lat( i + vec2i( 1, 0 ), per ), s.x ), mix( lat( i + vec2i( 0, 1 ), per ), lat( i + vec2i( 1, 1 ), per ), s.x ), s.y ) * 2.0 - 1.0;
}
fn pfbm( p: vec2f, base: i32 ) -> f32 {
	return pnoise( p, base ) * 0.5 + pnoise( p, base * 2 ) * 0.28 + pnoise( p, base * 4 ) * 0.14 + pnoise( p, base * 8 ) * 0.08;
}
// 2 x 2 smooth panels of 1.2 m per patch, a shallow groove between them
fn grooveD( uv: vec2f ) -> f32 {
	let f = fract( uv * 2.0 );
	return min( min( f.x, 1.0 - f.x ), min( f.y, 1.0 - f.y ) ) * ${ f( TILE_METRES / 2 ) };
}
fn tileHeight( uv: vec2f ) -> f32 {
	let d = grooveD( uv );
	let id = floor( uv * 2.0 );
	let crown = 0.0012 * smoothstep( 0.0, 0.25, d );
	return - 0.0035 * exp( - d * d / ( 0.011 * 0.011 ) ) + crown + pfbm( uv, 8 ) * 0.0004 + pnoise( uv, 96 ) * 0.00006;
}
struct BakeOut { @location( 0 ) a: vec4f, @location( 1 ) n: vec4f }
@fragment fn fs( in: FSIn ) -> BakeOut {
	let uv = in.uv;
	let d = grooveD( uv );
	let line = exp( - d * d / ( 0.013 * 0.013 ) );
	let n1 = pfbm( uv, 2 );
	let n2 = pfbm( uv + vec2f( 0.37, 0.11 ), 8 );
	let streak = pnoise( vec2f( uv.x, uv.y * 0.25 ), 8 );
	// matte dark ceramic: a little lighter than pure black, soft large-scale tone drift, faint soot streaks
	var alb = vec3f( 0.058, 0.058, 0.061 ) * ( 1.0 + 0.3 * n1 + 0.12 * n2 );
	alb += vec3f( 0.01 ) * sat( streak * 1.4 );
	alb = mix( alb, alb * 0.45, line );
	let sc = pnoise( vec2f( uv.x * 3.0, uv.y * 48.0 ), 3 );
	let sc2 = pnoise( vec2f( uv.x * 48.0, uv.y * 3.0 ), 3 );
	let scr = smoothstep( 0.78, 0.94, sc ) + smoothstep( 0.8, 0.95, sc2 );
	alb += vec3f( 0.02 ) * scr;
	var rough = 0.66 + 0.2 * n1 + 0.1 * n2 - 0.12 * line - 0.2 * scr;
	rough = clamp( rough, 0.38, 0.95 );
	let e = 1.0 / 1024.0;
	let hx = ( tileHeight( uv + vec2f( e, 0.0 ) ) - tileHeight( uv - vec2f( e, 0.0 ) ) ) / ( 2.0 * e * ${ f( TILE_METRES ) } );
	let hy = ( tileHeight( uv + vec2f( 0.0, e ) ) - tileHeight( uv - vec2f( 0.0, e ) ) ) / ( 2.0 * e * ${ f( TILE_METRES ) } );
	var o: BakeOut;
	o.a = vec4f( alb, rough );
	o.n = vec4f( clamp( 0.5 + hx * ${ GRAD.toFixed( 3 ) }, 0.0, 1.0 ), clamp( 0.5 + hy * ${ GRAD.toFixed( 3 ) }, 0.0, 1.0 ), 1.0 - 0.55 * line, 1.0 );
	return o;
}
`;

function bake( label, width, height, code ) {

	const alb = new Texture( { label: label + ' albedo', width, height, format: 'rgba8unorm-srgb', usage: [ 'sample', 'render' ], mips: true, sampler: 'anisoRepeat' } );
	const nrm = new Texture( { label: label + ' normal', width, height, format: 'rgba8unorm', usage: [ 'sample', 'render' ], mips: true, sampler: 'anisoRepeat' } );
	const pass = new FullscreenPass( { label: 'ship bake ' + label, code, colorFormats: [ 'rgba8unorm-srgb', 'rgba8unorm' ] } );
	pass.render( { colorViews: [ alb, nrm ], clear: [ 0, 0, 0, 0 ] } );
	generateMipmaps( alb );
	generateMipmaps( nrm );
	return { alb, nrm };

}

export function bakeShipTextures() {

	const t0 = performance.now();
	const top = bake( 'ship top', 1024, 2048, TOP );
	const tile = bake( 'ship tile', 1024, 1024, TILE );
	const bytes = ( w, h ) => Math.round( w * h * 4 * 4 / 3 );
	return {
		topAlb: top.alb, topNrm: top.nrm, tileAlb: tile.alb, tileNrm: tile.nrm,
		bytes: 2 * bytes( 1024, 2048 ) + 2 * bytes( 1024, 1024 ),
		recordMs: performance.now() - t0,
	};

}
