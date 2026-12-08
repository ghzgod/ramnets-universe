import { defineConfig } from 'vite';

export default defineConfig( {
	base: './',
	build: { target: 'esnext' },
	esbuild: { target: 'esnext' },
	server: { port: 5190, host: '127.0.0.1', strictPort: true },
} );
