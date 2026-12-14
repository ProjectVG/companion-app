import { describe, expect, it } from 'vitest'
import { policy } from '../../csp'

describe('CSP', () => {
  it('창별 정책이 그대로다', () => {
    expect(policy('other')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'"`)
    expect(policy('overlay')).toMatchInlineSnapshot(`"default-src 'self' pack:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' pack: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' pack: data: blob:"`)
  })

  it('어느 창에도 원격 출처가 없다', () => {
    for (const window of ['other', 'overlay'] as const) expect(policy(window)).not.toMatch(/https?:|wss?:|\*|'unsafe-eval'/)
  })
})
