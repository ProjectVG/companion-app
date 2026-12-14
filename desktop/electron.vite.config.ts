import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

const windows = ['app', 'overlay', 'call', 'ringing'] as const

/** 빌드 결과에만 CSP를 넣는다. 개발 서버는 HMR이 인라인 스크립트와 웹소켓을 쓴다. */
function csp(): Plugin {
  const base = ["default-src 'self' pack:", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' pack: data: blob:", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]
  return {
    name: 'companion-csp',
    apply: 'build',
    transformIndexHtml(html, context) {
      // 렌더러는 네트워크를 쓰지 않는다. 오버레이만 Live2D가 팩 파일을 fetch하고 Core(wasm)를 돌린다.
      const overlay = context.filename.replaceAll('\\', '/').includes('/overlay/')
      const policy = base
        .map((rule) => (overlay && rule === "script-src 'self'" ? "script-src 'self' 'wasm-unsafe-eval'" : rule))
        .concat(overlay ? "connect-src 'self' pack: data: blob:" : "connect-src 'none'")
        .join('; ')
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}">`)
    },
  }
}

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
        input: Object.fromEntries(windows.map((name) => [name, resolve(__dirname, `src/renderer/${name}/index.html`)])),
      },
    },
  },
})
