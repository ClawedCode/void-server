import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import discoverPlugins from './vite-plugin-discover-plugins.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    discoverPlugins({
      // Core plugins (shipped with app) and user plugins (persisted in data/)
      pluginsDirs: [
        path.resolve(__dirname, '../plugins'),
        path.resolve(__dirname, '../data/plugins')
      ]
    }),
    react(),
    tailwindcss()
  ],
  resolve: {
    // Preserve symlinks for plugin development
    preserveSymlinks: true,
    alias: {
      // Alias for cleaner plugin imports
      '@plugins': path.resolve(__dirname, '../plugins'),
      // Core client utilities for plugins (e.g. '@void/utils/api')
      '@void': path.resolve(__dirname, 'src'),
      // Ensure plugins use host's dependencies (avoid duplicate instances)
      'react': path.resolve(__dirname, 'node_modules/react'),
      'react-dom': path.resolve(__dirname, 'node_modules/react-dom'),
      'react-router-dom': path.resolve(__dirname, 'node_modules/react-router-dom'),
      'react-hot-toast': path.resolve(__dirname, 'node_modules/react-hot-toast'),
      'lucide-react': path.resolve(__dirname, 'node_modules/lucide-react'),
      // Also read by the server's audio render harness (server/lib/audio-render/harness.js), which loads
      // client/node_modules/tone/build/Tone.js to render Tone.js code offline, and copied into the build as the
      // audio preview frame's Tone.js (AudioPreviewPlayer.jsx); keep it a client dependency
      'tone': path.resolve(__dirname, 'node_modules/tone'),
      // Three.js packages for 3D visualization
      'three': path.resolve(__dirname, 'node_modules/three'),
      '@react-three/fiber': path.resolve(__dirname, 'node_modules/@react-three/fiber'),
      '@react-three/drei': path.resolve(__dirname, 'node_modules/@react-three/drei')
    }
  },
  // Allow imports from outside the client directory (for plugins)
  server: {
    port: 4480,
    // Loopback by default; set VITE_HOST=0.0.0.0 to expose the dev server (see docs/REMOTE-ACCESS.md)
    host: process.env.VITE_HOST || '127.0.0.1',
    fs: {
      allow: ['..']
    },
    // Configure HMR to connect to Vite's port when app is loaded via Express
    hmr: {
      port: 4480,
      host: 'localhost'
    },
    // Proxy API and WebSocket calls to Express server (use 127.0.0.1 for Windows IPv4/IPv6 compat)
    // xfwd: send X-Forwarded-For so the server sees LAN clients' real address, not this proxy's
    // loopback (owner-key auto-unlock is loopback-only)
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4420',
        changeOrigin: true,
        xfwd: true
      },
      '/socket.io': {
        target: 'http://127.0.0.1:4420',
        ws: true,
        xfwd: true
      },
      // Core wallet API and socket should hit the server (UI stays on Vite)
      '/wallet/api': {
        target: 'http://127.0.0.1:4420',
        changeOrigin: true,
        xfwd: true
      },
      '/wallet/socket.io': {
        target: 'http://127.0.0.1:4420',
        ws: true,
        xfwd: true
      }
    }
  },
  // Optimize dependencies for plugins and heavy libraries
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom', 'react-hot-toast', 'three', '@react-three/fiber', '@react-three/drei']
  },
  // Production build optimizations
  build: {
    // Disable source maps in production for faster builds
    sourcemap: false,
    // Reduce chunk size warnings threshold
    chunkSizeWarningLimit: 1000,
    // Ensure no watch mode during build
    watch: null
  }
})
