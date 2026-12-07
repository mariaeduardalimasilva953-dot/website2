import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const maxAudioBytes = process.env.VERCEL === '1' ? 4 * 1024 * 1024 : 20 * 1024 * 1024;

export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.VITE_AUDIO_MAX_BYTES': JSON.stringify(maxAudioBytes)
  },
  server: { port: 5173 }
});
