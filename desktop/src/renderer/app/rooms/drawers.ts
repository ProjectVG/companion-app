/** 저장된 종류(kind, evidence)를 서랍의 칸으로 묶는다(characters.md 3.2). 저장 방식은 바꾸지 않는다. */
import type { Memory } from '../../../shared/ipc'

export interface Drawer {
  id: 'about' | 'us' | 'past' | 'play' | 'self' | 'archived'
  label: string
  memories: Memory[]
}

/** 기억의 종류. 검색 모델이 없을 때의 저장소는 직접 추가한 종류를 category에 둔다. */
export const kindOf = (memory: Memory): string => memory.category || memory.kind

export function drawerOf(memory: Memory): Drawer['id'] {
  if (memory.status === 'archived') return 'archived'
  if (memory.evidence === 'char_self') return 'self'
  const kind = kindOf(memory)
  // stated: 검색 모델이 없을 때의 저장소가 사용자가 말한 것에 붙이는 종류.
  if (kind === 'fact' || kind === 'preference' || kind === 'stated') return 'about'
  if (kind === 'relationship' || kind === 'promise' || kind === 'instruction') return 'us'
  if (kind === 'roleplay') return 'play'
  return 'past' // 사건, 일정, 모르는 종류
}

export function drawers(memories: Memory[]): Drawer[] {
  const all: Drawer[] = (([['about', '내 정보'], ['us', '관계'], ['past', '사건'], ['play', '역할극'],
    ['self', '캐릭터 정보'], ['archived', '보관함']]) as const).map(([id, label]) => ({ id, label, memories: [] }))
  for (const memory of memories) all.find((drawer) => drawer.id === drawerOf(memory))!.memories.push(memory)
  return all.filter((drawer) => drawer.id !== 'play' || drawer.memories.length > 0)
}

/** 사용자가 직접 추가한 기억: 관련 메시지가 없다. */
export const isWritten = (memory: Memory): boolean => memory.evidence === 'user_edit' && memory.source_seqs.length === 0
