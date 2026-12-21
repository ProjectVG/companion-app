/** 말을 TTS 문장 단위로 나눈다. 음성 서버 상한은 120자다. */
export const MAX_SENTENCE = 120

const END = /[.!?…~。！？]+["')\]]*(\s|$)|\n+/g

export function cut(text: string): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > MAX_SENTENCE) {
    const head = rest.slice(0, MAX_SENTENCE)
    const comma = Math.max(head.lastIndexOf(','), head.lastIndexOf('，'))
    const at = comma > MAX_SENTENCE / 3 ? comma + 1 : head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : MAX_SENTENCE
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}

/** 끝난 문장들과, 아직 끝나지 않은 나머지. */
export function splitSentences(text: string): { done: string[]; rest: string } {
  const done: string[] = []
  let last = 0
  for (const match of text.matchAll(END)) {
    const end = match.index + match[0].length
    done.push(...cut(text.slice(last, end)))
    last = end
  }
  return { done, rest: text.slice(last) }
}

/** 흐르는 초안에서 새로 끝난 문장만, 확정본에서 남은 것 전부를 한 번씩 내준다. */
export class SentenceFeeder {
  private readonly taken = new Map<string, number>()

  take(key: string, text: string, final: boolean): string[] {
    const { done, rest } = splitSentences(text)
    const all = final && rest.trim() ? [...done, ...cut(rest)] : done
    const from = this.taken.get(key) ?? 0
    if (all.length > from) this.taken.set(key, all.length)
    return all.slice(from)
  }
}
