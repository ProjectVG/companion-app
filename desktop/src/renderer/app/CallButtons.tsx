/** 전화 버튼. 못 거는 이유를 알려 주고, 캐릭터가 자고 있으면 한 번 더 묻는다. */
import { useState } from 'react'
import { CALL_BLOCK_TEXT, type CallBlock } from '../../shared/call'
import type { MainState } from '../../shared/ipc'
import { josa } from '../../shared/names'
import { Confirm } from '../shared/ui/Confirm'
import { Icon } from '../shared/ui/Icon'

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
  if (dial.problem.reason === 'busy' && partner) return `지금 ${josa(partner, '과/와')} 통화 중이에요. 끊고 다시 걸어 주세요`
  return CALL_BLOCK_TEXT[dial.problem.reason]
}

/** 자는 시간에 걸 때 묻는 창. 앱에 하나만 둔다. */
export function SleepConfirm({ dial, state }: { dial: Dial; state: MainState }) {
  if (!dial.asking) return null
  const name = state.rooms[dial.asking.roomId]?.name ?? ''
  return (
    <Confirm title={`${josa(name, '이/가')} 자고 있을 시간이에요. 그래도 걸까요?`} confirm="걸기" onCancel={dial.cancel} onConfirm={dial.confirm}>
      <p>자다가 받으면 조금 졸린 목소리예요.</p>
    </Confirm>
  )
}

export function CallButtons({ dial, state, roomId, onSettings }: {
  dial: Dial; state: MainState; roomId: string; onSettings: () => void
}) {
  // 메모리가 모자라면 버튼을 끄고 이유를 보여 준다. 다른 이유는 누르면 알려 준다.
  const short = state.call.blocked === 'vram'
  const problem = dial.problem?.roomId === roomId ? dial.problem.reason : ''
  return (
    <div className="row call-buttons">
      <button type="button" className="quiet iconbtn" disabled={short} aria-label="음성 통화"
        title={short ? CALL_BLOCK_TEXT.vram : '음성 통화'} onClick={() => dial.call(roomId, false)}><Icon name="phone" size={20} /></button>
      {state.features.video && (
        <button type="button" className="quiet iconbtn" disabled={short} aria-label="영상 통화"
          title={short ? CALL_BLOCK_TEXT.vram : '영상 통화'} onClick={() => dial.call(roomId, true)}><Icon name="video" size={20} /></button>
      )}
      {short && <span className="note">{CALL_BLOCK_TEXT.vram}</span>}
      {problem && problem !== 'vram' && (
        <span className="note" role="status">
          {problemText(dial, state)}
          {(problem === 'voice_off' || problem === 'stt_missing' || problem === 'key_missing') && (
            <button type="button" className="quiet" onClick={() => { dial.dismiss(); onSettings() }}>설정 열기</button>
          )}
        </span>
      )}
    </div>
  )
}
