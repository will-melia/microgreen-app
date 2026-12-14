import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// API_URL lets a second copy of the app (e.g. the test copy, see scripts/dev_test_copy.sh) talk to its own API server.
const proxy = { '/api': process.env.API_URL || 'http://localhost:3001' }
export default defineConfig({
  base: process.env.BASE_PATH || '/',   // '/tracker/' when the app is one page of a bigger website
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
})
