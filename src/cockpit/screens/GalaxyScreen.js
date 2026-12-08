import { C, Screen, text } from './theme.js';

export class GalaxyScreen extends Screen {

	constructor() {

		super( 600, 344 );
		this.g = { systems: 1577, followed: 17 };

	}

	setGalaxy( g ) {

		const n = { ...this.g, ...g };
		if ( n.systems === this.g.systems && n.followed === this.g.followed ) return;
		this.g = n;
		this.dirty = true;

	}

	hit() {

		return { type: 'chart' };

	}

	paint( ctx ) {

		ctx.fillStyle = C.bg;
		ctx.fillRect( 0, 0, this.width, this.height );
		ctx.scale( 4, 4 );
		text( ctx, 'GALAXY', 8, 14, { size: 6, color: C.dim, ls: 1 } );
		text( ctx, this.g.systems.toLocaleString( 'en-US' ), 8, 36, { size: 14, color: C.text } );
		text( ctx, 'systems past the throat', 8, 48, { size: 6, color: C.dim } );
		text( ctx, `${ this.g.followed } followed, wormhole open`, 8, 64, { size: 6.5, color: C.text } );
		text( ctx, '[G] open chart', 8, 78, { size: 6.5, color: C.amber } );

	}

}
