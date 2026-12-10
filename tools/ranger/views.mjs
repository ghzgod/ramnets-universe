// Camera views of the Ranger, in the hull frame ( metres, +x starboard, +y up from the belly, forward -z, nose z = -7, tail z = +7 ).
// p = camera, look = target; quat = ship yaw, pitch, roll in degrees. Run through tools/ranger/shots.mjs.
const X = ( p, look, extra = {} ) => ( { mode: 'chase', throttle: 0, quat: [ 0, 0, 0 ], cam: { p, look, fov: 42, near: 0.0005 }, ...extra } );
const I = ( p, look, fov = 70, exposure = 2.5 ) => ( { mode: 'cockpit', throttle: 0, cam: { exposure, p, look, fov, near: 0.0002 } } );
export const VIEWS = {
	chase: { mode: 'chase', throttle: 0 },
	// the nose ( narrow end, fin tips ) is z = -7, the hatch and the two engine pockets are aft, z = +7
	ext_front_left: X( [ - 8, 3.5, - 10 ], [ 0, 0.8, - 0.5 ], { throttle: 0.6, wait: 6000 } ),
	ext_front_right: X( [ 9, 3.2, - 11 ], [ - 0.2, 0.8, 1.5 ] ),
	ext_rear_right: X( [ 9, 3.5, 12 ], [ 0, 0.8, 1 ], { throttle: 1 } ),
	ext_rear_left: X( [ - 6, 2.5, 14 ], [ 0, 0.9, 5 ], { throttle: 0.6 } ),
	ext_chase_back: X( [ 2.5, 3.2, 15 ], [ 0, 0.9, 4 ], { throttle: 0.6 } ),
	ext_top: X( [ 0, 20, 0.5 ], [ 0, 0, 0 ], { cam: { p: [ 0, 20, 0.5 ], look: [ 0, 0, 0 ], up: [ 0, 0, - 1 ], fov: 36, near: 0.05 } } ),
	ext_side: X( [ 22, 1.2, 0 ], [ 0, 1, 0 ], { cam: { p: [ 22, 1.2, 0 ], look: [ 0, 1, 0 ], fov: 34, near: 0.05 } } ),
	ext_under: X( [ 0, - 18, 2 ], [ 0, 0, 0 ], { cam: { p: [ 0, - 18, 2 ], look: [ 0, 0, 0 ], up: [ 0, 0, - 1 ], fov: 38, near: 0.05 } } ),
	ext_front: X( [ 0.5, 1.6, - 14 ], [ 0, 1, - 7 ], { cam: { p: [ 0.5, 1.6, - 14 ], look: [ 0, 1, - 7 ], fov: 45, near: 0.05 } } ),
	ext_hatch: X( [ - 3, 1.5, 11 ], [ 0, 0.9, 7 ], { throttle: 0.6 } ),
	cockpit: { mode: 'cockpit', throttle: 0.3 },
	// the pilot at rest, the ship turned so the black hole sits in the forward nose window ( a hull-frame direction from the eye to the window centre )
	int_pilot_disc: { mode: 'cockpit', throttle: 0, eval: 'const d = new V( 0.23, 0.5, - 2.1 ).normalize(); const w = new V( 0, 0, 0 ).sub( s.position ).normalize(); s.quaternion.setFromUnitVectors( d, w ); s.group.updateMatrixWorld( true );' },
	int_pilot: I( [ - 0.6, 1.36, 0.45 ], [ - 0.6, 1.36, - 3 ], 80, 2.2 ),
	int_dash: I( [ - 0.6, 1.25, 0.2 ], [ - 0.6, 0.8, - 1.5 ], 70, 2.2 ),
	int_overhead: I( [ - 0.6, 1.3, 0.3 ], [ - 0.4, 2.0, - 1.2 ], 75, 2 ),
	int_seats: I( [ 0, 1.62, - 1.0 ], [ 0, 0.9, 3.0 ], 80, 2.5 ),
	int_look_aft: I( [ 0, 1.55, - 0.8 ], [ 0, 1.1, 5.0 ], 85, 2.5 ),
	int_cabin_fore: I( [ - 0.15, 1.7, 4.4 ], [ - 0.15, 1.1, - 3 ], 85, 2.5 ),
	int_tars: I( [ - 0.2, 1.4, 1.1 ], [ 0.85, 1.0, 2.8 ], 60, 2.5 ),
	int_airlock: I( [ 0, 1.2, 3.2 ], [ 0, 0.9, 5.6 ], 80, 2.5 ),
	int_wall: I( [ 0.2, 1.1, 2.0 ], [ 2.0, 0.9, 2.0 ], 70, 2.5 ),
	int_pods: I( [ - 0.3, 1.2, 4.2 ], [ 1.8, 0.6, 2.8 ], 75, 2.5 ),
};
