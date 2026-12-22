import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'
import { csp } from './csp'

const windows = ['app', 'overlay', 'call', 'ringing'] as const

export default defineConfig({
  main: {},
  preload: {
    build: {
      // sandbox preload는 다른 청크를 require할 수 없어 창마다 한 파일로 묶는다.
      isolatedEntries: true,
      externalizeDeps: false,
      rollupOptions: {
        input: Object.fromEntries(windows.map((name) => [name, resolve(__dirname, `src/preload/${name}.ts`)])),
      },
    },
  },
  renderer: {
    plugins: [react(), csp()],
    publicDir: resolve(__dirname, 'vendor/renderer-public'),
    build: {
      rollupOptions: {
        input: {
          ...Object.fromEntries(windows.map((name) => [name, resolve(__dirname, `src/renderer/${name}/index.html`)])),
          // 창이 아니라 앱·통화 창이 틀로 넣는 문서.
          avatar: resolve(__dirname, 'src/renderer/avatar/avatar.html'),
        },
      },
    },
  },
})
