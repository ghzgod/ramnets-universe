import { WorldsScreen } from './WorldsScreen.js';
import { NavScreen } from './NavScreen.js';
import { FlightScreen } from './FlightScreen.js';
import { GalaxyScreen } from './GalaxyScreen.js';
import { ClocksScreen } from './ClocksScreen.js';
import { MarsScreen } from './MarsScreen.js';

export { WorldsScreen, NavScreen, FlightScreen, GalaxyScreen, ClocksScreen, MarsScreen };
export { ready, loadFont, C } from './theme.js';
export { formatClock } from './ClocksScreen.js';
export { formatTide } from './FlightScreen.js';

export function createScreens() {

	return { worlds: new WorldsScreen(), nav: new NavScreen(), flight: new FlightScreen(), galaxy: new GalaxyScreen(), clocks: new ClocksScreen(), mars: new MarsScreen() };

}
