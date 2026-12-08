// Boot: WebGPU present and ?nogpu=1 absent -> the App ( imported only then ); otherwise the static project list.
const root = document.getElementById( 'app' );

async function fallback() {

	const [ { renderFallback }, { loadHome } ] = await Promise.all( [ import( './ui/Fallback.js' ), import( './data/home.js' ) ] );
	let home;

	try {

		home = await loadHome();

	} catch {

		home = await ( await fetch( './data/home.json' ) ).json();

	}

	root.replaceChildren();
	renderFallback( root, home );

}

async function boot() {

	const nogpu = new URLSearchParams( location.search ).get( 'nogpu' ) === '1';
	let adapter = null;

	if ( ! nogpu && navigator.gpu ) {

		try {

			adapter = await navigator.gpu.requestAdapter();

		} catch {

			adapter = null;

		}

	}

	if ( ! adapter ) return fallback();

	try {

		const { App } = await import( './App.js' );
		await new App( root ).init();

	} catch ( e ) {

		console.error( e );
		await fallback();

	}

}

boot();
