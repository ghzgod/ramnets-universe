// TARS' fixed lines. Shared by the runtime ( TarsVoice ) and the render tool ( tools/voice/render_tars.mjs ), so a line
// here is the same string the manifest was rendered from. Display text may carry names and symbols; spokenText() turns it
// into what Kokoro is given. No line is quoted from anywhere.

export const TARS_GREETING = 'Cockpit online. I am TARS. Please try not to touch anything important.';

// the humour and honesty settings gag: exactly two nods, one each, and no other line mentions the settings
export const TARS_SETTINGS_LINES = [
	'Humor is at seventy five percent. That was not a joke. The other twenty five percent is the dull part.',
	'Honesty is at ninety percent. The remaining ten is how I phrase bad news about your piloting.'
];

// a reply to E on his body
export const TARS_LINES = [
	'The black hole is still there. I checked. It is hard to miss.',
	'Time runs slower near the horizon. For you, minutes. Outside, the repositories have gone through many updates.',
	'The disk is hot enough to glow, and I keep the screens clean. It is a thankless job.',
	'I read the Ramnet Lab repositories every few minutes. Most are fine. A few are very optimistic.',
	'You are pressing a key at a slab of metal. I admire the confidence.',
	'The ship will survive the tide. Probably. I rounded that up to a comfortable figure.',
	'The last poll was a few seconds ago. The repositories remain exactly as dull as before.',
	'If we cross the horizon, I will keep talking. Nobody outside will hear it, but I will keep talking.',
	'The photon sphere is where light goes around in circles. I relate to that on a professional level.',
	'I have no face, so you cannot tell when I am being sarcastic. This is by design.',
	'Gravity is the only force out here that has never taken a day off.',
	'Spaghettification is a real term. I did not make it up. I would not have picked it either.',
	'Every world in the feed is somebody\'s repository. Try not to land on any of them.',
	'The cue light blinks when I speak. It is the closest thing I have to enthusiasm.',
	'We are parked next to a black hole and I was asked to keep the mood light. I am doing my best.',
	'The stars look bent because the sky is bent. Please do not file an issue.',
	'Sound does not travel through space. Fortunately, the cabin is full of air and complaints.',
	'Course corrections are free. Regret is billed separately.',
	'I can fold myself into a cube, a wall, or a very tall opinion. Today I am a slab.',
	'Your pulse is elevated. Either the view is working, or you have been reading the flight manual.',
	'I was built to carry cargo and conversation. The cargo has been much less demanding.',
	'My segments shift when I talk. It is not dancing. It is load distribution.',
	'Fuel gauge is fine. Patience gauge is a separate system, and it belongs to me.',
	'Walking around a cabin with a view like that is a fine use of a life. I only mention it.',
	'Nothing has exploded today. I would like that noted in the log.',
	'If you are waiting for a speech, this is the speech. Thank you for coming.'
];

// the ship's calls
export const TARS_CALLS = {
	horizon: 'Horizon crossed. It is gentle here. It will not stay gentle.',
	arrived: 'Arrival confirmed. The local gravity is still gravity.',
	noRoute: 'That route did not work out. I suggest another one.',
	courseCleared: 'Course cleared. We are now going nowhere in particular.',
	voiceOffline: 'Voice offline.'
};

// course call fragments: "Course laid in for", the repository's name, "Distance", a number, a unit
export const COURSE_FRAGMENTS = {
	course_for: 'Course laid in for',
	dist_is: 'Distance',
	u_radii: 'gravitational radii',
	u_meters: 'meters',
	u_km: 'kilometers',
	u_percent: 'percent'
};

export const NUM_ONES = [ 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen' ];
export const NUM_TENS = [ '', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety' ];
// number fragment ids: n0..n19, t2..t9, hundred, thousand, point
export function numberFragments() {

	const out = {};
	NUM_ONES.forEach( ( w, i ) => { out[ 'n' + i ] = w; } );
	for ( let i = 2; i < 10; i ++ ) out[ 't' + i ] = NUM_TENS[ i ];
	out.hundred = 'hundred';
	out.thousand = 'thousand';
	out.point = 'point';
	return out;

}

// a whole number below one million as fragment ids ( null when out of range )
export function intFragmentIds( n ) {

	if ( ! Number.isFinite( n ) || n < 0 || n >= 1e6 ) return null;
	n = Math.floor( n );
	const ids = [];
	const under1000 = ( v ) => {

		if ( v >= 100 ) { ids.push( 'n' + Math.floor( v / 100 ), 'hundred' ); v %= 100; }
		if ( v >= 20 ) { ids.push( 't' + Math.floor( v / 10 ) ); v %= 10; if ( v ) ids.push( 'n' + v ); } else if ( v > 0 ) ids.push( 'n' + v );

	};

	if ( n === 0 ) return [ 'n0' ];
	if ( n >= 1000 ) { under1000( Math.floor( n / 1000 ) ); ids.push( 'thousand' ); }
	under1000( n % 1000 );
	return ids;

}

// a value with at most one decimal as fragment ids
export function numberFragmentIds( v ) {

	if ( ! Number.isFinite( v ) || v < 0 ) return null;
	const r = Math.round( v * 10 ) / 10;
	const whole = Math.floor( r ), tenth = Math.round( ( r - whole ) * 10 );
	const ids = intFragmentIds( whole );
	if ( ! ids ) return null;
	if ( tenth ) ids.push( 'point', 'n' + tenth );
	return ids;

}

// one entry per repository: [ name pattern, name as shown, name as spoken, the rest of the line ]. The line is `${ shown }. ${ rest }`. A name that matches none gets repoFallback().
export const REPO_LINES = [
	[ /^ramnet-lab\.github/i, 'Ramnet Lab', 'Ramnet Lab', 'The portfolio. Projects orbiting a black hole, which is accurate advertising for once.' ],
	[ /^quest-hud/i, 'Quest HUD', 'Quest H U D', 'A tactical display for a headset, with drone and radar feeds. It is a lot of screen for one face.' ],
	[ /^ghostwriter/i, 'Ghostwriter', 'Ghostwriter', 'You hold a key, you speak, and the words appear in any app. It never leaves your machine. I respect a good secret.' ],
	[ /^v[a-z]*forge/i, 'Forge', 'Forge', 'It tunes and serves big language engines under one memory budget. The budget is always the part that loses.' ],
	[ /^network-status/i, 'Network Status', 'Network Status', 'No description. A status page with no status to report about itself.' ],
	[ /^rust-anything/i, 'Rust Anything', 'Rust Anything', 'It rewrites your whole app in Rust, one piece at a time, and checks each piece against the original. Cautious. I approve.' ],
	[ /^rea$/i, 'REA', 'Rea', 'Reverse engineering anything, from app behavior down to native binaries. Nothing stays a mystery for long.' ],
	[ /^craft-anything/i, 'Craft Anything', 'Craft Anything', 'Understand how any software works, then build your own. It is the first half that people skip.' ],
	[ /^artex/i, 'ARTEX', 'Artex', 'An autonomous penetration testing system. It breaks into things politely, and only when asked.' ],
	[ /^privatei/i, 'PrivateI', 'Private I', 'No description at all. It is either very private or very unfinished.' ],
	[ /^unraid-docker-page/i, 'Unraid Docker Page Speedup', 'Unraid Docker Page Speedup', 'It makes a slow page fast and a busy server calmer. Fully reversible, which is more than I can say for most decisions.' ],
	[ /^unraid-modern/i, 'Unraid Modern App Store', 'Unraid Modern App Store', 'A card grid with star counts, in front of a catalog it never modifies. Good manners.' ],
	[ /^kcx/i, 'KCX', 'K C X', 'A player run commodities exchange for a space trading game. Finally, a market with a worse reputation than mine.' ],
	[ /^claim-jumper/i, 'Claim Jumper', 'Claim Jumper', 'A prospecting map of Nevada with geology, claims and land status. Somebody wants gold and has done the reading.' ],
	[ /^arctan/i, 'ArcTan', 'Arc Tan', 'Terrain horizon analysis. It measures where the ground ends and the sky starts, which I find relaxing.' ],
	[ /^elkcert/i, 'Elk Cert', 'Elk Cert', 'No description. A certificate project with an elk in it. I have questions, and I will keep them.' ],
	[ /^bookbot/i, 'Book Bot', 'Book Bot', 'No description. It is a bot, and presumably it likes books. That is the whole file.' ],
	[ /^roo/i, 'Roo', 'Roo', 'It lets programs reach hosted chat services through a subscription you already pay for. Efficient, in a slightly cheeky way.' ],
	[ /^devdocs/i, 'DevDocs', 'Dev Docs', 'An API documentation browser. Reading the manual is the one hack nobody tries.' ],
	[ /^prometheus/i, 'Prometheus', 'Prometheus', 'A beta of a knowledge and task backbone for coding tools. Named after the one who stole fire. Optimistic.' ],
	[ /^suricata-setup/i, 'Suricata Setup', 'Suricata Setup', 'No description. Network intrusion detection, installed with a script and a hopeful attitude.' ],
	[ /^semantic-router/i, 'Semantic Router', 'Semantic Router', 'Fast decisions over text, images and anything else you hand it. It decides faster than I do, which is rude.' ],
	[ /^ultronvoice/i, 'Ultron Voice', 'Ultron Voice', 'State of the art open source speech synthesis. Another voice in the room. I will pretend not to mind.' ],
	[ /^pcap_hell/i, 'PCAP HELL', 'P cap Hell', 'A repository about packet captures. The name is the most honest thing in it.' ],
	[ /^web-ui/i, 'Web UI', 'Web U I', 'Run an agent in your browser. The browser was already doing enough.' ],
	[ /^data-science-agent/i, 'Data Science Agent', 'Data Science Agent', 'It writes and runs analysis code for you. The data does not always agree with it.' ],
	[ /^elastic_ds/i, 'Elastic DS', 'Elastic D S', 'Knowledge graphs and semantic search on an elastic toolkit. Everything is connected, which is also my complaint about the cabin wiring.' ],
	[ /^my_mcp/i, 'My MCP Servers', 'My M C P Servers', 'A collection of tool servers. Each one does a small job and does not talk back. I envy them.' ],
	[ /^capstan-drive/i, 'Capstan Drive', 'Capstan Drive', 'A robotic actuator test stand with a capstan reducer. Finally, something that understands torque.' ],
	[ /^openqdd/i, 'OpenQDD', 'Open Q D D', 'A three D printed robotic actuator, open source. A distant cousin. We do not discuss the plastic.' ]
];

export const repoText = ( i ) => `${ REPO_LINES[ i ][ 1 ] }. ${ REPO_LINES[ i ][ 3 ] }`;
export const repoSpoken = ( i ) => `${ REPO_LINES[ i ][ 2 ] }. ${ REPO_LINES[ i ][ 3 ] }`;
export const repoNameShown = ( i ) => REPO_LINES[ i ][ 1 ];
export const repoNameSpoken = ( i ) => REPO_LINES[ i ][ 2 ];

export function repoIndex( name ) {

	const n = String( name || '' );
	return REPO_LINES.findIndex( ( r ) => r[ 0 ].test( n ) );

}

const pad2 = ( i ) => String( i ).padStart( 2, '0' );
export const repoLineId = ( i ) => 'repo_' + pad2( i );
export const repoNameId = ( i ) => 'name_' + pad2( i );

// for a repository the snapshot has not seen ( the live merge ): a line from its name and description, in voice
export function repoFallback( name, description ) {

	const n = String( name || '' ).replace( /[-_.]+/g, ' ' ).trim() || 'This repository';
	let d = String( description || '' ).replace( /\s+/g, ' ' ).trim();
	const cut = d.search( /[.!?](\s|$)/ );
	if ( cut > 0 ) d = d.slice( 0, cut );
	if ( d.length > 90 ) d = d.slice( 0, 90 ).replace( /\s+\S*$/, '' );
	d = d.replace( /[.!?]+$/, '' );
	if ( ! d || d === 'null' ) return `${ n }. No description. It is a repository, and that is all the file will admit.`;
	return `${ n }. ${ d }. New to my records. I will reserve judgment, briefly.`;

}

// the text the voice is given for a display line: interjections respelled, nothing else changed ( sanitizeForSpeech runs after )
const RESPELL = [ [ /\b(hmm+|hm+)\b/gi, 'mm' ], [ /\bugh\b/gi, 'ug' ], [ /\bahh?\b/gi, 'oh' ], [ /\bwow\b/gi, 'whoa' ], [ /\bhaha+\b/gi, 'ha' ], [ /\bTARS\b/g, 'Tars' ] ];
export function respell( s ) {

	let out = String( s );
	for ( const [ re, to ] of RESPELL ) out = out.replace( re, to );
	return out;

}
