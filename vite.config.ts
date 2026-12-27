import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { MODEL_DELIVERY, MODEL_URLS } from './src/separation/model'

const modelEndpoints = [...Object.values(MODEL_URLS), MODEL_DELIVERY].join(' ')

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'local-media-policy',
      apply: 'build',
      transformIndexHtml(html) {
        return html.replace(
          '<head>',
          `<head>
        <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self' blob: data: ${modelEndpoints}; media-src 'self' blob:; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'">`,
        )
      },
    },
  ],
  worker: { format: 'es' },
  server: {
    host: '127.0.0.1',
    fs: {
      deny: [
        '**/.env*',
        '**/.git/**',
        '**/artifacts/**',
        '**/test-results/**',
        '**/tests/**',
        '**/.*-data/**',
        '**/*.{mixelry,wav,mp3,flac,zip,mp4,m4a,ogg,key,pem}',
      ],
    },
  },
  preview: { host: '127.0.0.1' },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'react-runtime', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
})
