import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const socketServerUrl = env.VITE_SOCKET_URL || env.SOCKET_SERVER_URL || ''

  return {
    plugins: [react()],
    define: {
      __SOCKET_SERVER_URL__: JSON.stringify(socketServerUrl),
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api': {
          target: 'http://localhost:3001',
          ws: true,
          changeOrigin: true,
        },
      },
    },
  }
})
