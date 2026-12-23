import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
    main: { build: { externalizeDeps: false } },
    // sandboxed preload scripts must be CommonJS
    preload: { build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
    renderer: { plugins: [react()] }
})
