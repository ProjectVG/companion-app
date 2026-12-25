/** 디자인 토큰의 TS 원본(design-system.md). CSS 변수 tokens.css와 같은 값이어야 하고 시험이 맞춰 본다. */
export const colors = {
  light: {
    paper: '#F6F7FA', 'paper-raised': '#FFFFFF', 'paper-sunk': '#E9ECF2', ink: '#12151C',
    'ink-soft': '#555D6E', 'ink-faint': '#868EA0', line: '#D8DDE7', accent: '#1A56DB',
    'accent-tint': '#E3EBFD', 'accent-fill': '#1D5BF0', 'accent-ink': '#FFFFFF', amber: '#A86A00',
    you: '#1D4ED8', 'you-ink': '#FFFFFF', danger: '#C2362B', ok: '#1E7F55',
    'line-strong': '#7F879A', badge: '#F2B33D', 'badge-ink': '#12151C', 'danger-fill': '#C2362B',
  },
  dark: {
    paper: '#0B0C10', 'paper-raised': '#16181F', 'paper-sunk': '#060709', ink: '#F2F4F8',
    'ink-soft': '#A3A9B8', 'ink-faint': '#6B7283', line: '#252934', accent: '#5AA2FF',
    'accent-tint': '#1A2030', 'accent-fill': '#1D5BF0', 'accent-ink': '#FFFFFF', amber: '#F2B33D',
    you: '#1B4FD8', 'you-ink': '#FFFFFF', danger: '#FF7F76', ok: '#4CC38A',
    'line-strong': '#6B7283', badge: '#F2B33D', 'badge-ink': '#12151C', 'danger-fill': '#C2362B',
  },
} as const

export type ColorToken = keyof typeof colors.light

/** 겹쳐 쓰는 조합과 필요한 대비(글자 4.5, 입력칸·스위치의 테두리 3). ink-faint는 꺼짐과 장식에만 써서 넣지 않는다. */
export const textPairs: [ColorToken, ColorToken, number][] = [
  ['ink', 'paper', 4.5], ['ink', 'paper-raised', 4.5], ['ink', 'paper-sunk', 4.5], ['ink', 'accent-tint', 4.5],
  ['ink-soft', 'paper', 4.5], ['ink-soft', 'paper-raised', 4.5], ['ink-soft', 'paper-sunk', 4.5],
  ['you-ink', 'you', 4.5], ['accent-ink', 'accent-fill', 4.5], ['accent', 'paper', 4.5], ['accent', 'paper-raised', 4.5],
  ['danger', 'paper', 4.5], ['danger', 'paper-raised', 4.5],
  ['ink-soft', 'accent-tint', 4.5], ['accent', 'accent-tint', 4.5], ['accent', 'paper-sunk', 4.5], ['danger', 'accent-tint', 4.5],
  ['ok', 'paper-raised', 4.5], ['badge-ink', 'badge', 4.5], ['accent-ink', 'danger-fill', 4.5], ['amber', 'paper', 3],
  ['line-strong', 'paper', 3], ['line-strong', 'paper-raised', 3],
]

export function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((index) => {
      const value = parseInt(hex.slice(index, index + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (high + 0.05) / (low + 0.05)
}
