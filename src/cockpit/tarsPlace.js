import { TARS } from './layout.js';
import { SEAT_X, SEAT_Y, SEAT_Z } from '../ship/seat.js';
import { SHIP_CONSTANTS } from '../ship/shipConstants.js';

// Where Tars stands, in the eye frame: on the floor of his bay ( tools/ranger/params.py TARS_BAY: 0.95 m wide, 0.3 m deep, 1.9 m clear ),
// in the aisle about 2.35 m behind the pilot and a little to starboard, facing forward toward the seats, as tall as his model ( four equal bars, 1.83 m tall, 0.91 m wide, 0.23 m deep ).
// Imported before anything bakes the TARS numbers into a shader.
const HULL = { x: SHIP_CONSTANTS.TARS.x, y: SHIP_CONSTANTS.WALK.floor, z: SHIP_CONSTANTS.TARS.z };
TARS.base.set( HULL.x - SEAT_X, HULL.y - SEAT_Y, HULL.z - SEAT_Z );
TARS.normal.set( 0, 0, - 1 );
TARS.right.set( TARS.normal.z, 0, - TARS.normal.x );
TARS.h = 1.83;
TARS.d = 0.23;
TARS.halfW = 0.455;
TARS.visorY = 1.72; // the display window of the model: 0.3 x 0.1 m high on the two inner bars
TARS.faceZ = 0.115;
