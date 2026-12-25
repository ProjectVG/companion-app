/** 설정 > 목소리·팩(screens.md 7절): 팩, 오버레이, 옷, 목소리. */
import type { AppInfo, MainState, StudyRequest } from '../../../shared/ipc'
import { josa } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { ask } from './api'

const PACK_ERRORS: Record<string, string> = {
  missing_pack_json: '폴더에 pack.json이 없어요.',
  format_unsupported: '이 앱이 읽지 못하는 팩 형식이에요.',
  path_escape: '팩 밖의 파일을 가리켜요.',
}

function packMessage(detail: string, name: string): string {
  if (detail === 'character_mismatch') return `pack.json의 character_id가 이 앱의 ${josa(name, '과/와')} 달라요.`
  if (PACK_ERRORS[detail]) return PACK_ERRORS[detail]
  if (detail.startsWith('file_missing:')) return `파일이 없어요: ${detail.slice(13)}`
  if (detail.startsWith('schema:')) return `형식이 맞지 않아요: ${detail.slice(7)}`
  return detail
}

const VOICE_STATUS: Record<MainState['voice']['phase'], string> = {
  off: '꺼져 있어요', unconfigured: '파이썬과 모델 위치를 골라 주세요', loading: '목소리를 준비하고 있어요',
  ready: '목소리가 준비됐어요', failed: '목소리를 켜지 못했어요',
}

const VOICE_ERRORS: Record<string, string> = {
  vram_low: '그래픽 메모리가 부족해요(여유 3GB 필요). 다른 프로그램을 끄고 다시 켜 주세요.',
  load_failed: '모델을 읽지 못했어요. 파이썬과 모델 위치를 확인해 주세요.',
  start_timeout: '시작이 너무 오래 걸려 멈췄어요.',
  spawn_failed: '파이썬을 실행하지 못했어요.',
}

type AppChanges = Extract<StudyRequest, { op: 'app.update' }>['changes']

export function CharacterTab({ state, onError }: { state: MainState; onError: (message: string) => void }) {
  const { app, pack, overlay, voice } = state
  const { character } = useNames()
  const change = (changes: AppChanges) => void ask({ op: 'app.update', changes }, onError)
  const run = (op: Extract<StudyRequest, { op: 'pack.choose' | 'pack.clear' | 'voice.choosePython' | 'voice.chooseExtra'
    | 'voice.chooseModel' | 'voice.chooseStt' }>['op']) => void ask({ op }, onError)

  return (
    <div>
      <section>
        <h2>캐릭터 팩</h2>
        {pack.status === 'ok' && (
          <p>{pack.name} {pack.version}{pack.rights && <><br /><span className="note">{pack.rights}</span></>}</p>
        )}
        {pack.status === 'invalid' && <p className="banner error">{packMessage(pack.detail ?? '', character)}</p>}
        {pack.status === 'none' && <p className="note">팩이 없으면 그림 없이 메시지만 써요.</p>}
        {pack.dir && <p className="note">{pack.dir}</p>}
        <div className="row">
          <button type="button" onClick={() => run('pack.choose')}>팩 폴더 고르기</button>
          {pack.dir && <button type="button" className="quiet" onClick={() => run('pack.clear')}>팩 빼기</button>}
        </div>
      </section>
      {state.features.together && <section>
        <h2>같이 있기</h2>
        <label>크기 {Math.round(overlay.scale * 100)}%
          <input type="range" min={0.6} max={1.4} step={0.05} value={overlay.scale}
            onChange={(event) => change({ overlayScale: Number(event.target.value) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={overlay.alwaysOnTop}
            onChange={(event) => change({ overlayOnTop: event.target.checked })} />
          다른 창 위에 띄우기
        </label>
        <label>옷
          <select value={overlay.outfit} onChange={(event) => change({ overlayOutfit: event.target.value })}>
            <option value="auto">하루에 맞춰 자동</option>
            {(pack.outfits ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <p className="note">부르기·돌려보내기 Ctrl+Alt+S · 바로 숨기기 Ctrl+Alt+H · 말 걸기 Ctrl+Alt+Space</p>
      </section>}
      <section>
        <h2>목소리</h2>
        <Voice app={app} change={change} run={run} />
        <p role="status" className="note">{VOICE_STATUS[voice.phase]}
          {voice.phase === 'failed' && ` · ${VOICE_ERRORS[voice.detail ?? ''] ?? voice.detail}`}
          {voice.phase === 'ready' && voice.tier === 'voice' && ' · 통화에는 그래픽 메모리가 더 필요해요'}</p>
        <label>음량 {Math.round(overlay.volume * 100)}%
          <input type="range" min={0} max={1} step={0.05} value={overlay.volume}
            onChange={(event) => change({ voiceVolume: Number(event.target.value) })} />
        </label>
        <label>말 속도 {overlay.speed.toFixed(2)}배
          <input type="range" min={0.9} max={1.1} step={0.05} value={overlay.speed}
            onChange={(event) => change({ voiceSpeed: Number(event.target.value) })} />
        </label>
      </section>
    </div>
  )
}

function Voice({ app, change, run }: {
  app: AppInfo
  change: (changes: AppChanges) => void
  run: (op: 'voice.choosePython' | 'voice.chooseExtra' | 'voice.chooseModel' | 'voice.chooseStt') => void
}) {
  const { character } = useNames()
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={app.voiceEnabled}
          onChange={(event) => change({ voiceEnabled: event.target.checked })} />
        {character}의 목소리 켜기 (NVIDIA 그래픽 카드 필요)
      </label>
      <div className="row">
        <button type="button" onClick={() => run('voice.choosePython')}>파이썬 고르기</button>
        <span className="note">{app.voicePython || '고르지 않음'}</span>
      </div>
      <div className="row">
        <button type="button" onClick={() => run('voice.chooseExtra')}>추가 코드 폴더</button>
        <span className="note">{app.voiceExtraPath || '없음'}</span>
      </div>
      <label>듣기 방식(통화)
        <select value={app.sttEngine} onChange={(event) => change({ sttEngine: event.target.value as 'openai' | 'local' })}>
          <option value="openai">OpenAI</option>
          <option value="local">내 PC</option>
        </select>
      </label>
      {app.sttEngine === 'openai' && <p className="note">통화 중 말한 녹음이 OpenAI로 전송되고 요금이 나가요.</p>}
      {app.sttEngine === 'local' && <>
        <div className="row">
          <button type="button" onClick={() => run('voice.chooseStt')}>듣기 모델 폴더</button>
          <span className="note">{app.sttModelDir || '고르지 않음'}</span>
        </div>
        <label>듣기 계산 방식
          <select value={app.sttComputeType} onChange={(event) =>
            change({ sttComputeType: event.target.value as 'int8_float16' | 'float16' })}>
            <option value="int8_float16">int8_float16 (기본)</option>
            <option value="float16">float16 (그래픽 메모리를 더 써요)</option>
          </select>
        </label>
      </>}
      <div className="row">
        <button type="button" onClick={() => run('voice.chooseModel')}>모델 폴더(팩에 없을 때)</button>
        <span className="note">{app.voiceModelDir || '팩 사용'}</span>
      </div>
      <label>화자 이름(팩에 없을 때)
        <input defaultValue={app.voiceSpeaker} onBlur={(event) => change({ voiceSpeaker: event.target.value.trim() })} />
      </label>
    </>
  )
}
