/** 전화 버튼. 못 거는 이유를 알려 주고, 캐릭터가 자고 있으면 한 번 더 묻는다. */
import { useState } from 'react'
import { CALL_BLOCK_TEXT, type CallBlock } from '../../shared/call'
import type { MainState } from '../../shared/ipc'
import { josa } from '../../shared/names'
import { Confirm } from '../shared/ui/Confirm'
import { Button, IconButton } from '../shared/ui/Button'
import { Strip } from '../shared/ui/Pane'
import type { SettingsPage } from './study/SettingsScreen'

export interface Dial {
  call(roomId: string, video: boolean): void
  /** 자는 시간이라 확인을 기다리는 통화. */
  asking: { roomId: string; video: boolean } | null
  confirm(): void
  cancel(): void
  /** 걸 수 없었던 방과 이유. */
  problem: { roomId: string; reason: Exclude<CallBlock, ''> } | null
  dismiss(): void
}

export function useDial(state: MainState | null): Dial {
  const [asking, setAsking] = useState<Dial['asking']>(null)
  const [problem, setProblem] = useState<Dial['problem']>(null)

  async function place(roomId: string, video: boolean) {
    const result = await window.companion.call!.dial(roomId, video)
    setProblem(result.ok ? null : { roomId, reason: (result.error.detail as Exclude<CallBlock, ''> | undefined) ?? 'failed' })
  }

  return {
    asking,
    problem,
    call: (roomId, video) => (state?.rooms[roomId]?.presence?.awake === false
      ? setAsking({ roomId, video }) : void place(roomId, video)),
    confirm: () => {
      const wanted = asking
      setAsking(null)
      if (wanted) void place(wanted.roomId, wanted.video)
    },
    cancel: () => setAsking(null),
    dismiss: () => setProblem(null),
  }
}

/** 못 거는 이유. 통화 중이면 누구와 하는 중인지 알려 준다. */
export function problemText(dial: Dial, state: MainState): string {
  if (!dial.problem) return ''
  const partner = state.rooms[state.call.roomId]?.name
  if (dial.problem.reason === 'busy' && partner) return `지금 ${josa(partner, '과/와')} 통화 중이에요. 종료한 후 다시 걸어 주세요`
  return CALL_BLOCK_TEXT[dial.problem.reason]
}

/** 자는 시간에 걸 때 묻는 창. 앱에 하나만 둔다. */
export function SleepConfirm({ dial, state }: { dial: Dial; state: MainState }) {
  if (!dial.asking) return null
  const name = state.rooms[dial.asking.roomId]?.name ?? ''
  return (
    <Confirm kind="primary" title={`${josa(name, '이/가')} 자고 있을 시간이에요. 전화를 걸까요?`} confirm="전화 걸기" onCancel={dial.cancel} onConfirm={dial.confirm}>
      <p>전화를 받으면 졸린 목소리로 말할 수 있어요.</p>
    </Confirm>
  )
}

/** 이유를 풀 수 있는 설정 쪽. */
const FIXES: Partial<Record<Exclude<CallBlock, ''>, { page: SettingsPage; label: string }>> = {
  voice_off: { page: 'voice', label: '음성 설정 열기' },
  stt_missing: { page: 'voice', label: '음성 설정 열기' },
  key_missing: { page: 'ai', label: 'AI 연결 열기' },
}

/** 전화를 걸지 못한 이유. 머리 아래 띠로 보인다. roomId가 없으면 어느 방에서 걸었든 보인다. */
export function DialProblem({ dial, state, roomId, onSettings }: {
  dial: Dial; state: MainState; roomId?: string; onSettings: (page: SettingsPage) => void
}) {
  if (!dial.problem || (roomId !== undefined && dial.problem.roomId !== roomId)) return null
  const fix = FIXES[dial.problem.reason]
  return (
    <Strip tone="warn" testId="dial-problem" actions={(
      <>
        <Button kind="quiet" onClick={dial.dismiss}>닫기</Button>
        {fix && <Button kind="primary" onClick={() => { dial.dismiss(); onSettings(fix.page) }}>{fix.label}</Button>}
      </>
    )}>{problemText(dial, state)}</Strip>
  )
}

export function CallButtons({ dial, state, roomId }: { dial: Dial; state: MainState; roomId: string }) {
  // 메모리가 모자라면 흐리게 두고, 눌렀을 때 이유를 알려 준다(다른 이유와 같다).
  const short = state.call.blocked === 'vram' || undefined
  return (
    <>
      <IconButton icon="phone" label="음성 통화" title={short ? CALL_BLOCK_TEXT.vram : '음성 통화'} aria-disabled={short}
        onClick={() => dial.call(roomId, false)} />
      {state.features.video && (
        <IconButton icon="video" label="영상 통화" title={short ? CALL_BLOCK_TEXT.vram : '영상 통화'} aria-disabled={short}
          onClick={() => dial.call(roomId, true)} />
      )}
    </>
  )
}
