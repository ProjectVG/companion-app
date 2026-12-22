import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { colors, contrast, textPairs } from '../../src/renderer/shared/tokens'

const css = readFileSync(fileURLToPath(new URL('../../src/renderer/shared/tokens.css', import.meta.url)), 'utf8')

describe('디자인 토큰', () => {
  it('tokens.css와 tokens.ts의 색이 같다', () => {
    const [light, system, dark] = css.split(/@media[^{]*\{|:root\[data-theme='dark'\]/)
    for (const [block, theme] of [[light, colors.light], [system, colors.dark], [dark, colors.dark]] as const) {
      for (const [name, value] of Object.entries(theme)) expect(block).toContain(`--${name}: ${value};`)
    }
  })

  it.each(['light', 'dark'] as const)('%s 테마의 글자 조합이 대비 기준을 넘는다', (theme) => {
    for (const [front, back, minimum] of textPairs) {
      expect(contrast(colors[theme][front], colors[theme][back]), `${front} on ${back}`).toBeGreaterThanOrEqual(minimum)
    }
  })
})
