import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'src/renderer',
  base: './',
  build: {
    outDir: '../../dist/renderer', emptyOutDir: true,
    rolldownOptions: { input: {
      workbench: fileURLToPath(new URL('./src/renderer/index.html', import.meta.url)),
      editor: fileURLToPath(new URL('./src/renderer/editor.html', import.meta.url)),
    } },
  },
})
