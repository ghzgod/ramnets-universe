// Tars' voice colour: a nearly dry voice with a light speaker and cabin colour. The settings come from a numerical fit
// against the long-term spectrum and speaker timbre of a reference robot voice ( see the fit report in the design folder ).
// There is no comb: only a high pass, three peaking bands, a high shelf, two very short room taps, a gentle compressor and makeup.
export const TARS_FX = {
	hp: 144.2,
	bands: [ { f: 313.0, q: 1.13, g: 5.9 }, { f: 1361.0, q: 0.96, g: - 5.2 }, { f: 3400.0, q: 1.7, g: - 1.2 } ],
	shelf: { f: 3010.0, g: - 8.9 },
	room: [ { ms: 3.25, mix: 0.035 }, { ms: 8.26, mix: 0.008 } ],
	comp: { threshold: - 35.3, knee: 0.0, ratio: 1.92, attack: 0.0108, release: 0.068 },
	makeup: 1.167
};

// input -> filters -> ( dry + room taps ) -> compressor -> out. Returns { input, output, nodes }.
export function buildTarsChain( ctx, fx = TARS_FX ) {

	const nodes = [];
	const hp = ctx.createBiquadFilter();
	hp.type = 'highpass'; hp.frequency.value = fx.hp; hp.Q.value = - 3.0103; // Q is in dB for a high pass: 0.707 linear
	nodes.push( hp );
	let last = hp;
	for ( const b of fx.bands ) {

		const n = ctx.createBiquadFilter();
		n.type = 'peaking'; n.frequency.value = b.f; n.Q.value = b.q; n.gain.value = b.g;
		last.connect( n ); last = n; nodes.push( n );

	}

	const shelf = ctx.createBiquadFilter();
	shelf.type = 'highshelf'; shelf.frequency.value = fx.shelf.f; shelf.gain.value = fx.shelf.g;
	last.connect( shelf ); nodes.push( shelf );

	const mix = ctx.createGain();
	shelf.connect( mix ); nodes.push( mix );
	for ( const t of fx.room ) {

		if ( ! ( t.mix > 0 ) ) continue;
		const d = ctx.createDelay( 0.05 ); d.delayTime.value = t.ms / 1000;
		const g = ctx.createGain(); g.gain.value = t.mix;
		shelf.connect( d ); d.connect( g ); g.connect( mix );
		nodes.push( d, g );

	}

	const comp = ctx.createDynamicsCompressor();
	comp.threshold.value = fx.comp.threshold; comp.knee.value = fx.comp.knee; comp.ratio.value = fx.comp.ratio;
	comp.attack.value = fx.comp.attack; comp.release.value = fx.comp.release;
	const out = ctx.createGain(); out.gain.value = fx.makeup;
	mix.connect( comp ); comp.connect( out );
	nodes.push( comp, out );
	return { input: hp, output: out, nodes };

}
