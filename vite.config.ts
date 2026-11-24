import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss()],
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      'process.env.VOICESTUDIO_URL': JSON.stringify(env.VOICESTUDIO_URL || 'http://localhost:3900'),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      proxy: {
        '/api/voicestudio': {
          target: env.VOICESTUDIO_URL || 'http://127.0.0.1:3900',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/voicestudio/, ''),
        },
      },
    },
  };
});
