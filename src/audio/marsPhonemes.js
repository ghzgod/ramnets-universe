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

// fitted against the reference robot voice ( numerical fit, see the fit report ); the lead voice is the single-voice fallback
export const MARS_VOICE = { mix: [ [ 'bm_daniel', 0.6830 ], [ 'am_michael', 0.2630 ], [ 'bm_fable', 0.0193 ], [ 'bm_lewis', 0.0177 ], [ 'am_echo', 0.0134 ], [ 'am_puck', 0.0036 ] ], speed: 0.8394 };
