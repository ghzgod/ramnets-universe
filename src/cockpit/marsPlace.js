import { MARS } from './layout.js';
import { SEAT_X, SEAT_Y, SEAT_Z } from '../ship/seat.js';

// Where Mars stands, in the eye frame. The layout puts him 2 m ahead of and 2 m to the right of the pilot on a floor 1.66 m
// below the eye, which in the single-model hull is outside the dome. He stands instead on the mid-cabin floor, against the
// aisle beside the starboard bench, facing the aisle, 1.8 m tall ( the cabin is 2 m from the floor to the crown ).
// Imported before anything bakes the MARS numbers into a shader.
const HULL = { x: 0.95, y: - 0.75, z: - 0.8 };
MARS.h = 1.8;
MARS.base.set( HULL.x - SEAT_X, HULL.y - SEAT_Y, HULL.z - SEAT_Z );
MARS.normal.set( - 1, 0, 0 );
MARS.right.set( MARS.normal.z, 0, - MARS.normal.x );
