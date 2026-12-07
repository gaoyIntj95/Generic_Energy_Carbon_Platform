import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const workbenchSourceId = 'virtual:workbench-source';

export default defineConfig({
  plugins: [react(), {
    name: 'workbench-source-test-fixture',
    resolveId(id) { if (id === workbenchSourceId) return '\0' + id; },
    load(id) {
      if (id === '\0' + workbenchSourceId) return 'export default ' + JSON.stringify({
        version: 'test', prototypeDigest: '', prdDigest: '', files: {}, capturedAt: '', published: true,
      });
    },
  }],
  test: {
    include: ['tests/**/*.{test,spec}.{ts,tsx}'],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
  },
});
