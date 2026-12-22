import { describe, expect, it } from 'vitest'
import { pageOf, policy } from '../../csp'
import { isAvatarPage } from '../../src/main/windows/avatar-page'

describe('CSP', () => {
  it('문서별 정책이 그대로다', () => {
    expect(policy('other')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'"`)
    expect(policy('host')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'self'"`)
    expect(policy('overlay')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' pack: data: blob:"`)
    expect(policy('avatar')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' pack: data: blob:"`)
  })

  it('Live2D 권한은 오버레이와 아바타 문서에만 있다', () => {
    const at = (path: string) => pageOf(`C:\\app\\src\\renderer\\${path}`)
    expect([at('app\\index.html'), at('call\\index.html'), at('ringing\\index.html'), at('overlay\\index.html'),
      at('avatar\\avatar.html')]).toEqual(['host', 'host', 'other', 'overlay', 'avatar'])
    for (const page of ['host', 'other'] as const) expect(policy(page)).not.toMatch(/wasm|connect-src 'self'/)
  })

  it('어느 문서에도 원격 출처가 없다', () => {
    for (const page of ['other', 'host', 'overlay', 'avatar'] as const) {
      expect(policy(page)).not.toMatch(/https?:|wss?:|\*|'unsafe-eval'/)
    }
  })

  it('틀에는 그 창 옆의 아바타 문서만 들어간다', () => {
    const app = 'file:///C:/app/out/renderer/app/index.html'
    expect(isAvatarPage('file:///C:/app/out/renderer/avatar/avatar.html', app)).toBe(true)
    for (const url of ['file:///C:/app/out/renderer/overlay/index.html', 'file:///C:/other/avatar/avatar.html',
      'https://example.com/avatar/avatar.html', 'pack://pack/avatar/avatar.html', 'not a url']) {
      expect(isAvatarPage(url, app)).toBe(false)
    }
  })
})
