import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = `http://localhost:${process.env.SERVER_PORT ?? 8787}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // 同じWi-Fi内のスマホからQRで参加できるようにする
    port: 5173,
    proxy: {
      '/api': target,
      '/media': target,
      '/ws': { target, ws: true },
    },
  },
});
