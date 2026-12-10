// The pilot's eye in the hull frame ( metres ), from the one constants file ( tools/ranger/params.py ). Kept as its own tiny
// module so the cockpit layout patch ( tarsPlace.js ) and the geometry share it without an import cycle.
import { SHIP_CONSTANTS } from './shipConstants.js';

export const SEAT_X = SHIP_CONSTANTS.SEAT.x;
export const SEAT_Y = SHIP_CONSTANTS.SEAT.y;
export const SEAT_Z = SHIP_CONSTANTS.SEAT.z;
