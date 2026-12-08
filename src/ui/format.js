const MONTHS = [ 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' ];

// "7 Dec 2026" (UTC, so the same everywhere)
export function formatDate( iso ) {

	const d = new Date( iso );
	if ( isNaN( d ) ) return '';
	return `${ d.getUTCDate() } ${ MONTHS[ d.getUTCMonth() ] } ${ d.getUTCFullYear() }`;

}

// seconds -> HH:MM:SS.ss
export function formatClock( seconds ) {

	const s = Math.max( 0, seconds || 0 );
	const h = Math.floor( s / 3600 ), m = Math.floor( s % 3600 / 60 ), sec = s % 60;
	return `${ String( h ).padStart( 2, '0' ) }:${ String( m ).padStart( 2, '0' ) }:${ sec.toFixed( 2 ).padStart( 5, '0' ) }`;

}
