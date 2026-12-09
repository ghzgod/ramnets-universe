// The prediction worker: predict.js on a request, the result back with its points buffer transferred.
import { predict } from './predict.js';

self.onmessage = ( e ) => {

	const t0 = performance.now();
	const r = predict( e.data );
	r.ms = performance.now() - t0;
	self.postMessage( r, [ r.points.buffer ] );

};
