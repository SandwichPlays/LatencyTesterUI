import { realpathSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Keep Vite and Rollup on the same path when the checkout is under a junction.
  root: realpathSync(process.cwd()),
  plugins: [react()],
});
