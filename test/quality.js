// Image quality checks, run in headless Chrome by test/run.mjs (node test/run.mjs quality). The real app runs in an iframe at
// 1280 x 720; its post chain draws into a texture that is read back, so the numbers are the final 8-bit picture.
//   1  default view: under 0.5 % of pixels at 255 in any channel, streak structure kept in the hot region
//   2  edge-on view: approaching side b / r >= 1.0, receding side <= 0.6 after the tone map
//   4  moving planet: the velocity target holds the planet's own screen motion
const checks = [];
const check = ( name, pass, detail ) => checks.push( { name, pass: !! pass, detail } );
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
	check( 'planet velocity: the velocity target carries the body motion', mag > 1e-4 && err < 0.35 * mag, `expected ${ expect.map( ( v ) => ( v * 1e3 ).toFixed( 2 ) ) } got ${ got.map( ( v ) => ( v * 1e3 ).toFixed( 2 ) ) } ( x 1e-3 uv ), error ${ ( 100 * err / Math.max( mag, 1e-9 ) ).toFixed( 0 ) } %` );
	window.__result = { checks };

} catch ( e ) {

	console.error( e && e.stack || String( e ) );
	window.__result = { checks, error: String( e && e.stack || e ) };

}
