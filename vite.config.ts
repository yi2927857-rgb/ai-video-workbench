import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 前端开发服务器（:5173），/api 请求代理到本地 API 服务（:3001）
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    // Existing browser tabs can still lazy-load their old hashed chunks during
    // a frontend-only update. Clean old versions only in an explicit release.
    emptyOutDir: false,
  },
});
