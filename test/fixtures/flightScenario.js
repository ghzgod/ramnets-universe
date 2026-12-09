// A scripted flight used to pin the ship integrator: run it on a ShipFlight and compare the samples with
// nav_golden.json ( recorded from the flight model before orbital navigation existed ). Orbital navigation off must give the same numbers bit for bit.
export function runScenario( ShipFlight ) {

	const out = [];
	const ctl = { forward: [ 0, 0, - 1 ], up: [ 0, 1, 0 ], throttle: 0, afterburner: false };
	const sample = ( f ) => out.push( [ ...f.s.P, ...f.s.p, f.s.pt, f.s.t, f.s.tau, f.radiusM, f.speedC, f.dtdtau, f.state ] );

	// 1. the start orbit with burns: coast, a forward burn, a turn, reverse thrust, the afterburner
	const f = new ShipFlight();
	for ( let i = 0; i < 1500; i ++ ) {

		const a = i * 0.004;
		ctl.forward = i < 700 ? [ 0, 0, - 1 ] : [ Math.sin( a ), 0.2, - Math.cos( a ) ];
		ctl.throttle = i >= 300 && i < 420 ? 1 : i >= 700 && i < 760 ? - 1 : i >= 900 && i < 960 ? 1 : 0;
		ctl.afterburner = i >= 900 && i < 960;
		f.update( 1 / 60, ctl );
		if ( i % 50 === 0 ) sample( f );

	}

	// 2. a plunge from 6 M: the crossing, the stretch, lost
	const g = new ShipFlight();
	g.setPose( { world: [ 0, 1, 6 ], beta: 0.1, dir: [ 0, 0, - 1 ] } );
	ctl.throttle = 0;
	ctl.forward = [ 0, 0, - 1 ];
	for ( let i = 0; i < 900; i ++ ) {

		g.update( 1 / 60, ctl );
		if ( i % 30 === 0 ) sample( g );

	}

	return out;

}
