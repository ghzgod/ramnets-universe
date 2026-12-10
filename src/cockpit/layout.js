import { Vector3 } from '../engine/index.js';

// Cockpit layout, in the ship's own space (metres, +X starboard, +Y up, forward = -Z). The pilot's eye is the
// origin of this space (COCKPIT_EYE = 0,0,0), so every number below is "relative to the eye". Dash, screens and
// lamps are placed from the approved HTML mockup (1600 x 810 view, vertical fov 80 degrees) by projecting its pixel
// boxes onto the dash face, so the 3D view at fov 80 reproduces the mockup's composition.

export const DEG = Math.PI / 180;
export const WIND_R = 3.2; // metres: the windshield sits on a sphere around the eye

// windshield opening in angle space ( yaw, elevation ) degrees, counter-clockwise: bottom left, bottom middle,
// bottom right, top right, top middle, top left; r = corner rounding in degrees
export const WINDOW = [
	{ p: [ - 48, - 12 ], r: 5 },
	{ p: [ 0, - 17 ], r: 30 },
	{ p: [ 48, - 12 ], r: 5 },
	{ p: [ 56, 33 ], r: 14 },
	{ p: [ 0, 41 ], r: 30 },
	{ p: [ - 56, 33 ], r: 14 },
];

// The view for a given aspect: 80 degrees vertical on landscape, widened on squarer portrait so the windshield keeps a
// usable width, and on a phone ( aspect <= 0.55 ) tightened to PHONE_FOV and tilted a little up, so the quilted ceiling
// and the empty lower dash drop out: the windshield and the hole fill the upper half, the screen stack the lower half.
export const PHONE_FOV = 70, PHONE_PITCH = - 11 * Math.PI / 180;
const LAND_PITCH = - 0.05; // landscape: 3 degrees down at rest

export function cockpitView( aspect ) {

	const a = Math.min( 1, aspect || 1 );
	const wide = Math.min( 105, 2 * Math.atan( Math.tan( 40 * Math.PI / 180 ) / a ) * 180 / Math.PI );
	let p = Math.min( 1, Math.max( 0, ( 0.9 - a ) / 0.35 ) );
	p = p * p * ( 3 - 2 * p );
	return { fov: wide + ( PHONE_FOV - wide ) * p, pitch: LAND_PITCH + ( PHONE_PITCH - LAND_PITCH ) * p }; 

}

// angle -> unit direction
export function dirOf( yawDeg, elevDeg, out = new Vector3() ) {

	const t = yawDeg * DEG, p = elevDeg * DEG;
	return out.set( Math.sin( t ) * Math.cos( p ), Math.sin( p ), - Math.cos( t ) * Math.cos( p ) );

}

// ---- the dash face: a plan curve, tilted toward the pilot, between the lip crest and the knees
export const LIP_Y = - 0.27;
export const FACE_TOP_Y = - 0.30;
export const FACE_TILT = 0.364; // dz per metre of drop: 20 degrees back
export const dashZ0 = ( x ) => - 0.70 + 0.16 * ( x / 1.3 ) * ( x / 1.3 );
export const dashFaceZ = ( x, y ) => dashZ0( x ) + 0.04 + ( FACE_TOP_Y - y ) * FACE_TILT;
export const dashNormal = ( x, y, out = new Vector3() ) => out.set( - 0.32 * x / 1.69, FACE_TILT, 1 ).normalize();

const MOCK_TX = 1.49, MOCK_TY = Math.tan( 40 * DEG );

// mockup pixel -> point on the dash face
export function onDash( px, py, out = new Vector3() ) {

	const dx = ( px - 800 ) / 800 * MOCK_TX, dy = ( 405 - py ) / 405 * MOCK_TY;
	let t = 1;
	for ( let i = 0; i < 12; i ++ ) t = - dashFaceZ( dx * t, dy * t );
	return out.set( dx * t, dy * t, - t );

}

// a panel quad: centre, orthonormal axes, size
function quadAt( cx, cy, wpx, aspect, lift = 0.004 ) {

	const c = onDash( cx, cy );
	const l = onDash( cx - wpx / 2, cy ), r = onDash( cx + wpx / 2, cy );
	const w = l.distanceTo( r );
	const n = dashNormal( c.x, c.y );
	const rt = new Vector3().subVectors( r, l );
	rt.addScaledVector( n, - rt.dot( n ) ).normalize();
	const up = new Vector3().crossVectors( n, rt ).normalize();
	c.addScaledVector( n, lift );
	return { center: c, right: rt, up, normal: n, w, h: w / aspect };

}

// the six screens. canvas sizes follow the screens contract; boxes are the mockup's pixel boxes.
export const CANVAS = {
	worlds: [ 1032, 480 ], nav: [ 1016, 296 ], flight: [ 616, 352 ], galaxy: [ 600, 344 ], clocks: [ 1192, 248 ], tars: [ 960, 320 ],
};

const MOCK_BOX = {
	clocks: [ 795.5, 449, 232 ],
	nav: [ 795.5, 510.5, 200 ],
	worlds: [ 786, 612, 204 ],
	flight: [ 550, 586, 122 ],
	galaxy: [ 1033, 590, 116 ],
};

// Tars: the cabin service robot, standing on the cabin floor in his bay behind the seats and facing forward toward them. Numbers are in his own frame
// ( x = right, y up from the floor, z = the way he faces ); base is the floor point under him, in ship space.
export const TARS = {
	h: 1.45,
	d: 0.30, // body depth at the hip
	halfW: 0.21, // half width at the hip: the reach box the walking prompt and the pointer use
	base: new Vector3( 1.25, - 1.21, 2.35 ), // overwritten by tarsPlace.js from the craft constants: in his bay behind the seats
	normal: new Vector3(),
	right: new Vector3(),
	headY: 1.13, headH: 0.32, // the head segment sits on a 1.5 cm neck groove
	faceZ: 0.1135, // the flat face plate of the head, in front of the head centre
	visorY: 1.30, visorW: 0.30, visorH: 0.10, // the recessed visor screen
};
TARS.normal.set( - TARS.base.x, 0, - TARS.base.z ).normalize();
TARS.right.set( TARS.normal.z, 0, - TARS.normal.x );

export function screenQuads() {

	const q = {};
	for ( const k in MOCK_BOX ) {

		const [ cx, cy, w ] = MOCK_BOX[ k ];
		q[ k ] = quadAt( cx, cy, w, CANVAS[ k ][ 0 ] / CANVAS[ k ][ 1 ] );

	}

	// Tars' visor: a 0.30 x 0.10 glass cover on the flat face plate of his head ( the head turns, the cockpit moves the quad with it )
	const c = TARS.base.clone().addScaledVector( TARS.normal, TARS.faceZ + 0.0012 );
	c.y = TARS.base.y + TARS.visorY;
	q.tars = { center: c, right: TARS.right.clone(), up: new Vector3( 0, 1, 0 ), normal: TARS.normal.clone(), w: TARS.visorW, h: TARS.visorH };
	return q;

}

// amber lamp clusters on the dash: [ mock px x0, y0, columns, rows ]
export const LAMPS = [
	{ x: 558, y: 632, cols: 3, rows: 3, seed: 1 },
	{ x: 930, y: 633, cols: 4, rows: 3, seed: 2 },
	{ x: 704, y: 548, cols: 7, rows: 1, seed: 3, pitchPx: 30.5 },
	{ x: 366, y: 534, cols: 6, rows: 1, seed: 4, pitchPx: 30 }, // glareshield row, left
	{ x: 1006, y: 541, cols: 4, rows: 1, seed: 5, pitchPx: 30 },
];
