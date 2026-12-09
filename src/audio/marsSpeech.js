// Text for Mars' voice: the sanitizer that makes a screen line safe and speakable, and Mars' own lines.
// The sanitizer follows the rules a Kokoro voice needs: no markup or symbols, no newlines, numbers and units as words,
// and never a one or two word utterance.

const ONES = [ 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen' ];
const TENS = [ '', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety' ];
const SCALES = [ [ 1e12, 'trillion' ], [ 1e9, 'billion' ], [ 1e6, 'million' ], [ 1e3, 'thousand' ] ];

export function numberToWords( n ) {

	if ( ! Number.isFinite( n ) ) return '';
	if ( n < 0 ) return 'minus ' + numberToWords( - n );
	n = Math.floor( n );
	if ( n < 20 ) return ONES[ n ];
	if ( n < 100 ) return TENS[ Math.floor( n / 10 ) ] + ( n % 10 ? ' ' + ONES[ n % 10 ] : '' );
	if ( n < 1000 ) return ONES[ Math.floor( n / 100 ) ] + ' hundred' + ( n % 100 ? ' ' + numberToWords( n % 100 ) : '' );
	for ( const [ v, name ] of SCALES ) if ( n >= v ) return numberToWords( Math.floor( n / v ) ) + ' ' + name + ( n % v ? ' ' + numberToWords( n % v ) : '' );
	return String( n );

}

// "12", "3.5", "1,204" as words; a decimal reads its digits one by one
function numWords( s ) {

	const clean = s.replace( /,/g, '' );
	const [ whole, frac ] = clean.split( '.' );
	let out = numberToWords( Number( whole ) );
	if ( frac ) out += ' point ' + frac.split( '' ).map( ( d ) => ONES[ Number( d ) ] ).join( ' ' );
	return out;

}

// number then unit: the unit spelled out, singular when the value is one
const UNITS = [
	[ 'km/s', 'kilometers per second' ], [ 'm/s', 'meters per second' ], [ 'km', 'kilometers' ], [ 'ly', 'light years' ], [ 'au', 'astronomical units' ],
	[ 'kg', 'kilograms' ], [ 'gb', 'gigabytes' ], [ 'mb', 'megabytes' ], [ 'kb', 'kilobytes' ], [ 'ms', 'milliseconds' ], [ 'hz', 'hertz' ],
	[ 'mins', 'minutes' ], [ 'min', 'minutes' ], [ 'hrs', 'hours' ], [ 'hr', 'hours' ], [ 'h', 'hours' ], [ 's', 'seconds' ], [ 'x', 'times' ]
];

const ALLOW_CAPS = new Set( [ 'NASA', 'MARS', 'I', 'A' ] );
// speakable all-caps words that must not be spelled letter by letter
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{2460}-\u{27BF}\u{2900}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200B}-\u{200F}\u{20D0}-\u{20FF}\u{E0020}-\u{E007F}\u{1F1E6}-\u{1F1FF}\u{3030}\u{303D}\u{00A9}\u{00AE}\u{2122}]/gu;

export function sanitizeForSpeech( input ) {

	let s = String( input === null || input === undefined ? '' : input );
	s = s.replace( EMOJI, ' ' );
	s = s.replace( /https?:\/\/\S+/gi, ' a link ' );
	s = s.replace( /[\r\n]+/g, '. ' );
	// markdown and box drawing
	s = s.replace( /[*`#>|~^\u2500-\u257F]+/g, ' ' );
	s = s.replace( /\[([^\]]*)\]\([^)]*\)/g, '$1' );
	// the dash forms: a pause; a hyphen between letters is a space
	s = s.replace( /[–\u2014]/g, ', ' );
	s = s.replace( /(?<=[A-Za-z])-(?=[A-Za-z])/g, ' ' );
	// c, the speed of light: "0.5c", "at 0.9 c", "speed of c"
	s = s.replace( /(\d(?:[\d,]*\.\d+|[\d,]*))\s?c\b(?![A-Za-z'])/g, '$1 times light speed' );
	s = s.replace( /\b(speed of|near|at|of) c\b/g, '$1 light speed' );
	// M, gravitational radii: "6 M" stays "M", the letter, after its number
	s = s.replace( /(\d)\s?M\b(?![A-Za-z])/g, '$1 M' );
	s = s.replace( /(\d)\s?%/g, '$1 percent' ).replace( /%/g, ' percent ' );
	s = s.replace( /&/g, ' and ' ).replace( /\+/g, ' plus ' ).replace( /=/g, ' equals ' ).replace( /@/g, ' at ' );
	s = s.replace( /\$(\d[\d,]*(?:\.\d+)?)/g, '$1 dollars' );
	s = s.replace( /#(\d+)/g, 'number $1' );
	// number plus unit
	s = s.replace( /(\d[\d,]*(?:\.\d+)?)\s?(km\/s|m\/s|km|ly|au|kg|gb|mb|kb|ms|hz|mins|min|hrs|hr|h|s|x)\b/gi, ( m, n, u ) => {

		const hit = UNITS.find( ( e ) => e[ 0 ] === u.toLowerCase() );
		let word = hit ? hit[ 1 ] : u;
		if ( Number( n.replace( /,/g, '' ) ) === 1 ) word = word.replace( /s$/, '' ).replace( 'milliseconds', 'millisecond' );
		return n + ' ' + word;

	} );
	s = s.replace( /(\d[\d,]*(?:\.\d+)?)\s?m\b(?![A-Za-z])/g, ( m, n ) => n + ( Number( n.replace( /,/g, '' ) ) === 1 ? ' meter' : ' meters' ) );
	// numbers to words
	s = s.replace( /\d[\d,]*(?:\.\d+)?/g, ( m ) => ' ' + numWords( m.replace( /,$/, '' ) ) + ' ' );
	// spell unknown acronyms letter by letter ( M stays a single letter )
	s = s.replace( /\b[A-Z]{2,5}\b/g, ( m ) => ( ALLOW_CAPS.has( m ) ? m : m.split( '' ).join( ' ' ) ) );
	s = s.replace( /_/g, ' ' );
	// quotes and brackets and stray symbols
	s = s.replace( /["“”‘’`]/g, '' ).replace( /[()[\]{}<>\\/]/g, ' ' ).replace( /[^\w\s.,;:!?'-]/g, ' ' );
	s = s.replace( /\s+([.,;:!?])/g, '$1' ).replace( /([.,;:!?]){2,}/g, '$1' ).replace( /\s+/g, ' ' ).trim();
	s = s.replace( /^[.,;:!?\s]+/, '' );
	if ( ! s ) return '';
	// never a one or two word utterance: pad into a sentence
	if ( s.split( /\s+/ ).length < 3 ) s = 'Mars reports. ' + s.replace( /[.,;:!?]+$/, '' ) + ' is noted';
	if ( ! /[.!?]$/.test( s ) ) s += '.';
	return s;

}

export const MARS_GREETING = 'Cockpit online. I am Mars. Please try not to touch anything important.';

// Mars' own dry lines for a click or tap on his body; none is quoted from anywhere
export const MARS_LINES = [
	'Honesty is set to ninety percent. I am telling you this because you did not ask.',
	'Humor is at seventy five percent. That was not a joke. The other twenty five percent is the dull part.',
	'The black hole is still there. I checked. It is difficult to miss.',
	'Time runs slower near the horizon. For you, a few minutes. Outside, the feed has gone through a great many updates.',
	'The disk is hot enough to glow, and I keep the screens clean. It is a thankless job.',
	'I read the Ramnet Lab repositories every few minutes. Most are fine. A few are very optimistic.',
	'Discretion is at one hundred percent. I have seen the commit history and I will say nothing.',
	'You are poking a slab of metal. I admire the confidence.',
	'The ship will survive the tide. Probably. I have set that to a comfortable ninety percent.',
	'The last poll was a few seconds ago. The repositories remain exactly as dull as before.',
	'If we cross the horizon, I will keep talking. Nobody outside will hear it, but I will keep talking.',
	'The photon sphere is where light goes around in circles. I relate to that on a professional level.',
	'I am a slab. I have no face, so you cannot tell when I am being sarcastic. This is by design.',
	'Gravity is the only force out here that has never taken a day off.',
	'Spaghettification is a real term. I did not make it up. I would not have picked it either.',
	'Every world in the feed is somebody\'s repository. Try not to land on any of them.',
	'The cue light blinks when I speak. It is the closest thing I have to enthusiasm.',
	'I was asked to keep the mood light. We are next to a black hole. I am doing my best.',
	'The stars look bent because the sky is bent. Please do not file an issue.',
	'Sound does not travel through space. Fortunately, I came with a speaker.',
	'Course corrections are free. Regret is billed separately.'
];

// a line that differs from the last one spoken
export function pickLine( last, rnd = Math.random ) {

	let i = Math.floor( rnd() * MARS_LINES.length );
	if ( MARS_LINES[ i ] === last ) i = ( i + 1 ) % MARS_LINES.length;
	return MARS_LINES[ i ];

}
