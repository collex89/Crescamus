import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // livekit-client is only imported by the lazily-loaded call screen, so
  // without this the dev server discovers it mid-session, re-bundles its
  // dependencies, and the page ends up with two copies of React.
  optimizeDeps: { include: ['livekit-client'] },
})
