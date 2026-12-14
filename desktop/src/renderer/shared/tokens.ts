/** 디자인 토큰의 TS 원본(design-system.md). CSS 변수 tokens.css와 같은 값이어야 하고 시험이 맞춰 본다. */
export const colors = {
  light: {
    paper: '#F3F1EC', 'paper-raised': '#FBFAF7', 'paper-sunk': '#E9E6DF', ink: '#23292A', 'ink-soft': '#5B6461',
    'ink-faint': '#8A918E', line: '#D9D5CC', sage: '#3F6B5E', 'sage-tint': '#E1EAE5', amber: '#B7792B',
    you: '#2F4F6B', 'you-ink': '#F6F7F8', danger: '#A6402F', ok: '#3F6B5E',
  },
  dark: {
    paper: '#1C1F1D', 'paper-raised': '#252927', 'paper-sunk': '#161917', ink: '#E6E4DE', 'ink-soft': '#A6ADA9',
    'ink-faint': '#737A76', line: '#343937', sage: '#7FAE9F', 'sage-tint': '#24332E', amber: '#E0A65A',
    you: '#3E5E7A', 'you-ink': '#F2F4F6', danger: '#E48A78', ok: '#7FAE9F',
  },
} as const

export type ColorToken = keyof typeof colors.light

/** 글자로 겹쳐 쓰는 조합과 필요한 대비(본문 4.5, 큰 글자·보조 표시 3). */
export const textPairs: [ColorToken, ColorToken, number][] = [
  ['ink', 'paper', 4.5], ['ink', 'paper-raised', 4.5], ['ink', 'paper-sunk', 4.5], ['ink', 'sage-tint', 4.5],
  ['ink-soft', 'paper', 4.5], ['ink-soft', 'paper-raised', 4.5], ['ink-soft', 'paper-sunk', 4.5],
  ['you-ink', 'you', 4.5], ['sage', 'paper', 4.5], ['sage', 'paper-raised', 4.5],
  ['danger', 'paper', 4.5], ['danger', 'paper-raised', 4.5],
  ['amber', 'paper', 3], ['ink-faint', 'paper', 2.5],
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
