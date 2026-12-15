import type { Plugin } from 'vite'

/** 창의 CSP(architecture.md 10절). 렌더러는 네트워크를 쓰지 않는다. 오버레이만 Live2D가 팩 파일을 fetch하고 Core(wasm)를 돌린다. */
export function policy(window: 'overlay' | 'other'): string {
  const overlay = window === 'overlay'
  return ["default-src 'self' pack:", overlay ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' pack: data: blob:", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'", overlay ? "connect-src 'self' pack: data: blob:" : "connect-src 'none'"].join('; ')
}

/** 빌드 결과에만 CSP를 넣는다. 개발 서버는 HMR이 인라인 스크립트와 웹소켓을 쓴다. */
export function csp(): Plugin {
  return {
    name: 'companion-csp',
    apply: 'build',
    transformIndexHtml(html, context) {
      // 통화 창도 캐릭터를 그린다.
      const window = /\/(overlay|call)\//.test(context.filename.replaceAll('\\', '/')) ? 'overlay' : 'other'
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy(window)}">`)
    },
  }
}
