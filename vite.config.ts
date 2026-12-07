import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { workbenchSourcePlugin } from './tools/workbenchVitePlugin';
import { energyImportPlugin } from './tools/energyImportVitePlugin';
import { balanceAiPlugin } from './tools/balanceAiVitePlugin';

export default defineConfig(({ command }) => ({
  plugins: [react(), workbenchSourcePlugin(), energyImportPlugin(), balanceAiPlugin()],
  base: command === 'serve' ? '/Generic_Energy_Carbon_Platform/' : './',
  // Keep the dev server cache separate from temporary Vite servers used for local checks.
  cacheDir: 'node_modules/.vite-platform',
  optimizeDeps: {
    include: ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers'],
  },
  server: { port: 5173, watch: { ignored: ['**/.local/**', '**/artifacts/**', '**/outputs/workbench-reviews/**'] } },
  preview: { port: 4173 },
}));
