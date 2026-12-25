/** 메시지 머리글의 전화 버튼. 못 거는 이유를 알려 주고, 캐릭터가 자고 있으면 한 번 더 묻는다. */
import { useState } from 'react'
import { CALL_BLOCK_TEXT, type CallBlock } from '../../shared/call'
import type { MainState } from '../../shared/ipc'
import { josa } from '../../shared/names'
import { useNames } from '../shared/names'
import { Confirm } from '../shared/ui/Confirm'
import { Icon } from '../shared/ui/Icon'

export interface Dial {
  call(video: boolean): void
  /** 자는 시간이라 확인을 기다리는 통화(영상 여부). */
  asking: boolean | null
  confirm(): void
  cancel(): void
  problem: Exclude<CallBlock, ''> | ''
  dismiss(): void
}

export function useDial(state: MainState | null): Dial {
  const [asking, setAsking] = useState<boolean | null>(null)
  const [problem, setProblem] = useState<Dial['problem']>('')

  async function place(video: boolean) {
    const result = await window.companion.call!.dial(video)
    setProblem(result.ok ? '' : (result.error.detail as Dial['problem'] | undefined) ?? 'failed')
  }

  return {
    asking,
    problem,
    call: (video) => (state?.presence.current?.awake === false ? setAsking(video) : void place(video)),
    confirm: () => {
      const video = asking ?? false
      setAsking(null)
      void place(video)
    },
    cancel: () => setAsking(null),
    dismiss: () => setProblem(''),
  }
}

export function CallButtons({ dial, state, onSettings }: { dial: Dial; state: MainState; onSettings: () => void }) {
  // 메모리가 모자라면 버튼을 끄고 이유를 보여 준다. 다른 이유는 누르면 알려 준다.
  const short = state.call.blocked === 'vram'
  const { character } = useNames()
  return (
    <div className="row call-buttons">
      <button type="button" className="quiet iconbtn" disabled={short} aria-label="음성 통화"
        title={short ? CALL_BLOCK_TEXT.vram : '음성 통화'} onClick={() => dial.call(false)}><Icon name="phone" size={20} /></button>
      {state.features.video && (
        <button type="button" className="quiet iconbtn" disabled={short} aria-label="영상 통화"
          title={short ? CALL_BLOCK_TEXT.vram : '영상 통화'} onClick={() => dial.call(true)}><Icon name="video" size={20} /></button>
      )}
      {short && <span className="note">{CALL_BLOCK_TEXT.vram}</span>}
      {dial.problem && dial.problem !== 'vram' && (
        <span className="note" role="status">
          {CALL_BLOCK_TEXT[dial.problem]}
          {(dial.problem === 'voice_off' || dial.problem === 'stt_missing' || dial.problem === 'key_missing') && (
            <button type="button" className="quiet" onClick={() => { dial.dismiss(); onSettings() }}>설정 열기</button>
          )}
        </span>
      )}
      {dial.asking !== null && (
        <Confirm title={`${josa(character, '이/가')} 자고 있을 시간이에요. 그래도 걸까요?`} confirm="걸기" onCancel={dial.cancel} onConfirm={dial.confirm}>
          <p>자다가 받으면 조금 졸린 목소리예요.</p>
        </Confirm>
      )}
    </div>
  )
}
