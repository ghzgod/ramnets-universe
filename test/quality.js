// Image quality checks, run in headless Chrome by test/run.mjs (node test/run.mjs quality). The real app runs in an iframe at
// 1280 x 720; its post chain draws into a texture that is read back, so the numbers are the final 8-bit picture.
//   1  default view: under 0.5 % of pixels at 255 in any channel, streak structure kept in the hot region
//   2  edge-on view: approaching side b / r >= 1.0, receding side <= 0.6 after the tone map
//   4  moving planet: the velocity target holds the planet's own screen motion
//   5  cockpit at dpr 2: the craft's edges are anti-aliased ( share of edge crossings with an intermediate value )
const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
const STAIR_MAX = 0.4; // px: measured 0.62 with the craft drawn into the trace's internal targets, 0.26 with the MSAA layer
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

try {

	const W = 1280, H = 720;
	const fr = document.createElement( 'iframe' );
	fr.style.cssText = `position:fixed;left:0;top:0;width:${ W }px;height:${ H }px;border:0`;
	fr.src = '/?scale=1&dpr=1&mode=explore';
	document.body.appendChild( fr );
	const win = fr.contentWindow;
	for ( let i = 0; i < 600 && ! ( win.__app && win.__app.engine.frame > 90 ); i ++ ) await wait( 100 );
	const app = win.__app;
	const { Texture } = await win.eval( "import( '/src/engine/gpu/Texture.js' )" );
	const { GPU } = await win.eval( "import( '/src/engine/gpu/GPU.js' )" );
	const { readTexture } = await win.eval( "import( '/src/engine/gpu/Readback.js' )" );
	const { fromHalfFloat } = await win.eval( "import( '/src/engine/math/DataUtils.js' )" );
	if ( app.hud ) app.hud.hidden = true;
	app.engine.stop();
	await wait( 300 );
	app.adaptive = false;
	app.setRenderScale( 1 );
	const out = new Texture( { label: 'quality out', width: W, height: H, format: app.post.outputFormat, usage: [ 'sample', 'render', 'copySrc' ] } );
	app.post.outputTexture = out;
	app.post.outputSize = { width: W, height: H };
	const bgra = app.post.outputFormat.startsWith( 'bgra' );

	const frames = async ( n ) => { for ( let i = 0; i < n; i ++ ) { app._frame( 1 / 60 ); await GPU.queue.onSubmittedWorkDone(); } };
	const shot = async () => {

		const { data } = await readTexture( out );
		const u = new Uint8Array( data );
		if ( bgra ) for ( let i = 0; i < u.length; i += 4 ) { const t = u[ i ]; u[ i ] = u[ i + 2 ]; u[ i + 2 ] = t; }
		return u;

	};

	const pose = ( pos, target ) => {

		const f = app.fly, c = f.camera.position;
		c.set( ...pos );
		const d = [ target[ 0 ] - pos[ 0 ], target[ 1 ] - pos[ 1 ], target[ 2 ] - pos[ 2 ] ], l = Math.hypot( ...d );
		f.yaw = Math.atan2( - d[ 0 ], - d[ 2 ] );
		f.pitch = Math.asin( d[ 1 ] / l );
		f.velocity.set( 0, 0, 0 );
		f.apply();

	};

	// ---- 1 default view
	await frames( 90 );
	let px = await shot();
	let n = 0, c255 = 0, white = 0, hotSum = 0, hotN = 0;
	const luma = ( i ) => 0.2126 * px[ i ] + 0.7152 * px[ i + 1 ] + 0.0722 * px[ i + 2 ];
	for ( let y = 0; y < H; y ++ ) for ( let x = 0; x < W - 1; x ++ ) {

		const i = ( y * W + x ) * 4;
		n ++;
		if ( px[ i ] === 255 || px[ i + 1 ] === 255 || px[ i + 2 ] === 255 ) c255 ++;
		if ( px[ i ] >= 240 && px[ i + 1 ] >= 240 && px[ i + 2 ] >= 240 ) white ++;
		if ( luma( i ) >= 150 ) { hotSum += Math.abs( luma( i + 4 ) - luma( i ) ); hotN ++; }

	}

	check( 'default view: pixels at 255 in any channel', c255 / n < 0.005, `${ ( 100 * c255 / n ).toFixed( 3 ) } % ( limit 0.5 )` );
	check( 'default view: washed-out pixels ( all channels >= 240 )', white / n < 0.005, `${ ( 100 * white / n ).toFixed( 3 ) } %` );
	check( 'default view: streak structure in the hot region', hotN > 500 && hotSum / hotN > 1.5, `${ hotN } hot pixels, mean horizontal luma step ${ ( hotSum / Math.max( hotN, 1 ) ).toFixed( 2 ) } ( over 1.5 )` );

	// ---- 2 edge-on hue ( interface hidden: the probe regions assume the optical centre at the frame centre, not the panel-shifted lens )
	app.ui.setHidden( true );
	pose( [ 0, 0.4, 40 ], [ 0, 0, 0 ] );
	await frames( 90 );
	px = await shot();
	const br = ( x0, y0, x1, y1 ) => { let r = 0, b = 0; for ( let y = y0; y < y1; y ++ ) for ( let x = x0; x < x1; x ++ ) { const i = ( y * W + x ) * 4; r += px[ i ]; b += px[ i + 2 ]; } return b / Math.max( r, 1 ); };
	const a = br( 545, 300, 595, 345 ), r = br( 735, 300, 785, 345 );
	check( 'edge-on: approaching side b / r', a >= 1.0, `${ a.toFixed( 3 ) } ( at least 1.0 )` );
	check( 'edge-on: receding side b / r', r <= 0.6, `${ r.toFixed( 3 ) } ( at most 0.6 )` );

	// ---- 4 planet velocity
	const planet = app.world.bodies.filter( ( b ) => b.kind === 'planet' && b.position.length() > 9 ).sort( ( p, q ) => p.position.length() - q.position.length() )[ 0 ];
	const V = planet.position.constructor;
	const o = planet.position.clone().normalize();
	const cam = planet.position.clone().addScaledVector( new V( o.z, 0, - o.x ), 7 ).add( new V( 0, 2, 0 ) );
	await frames( 5 );
	pose( cam.toArray(), planet.position.toArray() );
	await frames( 60 );
	// the app's velocity texture cannot be copied out: the tracer writes a readable twin from here on
	const vt = new Texture( { label: 'quality velocity', width: app.post._inW, height: app.post._inH, format: 'rgba16float', usage: [ 'sample', 'storage', 'copySrc' ] } );
	app.trace.velocity = vt;
	const before = planet.position.clone();
	await frames( 1 );
	const after = planet.position.clone();
	const uv = ( p ) => { const v = p.clone().project( app.camera ); return [ v.x * 0.5 + 0.5, 0.5 - v.y * 0.5 ]; };
	const u0 = uv( before ), u1 = uv( after );
	const expect = [ u1[ 0 ] - u0[ 0 ], u1[ 1 ] - u0[ 1 ] ];
	await frames( 1 );
	const { data } = await readTexture( vt );
	const hv = new Uint16Array( data );
	const ix = Math.round( u1[ 0 ] * vt.width - 0.5 ), iy = Math.round( u1[ 1 ] * vt.height - 0.5 );
	const got = [ fromHalfFloat( hv[ ( iy * vt.width + ix ) * 4 ] ), fromHalfFloat( hv[ ( iy * vt.width + ix ) * 4 + 1 ] ) ];
	const mag = Math.hypot( ...expect ), err = Math.hypot( got[ 0 ] - expect[ 0 ], got[ 1 ] - expect[ 1 ] );
	check( 'planet velocity: the velocity target carries the body motion', mag > 1e-5 && err < 0.35 * mag, `expected ${ expect.map( ( v ) => ( v * 1e3 ).toFixed( 2 ) ) } got ${ got.map( ( v ) => ( v * 1e3 ).toFixed( 2 ) ) } ( x 1e-3 uv ), error ${ ( 100 * err / Math.max( mag, 1e-9 ) ).toFixed( 0 ) } %` );

	// ---- 5 cockpit ship edges at dpr 2: the craft is anti-aliased ( drawn at output resolution, not at the trace's internal size )
	// The same frozen cockpit view is rendered with the craft and without it; the pixels that differ are the craft. Over every place
	// where that mask meets the background, with a clear contrast between the craft's inside and the background, the share of crossings
	// holding an intermediate value ( 15 - 85 % of the way from one side to the other ) measures anti-aliasing: a hard stair step has none.
	app.engine.stop();
	fr.remove();
	await wait( 300 );
	const D2 = 2;
	const fr2 = document.createElement( 'iframe' );
	fr2.style.cssText = `position:fixed;left:0;top:0;width:${ W }px;height:${ H }px;border:0`;
	fr2.src = '/?scale=0.5&dpr=2&mode=cockpit';
	document.body.appendChild( fr2 );
	const win2 = fr2.contentWindow;
	for ( let i = 0; i < 900 && ! ( win2.__app && win2.__app.engine.frame > 90 && win2.__app.cockpit ); i ++ ) await wait( 100 );
	const app2 = win2.__app;
	const T2 = ( await win2.eval( "import( '/src/engine/gpu/Texture.js' )" ) ).Texture;
	const G2 = ( await win2.eval( "import( '/src/engine/gpu/GPU.js' )" ) ).GPU;
	const read2 = ( await win2.eval( "import( '/src/engine/gpu/Readback.js' )" ) ).readTexture;
	if ( app2.hud ) app2.hud.hidden = true;
	app2.ui.setHidden( true );
	app2.engine.stop();
	await wait( 300 );
	app2.adaptive = false;
	const OW = W * D2, OH = H * D2;
	const out2 = new T2( { label: 'quality cockpit out', width: OW, height: OH, format: app2.post.outputFormat, usage: [ 'sample', 'render', 'copySrc' ] } );
	app2.post.outputTexture = out2;
	app2.post.outputSize = { width: OW, height: OH };
	const bgra2 = app2.post.outputFormat.startsWith( 'bgra' );
	// freeze the flight model at its start point so the view does not move between the two renders
	{ const F = app2.flight; F.respawn(); F.update = () => {}; app2.ship.position.set( F.positionOut[ 0 ], F.positionOut[ 1 ], F.positionOut[ 2 ] ); }
	app2.shipControl.forced = { throttle: 0, rcs: null };
	const frames2 = async ( n ) => { for ( let i = 0; i < n; i ++ ) { app2._frame( 1 / 60 ); await G2.queue.onSubmittedWorkDone(); } };
	const lumaShot = async () => {

		await frames2( 40 );
		const { data } = await read2( out2 );
		const u = new Uint8Array( data ), L = new Float32Array( OW * OH );
		for ( let i = 0, j = 0; i < u.length; i += 4, j ++ ) L[ j ] = 0.2126 * u[ i + ( bgra2 ? 2 : 0 ) ] + 0.7152 * u[ i + 1 ] + 0.0722 * u[ i + ( bgra2 ? 0 : 2 ) ];
		return L;

	};

	app2.shipRenderer.enabled = true;
	const withShip = await lumaShot();
	app2.shipRenderer.enabled = false;
	const without = await lumaShot();
	app2.shipRenderer.enabled = true;
	window.__edgeShot = { OW, OH, withShip, without };
	const mask = new Uint8Array( OW * OH );
	let mCount = 0;
	for ( let i = 0; i < mask.length; i ++ ) if ( Math.abs( withShip[ i ] - without[ i ] ) > 10 ) { mask[ i ] = 1; mCount ++; }
	let cross = 0, inter = 0;
	// stair roughness: the sub-pixel position of each near-vertical edge ( the summed coverage across it, which a blur does not move ) in
	// three neighbouring rows; a straight anti-aliased edge has second differences near 0, a stair step has them at the step height
	const rows = new Map();
	for ( let y = 4; y < OH - 4; y ++ ) for ( let x = 4; x < OW - 4; x ++ ) {

		const p = y * OW + x;
		if ( ! mask[ p ] ) continue;
		for ( const dx of [ 1, - 1 ] ) {

			const q = p + dx;
			if ( mask[ q ] ) continue;
			const a = p - 3 * dx, b = q + 3 * dx;
			if ( ! mask[ a ] || mask[ b ] ) continue;
			const la = withShip[ y * OW + x - 3 * dx ], lb = withShip[ y * OW + x + 3 * dx ];
			if ( Math.abs( la - lb ) < 30 ) continue;
			cross ++;
			const tt = ( l ) => ( l - lb ) / ( la - lb );
			const tp = tt( withShip[ p ] ), tq = tt( withShip[ q ] );
			if ( ( tp > 0.15 && tp < 0.85 ) || ( tq > 0.15 && tq < 0.85 ) ) inter ++;
			let e = 0;
			for ( let k = - 3; k <= 4; k ++ ) e += Math.min( 1, Math.max( 0, tt( withShip[ p + k * dx ] ) ) );
			const key = y * 2 + ( dx > 0 ? 0 : 1 );
			if ( ! rows.has( key ) ) rows.set( key, [] );
			rows.get( key ).push( [ x, x - 3 * dx + dx * e ] );

		}

	}

	let rough = 0, roughN = 0;
	for ( const [ key, list ] of rows ) {

		const up = rows.get( key - 2 ), dn = rows.get( key + 2 );
		if ( ! up || ! dn ) continue;
		for ( const [ x, X ] of list ) {

			const u = up.find( ( c ) => Math.abs( c[ 0 ] - x ) <= 3 ), d = dn.find( ( c ) => Math.abs( c[ 0 ] - x ) <= 3 );
			if ( ! u || ! d ) continue;
			rough += Math.abs( u[ 1 ] - 2 * X + d[ 1 ] ); roughN ++;

		}

	}

	const stair = roughN ? rough / roughN : 99;
	window.__stair = stair;
	const share = cross ? inter / cross : 0;
	window.__edgeShare = share;
	check( 'cockpit dpr 2: the craft covers a real part of the frame', mCount > OW * OH * 0.05, `${ ( 100 * mCount / ( OW * OH ) ).toFixed( 1 ) } % of ${ OW } x ${ OH }` );
	check( 'cockpit dpr 2: craft edges are anti-aliased', cross > 2000 && roughN > 500 && stair <= STAIR_MAX, `stair roughness ${ stair.toFixed( 3 ) } px over ${ roughN } near-vertical edge rows ( at most ${ STAIR_MAX } ); ${ ( 100 * share ).toFixed( 1 ) } % of ${ cross } crossings hold an intermediate value` );

	window.__result = { checks };

} catch ( e ) {

	console.error( e && e.stack || String( e ) );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
