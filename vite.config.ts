import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { ensureDevCert } from './server/devCert';
import { signalingPlugin } from './server/signalingPlugin';

const useHttps = process.env.HTTPS === '1';

export default defineConfig({
  plugins: [react(), signalingPlugin()],
  build: {
    target: 'chrome80',
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    ...(useHttps ? { https: ensureDevCert() } : {}),
  },
});
