/**
 * 모델을 거치지 않고 앱이 바로 보여 주거나 말하는 캐릭터의 문장(캐릭터 파일의 lines).
 * 캐릭터마다 말투가 다르므로 화면 코드에 적지 않는다. 없는 문장만 아래 기본값을 쓴다.
 */
export const DEFAULT_LINES = {
  /** 첫 화면의 소개. */
  intro: '',
  call_answer: '여보세요?',
  call_answer_asleep: '으응… 여보세요?',
  call_hold: '어, 잠깐만!',
  call_hold_done: '미안, 뭐 좀 하느라. 이제 됐어.',
  call_incoming: '여보세요, 나야.',
  call_nudge: '듣고 있어?',
  call_closing: '나 이제 좀 졸려… 이제 자자. 끊을까?',
  call_bye: '응, 잘 자.',
}

export type CharacterLines = typeof DEFAULT_LINES & { suggestions: string[] }

export const EMPTY_LINES: CharacterLines = { ...DEFAULT_LINES, suggestions: ['안녕, 오늘 뭐 했어?', '지금 뭐 해?'] }

/** 캐릭터 파일에서 읽은 값을 거른다. 글이 아니거나 빈 값은 기본값으로 둔다. */
export function readLines(raw: unknown): CharacterLines {
  const given = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  const lines: CharacterLines = { ...EMPTY_LINES }
  for (const key of Object.keys(DEFAULT_LINES) as (keyof typeof DEFAULT_LINES)[]) {
    const value = given[key]
    if (text(value)) lines[key] = value
  }
  const suggestions = Array.isArray(given.suggestions) ? given.suggestions.filter(text) : []
  if (suggestions.length) lines.suggestions = suggestions
  return lines
}
