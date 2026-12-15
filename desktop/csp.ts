import type { Plugin } from 'vite'

export type Page = 'overlay' | 'avatar' | 'host' | 'other'

/**
 * 문서별 CSP(architecture.md 10절, r0-decisions 2절). 렌더러는 네트워크를 쓰지 않는다.
 * 오버레이와 아바타 문서만 Live2D가 팩 파일을 fetch하고 Core(wasm)를 돌린다.
 * 아바타를 담는 창(host: 앱·통화)은 그 문서를 틀로 넣는 것만 연다. 어느 문서인지는 메인이 지킨다.
 */
export function policy(page: Page): string {
  const live2d = page === 'overlay' || page === 'avatar'
  return ["default-src 'self' pack:", live2d ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' pack: data: blob:", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'", live2d ? "connect-src 'self' pack: data: blob:" : "connect-src 'none'",
    ...(page === 'host' ? ["frame-src 'self'"] : [])].join('; ')
}

export function pageOf(filename: string): Page {
  // 위쪽 경로에 같은 이름의 폴더가 있을 수 있어, 문서가 바로 놓인 폴더만 본다.
  const [folder, file] = filename.replaceAll('\\', '/').split('/').slice(-2)
  if (folder === 'avatar' && file === 'avatar.html') return 'avatar'
  if (folder === 'overlay') return 'overlay'
  return folder === 'app' || folder === 'call' ? 'host' : 'other'
}

/** 빌드 결과에만 CSP를 넣는다. 개발 서버는 HMR이 인라인 스크립트와 웹소켓을 쓴다. */
export function csp(): Plugin {
  return {
    name: 'companion-csp',
    apply: 'build',
    transformIndexHtml(html, context) {
      return html.replace('<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy(pageOf(context.filename))}">`)
    },
  }
}
