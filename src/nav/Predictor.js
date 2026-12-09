// Main-thread side of the prediction: one request in flight at a time, refreshed at 4 Hz and at once after a node edit.
//
//   const p = new Predictor( { onResult } );
//   p.tick( now, () => request )   // every frame; calls the request builder only when it sends ( the snapshot is the whole cost )
//   p.refresh()                    // the next tick sends at once
//   p.result                       // the last prediction ( predict.js ), p.version counts them
import { predict } from './predict.js';

export const PREDICT_EVERY = 250; // ms: 4 Hz

export class Predictor {

	constructor( { onResult = null, every = PREDICT_EVERY } = {} ) {

		this.onResult = onResult;
		this.every = every;
		this.result = null;
		this.version = 0;
		this.busy = false;
		this.dirty = true;
		this.sentAt = - Infinity;
		this.id = 0;
		this.worker = null;
		try {

			this.worker = new Worker( new URL( './predictor.worker.js', import.meta.url ), { type: 'module' } );
			this.worker.onmessage = ( e ) => this._done( e.data );
			this.worker.onerror = () => { this.worker = null; this.busy = false; }; // no worker here: predict on the main thread from now on

		} catch {

			this.worker = null;

		}

	}

	refresh() {

		this.dirty = true;

	}

	tick( now, build ) {

		if ( this.busy || ! ( this.dirty || now - this.sentAt >= this.every ) ) return false;
		const req = build();
		if ( ! req ) return false;
		req.id = ++ this.id;
		this.busy = true;
		this.dirty = false;
		this.sentAt = now;
		if ( this.worker ) this.worker.postMessage( req );
		else setTimeout( () => this._done( predict( req ) ), 0 );
		return true;

	}

	_done( r ) {

		this.busy = false;
		if ( r.id !== this.id ) return;
		this.result = r;
		this.version ++;
		if ( this.onResult ) this.onResult( r );

	}

	clear() {

		this.result = null;
		this.version ++;
		this.id ++; // a reply still on its way is stale
		this.dirty = true;

	}

	dispose() {

		if ( this.worker ) this.worker.terminate();

	}

}
