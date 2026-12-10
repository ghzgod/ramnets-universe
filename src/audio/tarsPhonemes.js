// Text to Kokoro phonemes with the punctuation kept ( it carries the pauses ), the way kokoro-js does it internally,
// so the self-hosted voice bin can be driven without the library's remote voice fetch.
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

// the live voice: the same one the clips were rendered with ( Kokoro am_onyx, speed as in tools/voice/render_tars.mjs )
export const TARS_VOICE = { voice: 'am_onyx', speed: 0.92 };
