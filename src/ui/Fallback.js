import './ui.css';
import { esc } from './icons.js';

const CSS = `
.ru-fall { position: absolute; inset: 0; background: #000; color: #f2f1ee; padding: 72px 120px; overflow: auto; font-family: 'Barlow', sans-serif;
	--ink: #f2f1ee; --ink2: rgba(242,241,238,.62); --ink3: rgba(242,241,238,.38); --hair: rgba(255,255,255,.14); }
.ru-fall * { box-sizing: border-box; margin: 0; padding: 0; }
.ru-fall h1 { font: 400 18px/24px 'Michroma', sans-serif; letter-spacing: .18em; }
.ru-fall .why { font: 400 17px/26px 'Barlow', sans-serif; color: var(--ink2); margin-top: 18px; max-width: 640px; }
.ru-fall .why b { color: var(--ink); font-weight: 600; }
.ru-fall .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 0 64px; margin-top: 44px; }
.ru-fall .cols h2 { font: 400 10.5px/14px 'Michroma', sans-serif; letter-spacing: .06em; color: var(--ink3); padding-bottom: 10px; border-bottom: 1px solid var(--hair); }
.ru-fall a.it { display: grid; grid-template-columns: 200px 1fr; gap: 16px; padding: 11px 0; border-bottom: 1px solid rgba(255,255,255,.06); color: inherit; text-decoration: none; }
.ru-fall a.it b { font: 600 15px/20px 'Barlow', sans-serif; text-decoration: underline; text-decoration-color: var(--ink3); text-underline-offset: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ru-fall a.it span { font: 400 14px/20px 'Barlow', sans-serif; color: var(--ink2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ru-fall a.it:focus-visible { outline: 1px solid var(--ink); outline-offset: 2px; }
@media (max-width: 767px) { .ru-fall { padding: 40px 20px; } .ru-fall .cols { grid-template-columns: 1fr; } .ru-fall a.it { grid-template-columns: 1fr; gap: 2px; } }
`;

export function renderFallback( root, home ) {

	if ( ! document.getElementById( 'ru-fall-css' ) ) {

		const s = document.createElement( 'style' );
		s.id = 'ru-fall-css';
		s.textContent = CSS;
		document.head.appendChild( s );

	}

	const item = ( r ) => `<a class="it" href="${ esc( r.url || r.html_url ) }" rel="noopener"><b>${ esc( r.name ) }</b><span>${ esc( r.description || '' ) }</span></a>`;
	const repos = ( home.repos || [] ).filter( ( r ) => ! r.special );
	const el = document.createElement( 'div' );
	el.className = 'ru-fall';
	el.innerHTML = `<h1>Ramnets Universe</h1>
<p class="why">This black hole is traced live on your graphics card and needs <b>WebGPU</b>: current Chrome, Edge or Safari. Every project is listed below.</p>
<div class="cols"><div><h2>Original work</h2>${ repos.filter( ( r ) => ! r.fork ).map( item ).join( '' ) }</div><div><h2>Forks</h2>${ repos.filter( ( r ) => r.fork ).map( item ).join( '' ) }</div></div>`;
	root.appendChild( el );
	return el;

}
