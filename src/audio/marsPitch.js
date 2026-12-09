// Pitch shaper for Mars' voice: pulls the F0 of a speech buffer toward a flatter, lower robot contour (TD-PSOLA, plain JS,
// no dependencies, runs in the voice worker on the 24 kHz buffer). Duration is preserved.
//   k       0..1+  scale of the deviation from the utterance median ( 1 = untouched, below 1 = flatter )
//   shift   semitones added to the median
//   fall    semitones the pitch drops over the last fallMs of voiced speech ( end of phrase fall )
//   smooth  ms of smoothing on the contour deviation ( less roughness )
const FMIN = 60, FMAX = 320;

function f0Track( x, sr ) {

	// 8 kHz copy ( box average ) for the period search; refined at full rate afterwards
	const d = Math.max( 1, Math.round( sr / 8000 ) ), rs = sr / d, n8 = Math.floor( x.length / d );
	const y = new Float32Array( n8 );
	for ( let i = 0; i < n8; i ++ ) { let s = 0; for ( let j = 0; j < d; j ++ ) s += x[ i * d + j ]; y[ i ] = s / d; }
	const hop = Math.round( rs * 0.005 ), win = Math.round( rs * 0.04 );
	const lmin = Math.floor( rs / FMAX ), lmax = Math.ceil( rs / FMIN );
	const nf = Math.max( 0, Math.floor( ( n8 - win - lmax ) / hop ) + 1 );
	const f0 = new Float32Array( nf ), voiced = new Uint8Array( nf ), en = new Float32Array( nf );
	let emax = 1e-9;
	const nc = new Float32Array( lmax + 2 );
	for ( let f = 0; f < nf; f ++ ) {

		const a = f * hop;
		let e0 = 0;
		for ( let i = 0; i < win; i ++ ) e0 += y[ a + i ] * y[ a + i ];
		en[ f ] = e0; if ( e0 > emax ) emax = e0;

	}

	for ( let f = 0; f < nf; f ++ ) {

		if ( en[ f ] < emax * 1e-3 ) continue;
		const a = f * hop;
		let best = 0;
		for ( let l = lmin - 1; l <= lmax + 1; l ++ ) {

			let c = 0, e1 = 0;
			for ( let i = 0; i < win; i ++ ) { const v = y[ a + i + l ]; c += y[ a + i ] * v; e1 += v * v; }
			const r = c / Math.sqrt( en[ f ] * e1 + 1e-12 );
			nc[ l ] = r;
			if ( l >= lmin && l <= lmax && r > best ) best = r;

		}

		if ( best < 0.5 ) continue;
		let pick = - 1;
		for ( let l = lmin; l <= lmax; l ++ ) if ( nc[ l ] >= 0.9 * best && nc[ l ] >= nc[ l - 1 ] && nc[ l ] >= nc[ l + 1 ] ) { pick = l; break; } // shortest strong peak: no octave drop
		if ( pick < 0 ) continue;
		const a1 = nc[ pick - 1 ], b1 = nc[ pick ], c1 = nc[ pick + 1 ], den = a1 - 2 * b1 + c1;
		const frac = den < 0 ? 0.5 * ( a1 - c1 ) / den : 0;
		f0[ f ] = rs / ( pick + frac ); voiced[ f ] = 1;

	}

	// drop octave outliers against a running median of 5, then fill one-frame gaps
	const out = new Float32Array( f0 );
	for ( let f = 2; f < nf - 2; f ++ ) {

		if ( ! voiced[ f ] ) continue;
		const w = [];
		for ( let k = - 2; k <= 2; k ++ ) if ( voiced[ f + k ] ) w.push( f0[ f + k ] );
		w.sort( ( p, q ) => p - q );
		const m = w[ w.length >> 1 ];
		if ( w.length >= 3 && Math.abs( Math.log2( f0[ f ] / m ) ) > 0.25 ) out[ f ] = m;

	}

	return { f0: out, voiced, hop: hop * d, nf };

}

function median( a ) { const s = Array.from( a ).sort( ( p, q ) => p - q ); return s.length ? s[ s.length >> 1 ] : 0; }

export function shapePitch( x, sr, p ) {

	const { k = 1, shift = 0, fall = 0, fallMs = 300, smooth = 0 } = p || {};
	if ( k === 1 && ! shift && ! fall && ! smooth ) return x;
	const tr = f0Track( x, sr ), nf = tr.nf, hop = tr.hop;
	if ( nf < 8 ) return x;
	const st = new Float32Array( nf ), vv = [];
	for ( let f = 0; f < nf; f ++ ) if ( tr.voiced[ f ] ) { st[ f ] = 12 * Math.log2( tr.f0[ f ] / 100 ); vv.push( st[ f ] ); }
	if ( vv.length < 10 ) return x;
	const med = median( vv );

	// contour deviation, smoothed over voiced frames, scaled, shifted, with the end fall
	const dev = new Float32Array( nf );
	for ( let f = 0; f < nf; f ++ ) dev[ f ] = tr.voiced[ f ] ? st[ f ] - med : 0;
	let sm = dev;
	const half = Math.round( ( smooth / 1000 ) * sr / hop / 2 );
	if ( half > 0 ) {

		sm = new Float32Array( nf );
		for ( let f = 0; f < nf; f ++ ) {

			if ( ! tr.voiced[ f ] ) continue;
			let s = 0, c = 0;
			for ( let j = Math.max( 0, f - half ); j <= Math.min( nf - 1, f + half ); j ++ ) if ( tr.voiced[ j ] ) { s += dev[ j ]; c ++; }
			sm[ f ] = s / c;

		}

	}

	let lastV = 0;
	for ( let f = nf - 1; f >= 0; f -- ) if ( tr.voiced[ f ] ) { lastV = f; break; }
	const fallFrames = Math.max( 1, Math.round( ( fallMs / 1000 ) * sr / hop ) );
	const ratio = new Float32Array( nf ).fill( 1 );
	for ( let f = 0; f < nf; f ++ ) {

		if ( ! tr.voiced[ f ] ) continue;
		let tgt = k * sm[ f ] + shift;
		const toEnd = lastV - f;
		if ( toEnd < fallFrames ) tgt -= fall * ( 1 - toEnd / fallFrames );
		const r = Math.pow( 2, ( tgt - dev[ f ] ) / 12 );
		ratio[ f ] = Math.min( 1.8, Math.max( 0.55, r ) );

	}

	// analysis marks: peaks one period apart in voiced speech, fixed 6 ms steps elsewhere
	const frameAt = ( t ) => Math.min( nf - 1, Math.max( 0, Math.floor( ( t - 0.5 * 0.04 * sr ) / hop + 0.5 ) ) );
	let pos = 0, neg = 0;
	for ( let i = 1; i < x.length - 1; i ++ ) { if ( x[ i ] > x[ i - 1 ] && x[ i ] >= x[ i + 1 ] ) pos += x[ i ]; else if ( x[ i ] < x[ i - 1 ] && x[ i ] <= x[ i + 1 ] ) neg -= x[ i ]; }
	const sgn = pos >= neg ? 1 : - 1;
	const marks = [], per = [];
	let t = Math.round( 0.003 * sr );
	while ( t < x.length - 1 ) {

		const f = frameAt( t );
		let T = 0.006 * sr, voiced = false;
		if ( tr.voiced[ f ] ) { T = sr / tr.f0[ f ]; voiced = true; }
		if ( voiced ) {

			const r = Math.round( T * 0.25 ); let bi = t, bv = - 1e9;
			for ( let i = Math.max( 1, t - r ); i <= Math.min( x.length - 2, t + r ); i ++ ) { const v = sgn * x[ i ]; if ( v > bv ) { bv = v; bi = i; } }
			t = bi;

		}

		marks.push( t ); per.push( T );
		t += Math.max( 20, Math.round( T ) );

	}

	if ( marks.length < 4 ) return x;
	const out = new Float32Array( x.length + 4096 );
	let ts = marks[ 0 ], mi = 0;
	while ( ts < x.length ) {

		while ( mi + 1 < marks.length && Math.abs( marks[ mi + 1 ] - ts ) < Math.abs( marks[ mi ] - ts ) ) mi ++;
		const Ta = per[ mi ], c = marks[ mi ], f = frameAt( ts ), r = ratio[ f ];
		const Ts = Ta / r, L = Math.round( Ta );
		const g = Ts / Ta;
		for ( let j = - L; j <= L; j ++ ) {

			const si = c + j, oi = Math.round( ts ) + j;
			if ( si < 0 || si >= x.length || oi < 0 || oi >= out.length ) continue;
			out[ oi ] += x[ si ] * 0.5 * ( 1 + Math.cos( Math.PI * j / L ) ) * g;

		}

		ts += Math.max( 20, Ts );

	}

	return out.subarray( 0, x.length );

}
