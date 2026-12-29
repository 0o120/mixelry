import { defineConfig } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { FOUR_DELIVERY, FOUR_URLS, MODEL_DELIVERY, MODEL_URLS } from './src/separation/model.ts'

const modelEndpoints = [
  ...Object.values(MODEL_URLS),
  MODEL_DELIVERY,
  ...Object.values(FOUR_URLS),
  FOUR_DELIVERY,
].join(' ')

// A batch can safely reuse an earlier render only when the rendering code
// and dependency versions also match. Keep source hashes platform-neutral.
const revision = createHash('sha256')
const modules = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((s) => s.endsWith('.ts'))
  .map((s) => 'src/' + s.replaceAll('\\', '/'))
  .sort()
for (const path of ['package-lock.json', ...modules])
  revision.update(path + '\0' + readFileSync(path, 'utf8').replaceAll('\r\n', '\n') + '\0')

export default defineConfig({
  define: { __MIXELRY_RENDER_BUILD__: JSON.stringify(revision.digest('hex')) },
  base: './',
  plugins: [
    react(),
    {
      // The generated preload table is substituted after hashing. Version
      // its owners along with the policy so existing offline tabs cannot
      // see a different dependency table under an old immutable URL.
      name: 'mixelry-preload-version',
      apply: 'build',
      augmentChunkHash(chunk) {
        if (chunk.dynamicImports.length) return 'direct-lazy-entry-v1'
      },
    },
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
    modulePreload: {
      // Keep the HTML and shared dependency hints. The dynamic import is
      // responsible for its own entry. A separate hint for that same URL
      // can finish with an error before the stylesheet is ready, causing
      // a second request during a recording.
      resolveDependencies(filename, dependencies, { hostType }) {
        return hostType === 'js' ? dependencies.filter((path) => path !== filename) : dependencies
      },
    },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'react-runtime', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
})
