// Text to Kokoro phonemes with the punctuation kept ( it carries the pauses ), the way kokoro-js does it internally,
// so a blended voice can be driven without the library's single-voice entry point.
const PUNCT = ';:,.!?¡¿\u2014…"«»“”(){}[]';
const PUNCT_RE = new RegExp( `(\\s*[${ PUNCT.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ) }]+\\s*)+`, 'g' );

export async function toPhonemes( text, phonemize ) {

	const parts = [];
	let last = 0;
	for ( const m of text.matchAll( PUNCT_RE ) ) {

		if ( last < m.index ) parts.push( [ false, text.slice( last, m.index ) ] );
		if ( m[ 0 ].length ) parts.push( [ true, m[ 0 ] ] );
		last = m.index + m[ 0 ].length;

	}

	if ( last < text.length ) parts.push( [ false, text.slice( last ) ] );
	const out = ( await Promise.all( parts.map( async ( [ punct, t ] ) => ( punct ? t : ( await phonemize( t, 'en-us' ) ).join( ' ' ) ) ) ) ).join( '' );
	return out.replace( /ʲ/g, 'j' ).replace( /r/g, 'ɹ' ).replace( /x/g, 'k' ).replace( /ɬ/g, 'l' ).replace( /(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ' ).replace( / z(?=[;:,.!?¡¿\u2014…"«»“” ]|$)/g, 'z' ).trim();

}

// the voice: several style vectors mixed by weight ( summing to 1 ). Each is 511 rows of 256 floats, picked by the token count.
export function blendStyles( bins, weights ) {

	const out = new Float32Array( bins[ 0 ].length );
	for ( let k = 0; k < bins.length; k ++ ) {

		const b = bins[ k ], w = weights[ k ];
		for ( let i = 0; i < out.length; i ++ ) out[ i ] += w * b[ i ];

	}

	return out;

}

// fitted against the reference robot voice ( numerical fit, see the fit report ); the order is the fit's summation order ( the blend is float32, so the order is kept ); the heaviest voice is the single-voice fallback.
// pitch: the contour shaper in marsPitch.js ( k scales the deviation from the median, shift in semitones, fall over the last fallMs, smooth in ms )
export const MARS_VOICE = {
	mix: [ [ 'am_puck', 0.0036455470030547538 ], [ 'am_echo', 0.013404224667976432 ], [ 'bm_fable', 0.019308793734671648 ], [ 'bm_lewis', 0.017677498869645508 ], [ 'bm_daniel', 0.6829959231786242 ], [ 'am_michael', 0.26296801254602753 ] ],
	speed: 0.8394174544215764,
	pitch: { k: 0.7324765190915243, shift: -3.324618496423912, fall: 1.9074445384962628, fallMs: 368.25774559609295, smooth: 11.342444380829262 }
};
