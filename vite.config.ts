import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react-dom|react|scheduler)\//.test(id)) return 'react'
          if (id.endsWith('/three/build/three.core.js')) return 'geometry'
          if (id.endsWith('/three/build/three.module.js')) return 'webgl'
        },
      },
    },
  },
})
