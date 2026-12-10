import { WorldsScreen } from './WorldsScreen.js';
import { NavScreen } from './NavScreen.js';
import { FlightScreen } from './FlightScreen.js';
import { GalaxyScreen } from './GalaxyScreen.js';
import { ClocksScreen } from './ClocksScreen.js';
import { TarsScreen } from './TarsScreen.js';

export { WorldsScreen, NavScreen, FlightScreen, GalaxyScreen, ClocksScreen, TarsScreen };
export { ready, loadFont, C } from './theme.js';
export { formatClock } from './ClocksScreen.js';
export { formatTide } from './FlightScreen.js';

export function createScreens( { dpr = 1 } = {} ) {

	const s = { worlds: new WorldsScreen(), nav: new NavScreen(), flight: new FlightScreen(), galaxy: new GalaxyScreen(), clocks: new ClocksScreen(), tars: new TarsScreen() };
	if ( dpr !== 1 ) for ( const k of Object.keys( s ) ) s[ k ].setDpr( dpr );
	return s;

}
