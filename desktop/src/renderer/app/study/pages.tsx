/** 설정의 여섯 쪽(ui-quality.md 3.4의 옮김 표). 바꾸면 바로 저장하고, 결과는 바꾼 줄에 보인다. */
import { useState } from 'react'
import type { AppInfo, EngineSettings, MainState, StudyRequest } from '../../../shared/ipc'
import { APP_NAME_MAX, DEFAULT_APP_NAME, josa, validAppName } from '../../../shared/names'
import { useNames } from '../../shared/names'
import { Button } from '../../shared/ui/Button'
import { Confirm } from '../../shared/ui/Confirm'
import { NumberInput, Segmented, Select, Slider, Switch, TextInput, TimeRange } from '../../shared/ui/controls'
import { Fold, Group, SettingRow, StateText } from '../../shared/ui/Rows'
import { ModelsPanel } from '../ModelsPanel'
import { attempt } from './api'
import { ConnectionForm } from './ConnectionForm'
import { NameField, nameError } from './NameField'

type AppChanges = Extract<StudyRequest, { op: 'app.update' }>['changes']
export type EngineChanges = Extract<StudyRequest, { op: 'engine.update' }>['changes']

/** 모든 친구가 함께 쓰는 엔진 설정. 엔진이 준비되기 전에는 null이라 줄을 꺼 두고 이유를 적는다. */
export interface Shared {
  settings: EngineSettings | null
  /** 읽지 못한 이유. */
  error: string
  update: (changes: EngineChanges) => Promise<string | null>
}

const change = (changes: AppChanges) => attempt({ op: 'app.update', changes })
const waiting = (shared: Shared) => shared.error || '친구들과 연결되면 바꿀 수 있어요.'

/** 저장할 곳을 고르는 창을 닫으면 "저장됨"을 보이지 않는다. */
async function exported(op: 'data.export' | 'diagnostics.export', done: (text: string) => void): Promise<void> {
  const result = await window.companion.study!.request({ op })
  if (!result.ok) done(result.error.userMessage)
  else if (result.data) done('내보냈어요.')
}

// ---- 일반 ----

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

const THEMES = [{ value: 'system', label: '시스템' }, { value: 'light', label: '밝게' }, { value: 'dark', label: '어둡게' }] as const

export function GeneralPage({ state }: { state: MainState }) {
  const { app, pack, overlay } = state
  const { character } = useNames()
  async function rename(appName: string | null) {
    const result = await window.companion.study!.request({ op: 'app.update', changes: { appName } })
    return result.ok ? null : nameError(result.error)
  }
  return (
    <>
      <Group title="앱">
        <NameField label="앱 이름" desc={`Windows 앱 목록에는 ${DEFAULT_APP_NAME}로 보여요.`} value={app.appName}
          validate={validAppName} invalid={nameError(undefined, APP_NAME_MAX)} save={rename} />
        <SettingRow name="테마" wide>
          {(save) => <Segmented value={app.theme} options={THEMES} onChange={(theme) => void save(change({ theme }))} />}
        </SettingRow>
      </Group>
      <Group title="캐릭터 팩">
        <SettingRow name="팩 폴더" desc={pack.status === 'none' ? '팩이 없으면 그림 없이 메시지만 써요.' : (
          <>
            {pack.status === 'ok' && <span className="line">{pack.name} {pack.version}</span>}
            {pack.status === 'invalid' && <span className="line bad" role="alert">{packMessage(pack.detail ?? '', character)}</span>}
            {pack.status === 'ok' && pack.rights && <span className="line">{pack.rights}</span>}
            {pack.dir && <span className="line">{pack.dir}</span>}
          </>
        )} wide>
          {(save) => (
            <>
              {pack.dir && <Button kind="quiet" onClick={() => void save(attempt({ op: 'pack.clear' }), true)}>팩 빼기</Button>}
              <Button onClick={() => void save(attempt({ op: 'pack.choose' }), true)}>폴더 고르기</Button>
            </>
          )}
        </SettingRow>
      </Group>
      {state.features.together && (
        <Group title="같이 있기" foot="부르기·돌려보내기 Ctrl+Alt+S · 바로 숨기기 Ctrl+Alt+H · 말 걸기 Ctrl+Alt+Space">
          <SettingRow name="크기">
            {(save) => <Slider min={0.6} max={1.4} step={0.05} value={overlay.scale} text={`${Math.round(overlay.scale * 100)}%`}
              onChange={(overlayScale) => void save(change({ overlayScale }))} />}
          </SettingRow>
          <SettingRow name="다른 창 위에 띄우기">
            {(save) => <Switch checked={overlay.alwaysOnTop} onChange={(overlayOnTop) => void save(change({ overlayOnTop }))} />}
          </SettingRow>
          <SettingRow name="옷">
            {(save) => <Select value={overlay.outfit} onChange={(overlayOutfit) => void save(change({ overlayOutfit }))}
              options={[{ value: 'auto', label: '하루에 맞춰 자동' }, ...(pack.outfits ?? []).map((name) => ({ value: name, label: name }))]} />}
          </SettingRow>
        </Group>
      )}
    </>
  )
}

// ---- 알림 ----

export function NotifyPage({ state, shared }: { state: MainState; shared: Shared }) {
  const { app, call } = state
  const { character } = useNames()
  const proactive = shared.settings?.proactive
  const ringSound = async (on: boolean) => {
    const result = await window.companion.call!.prefs({ ringSound: on })
    return result.ok ? null : result.error.userMessage
  }
  return (
    <>
      <Group title="알림 받기" foot="한 친구의 알림만 끄려면 그 친구의 프로필에서 바꿔요.">
        <SettingRow name="방해 금지" desc="켜 두면 알림도 전화벨도 울리지 않아요.">
          {(save) => <Switch checked={app.doNotDisturb} onChange={(doNotDisturb) => void save(change({ doNotDisturb }))} />}
        </SettingRow>
        <SettingRow name="메시지 내용 보이기" desc="끄면 알림에 메시지 내용이 나오지 않아요.">
          {(save) => <Switch checked={app.notificationPreview} onChange={(notificationPreview) => void save(change({ notificationPreview }))} />}
        </SettingRow>
        <SettingRow name="전화 벨소리">
          {(save) => <Switch checked={call.prefs.ringSound} onChange={(on) => void save(ringSound(on))} />}
        </SettingRow>
        {state.features.feed && (
          <SettingRow name="새 글 알림" desc={`${josa(character, '이/가')} 새 글을 올리면 알려요.`}>
            {(save) => <Switch checked={app.feedNotification} onChange={(feedNotification) => void save(change({ feedNotification }))} />}
          </SettingRow>
        )}
      </Group>
      <Group title="조용한 시간" foot="전화가 오는 시간은 친구마다 프로필에서 정해요.">
        <SettingRow name="먼저 메시지 보내지 않기" desc={proactive ? '이 시간에는 친구들이 먼저 말을 걸지 않아요.' : waiting(shared)} off={!proactive} wide>
          {(save) => <TimeRange name="조용한 시간" from={proactive?.quiet_start ?? ''} to={proactive?.quiet_end ?? ''} disabled={!proactive} save={save}
            commit={({ from, to }) => shared.update({ proactive: { ...(from && { quiet_start: from }), ...(to && { quiet_end: to }) } })} />}
        </SettingRow>
      </Group>
    </>
  )
}

// ---- 목소리와 통화 ----

const VOICE_STATUS: Record<MainState['voice']['phase'], { tone: 'ok' | 'wait' | 'bad' | 'off'; text: string }> = {
  off: { tone: 'off', text: '꺼짐' }, unconfigured: { tone: 'wait', text: '설정이 더 필요해요' }, loading: { tone: 'wait', text: '준비하는 중' },
  ready: { tone: 'ok', text: '준비됨' }, failed: { tone: 'bad', text: '켜지 못했어요' },
}
export const voiceText = (voice: MainState['voice']): string => VOICE_STATUS[voice.phase].text

const VOICE_ERRORS: Record<string, string> = {
  vram_low: '그래픽 메모리가 부족해요(여유 3GB 필요). 다른 프로그램을 끄고 다시 켜 주세요.',
  load_failed: '모델을 읽지 못했어요. 아래 고급에서 파이썬과 모델 위치를 확인해 주세요.',
  start_timeout: '시작이 너무 오래 걸려 멈췄어요.',
  spawn_failed: '파이썬을 실행하지 못했어요. 아래 고급에서 위치를 확인해 주세요.',
}

function voiceDesc({ phase, detail, tier }: MainState['voice']): string {
  if (phase === 'unconfigured') return '아래 고급에서 파이썬과 모델 위치를 골라 주세요.'
  if (phase === 'failed') return VOICE_ERRORS[detail ?? ''] ?? detail ?? '잠시 뒤 다시 켜 주세요.'
  if (phase === 'ready' && tier === 'voice') return '통화에는 그래픽 메모리가 더 필요해요.'
  return 'NVIDIA 그래픽 카드가 필요해요.'
}

export function VoicePage({ state }: { state: MainState }) {
  const { app, voice, overlay } = state
  const local = app.sttEngine === 'local'
  // 고급에 있는 값 때문에 목소리나 통화를 쓸 수 없으면 펼쳐 둔다.
  const needed = voice.phase === 'unconfigured' || (voice.phase === 'failed' && voice.detail !== 'vram_low') || (local && !app.sttModelDir)
  return (
    <>
      <Group title="목소리">
        <SettingRow name="목소리 켜기" desc={voice.phase === 'failed' ? <span className="bad">{voiceDesc(voice)}</span> : voiceDesc(voice)}>
          {(save) => (
            <>
              <span role="status"><StateText tone={VOICE_STATUS[voice.phase].tone}>{voiceText(voice)}</StateText></span>
              <Switch checked={app.voiceEnabled} onChange={(voiceEnabled) => void save(change({ voiceEnabled }))} />
            </>
          )}
        </SettingRow>
        <SettingRow name="음량">
          {(save) => <Slider min={0} max={1} step={0.05} value={overlay.volume} text={`${Math.round(overlay.volume * 100)}%`}
            onChange={(voiceVolume) => void save(change({ voiceVolume }))} />}
        </SettingRow>
        <SettingRow name="말 속도">
          {(save) => <Slider min={0.9} max={1.1} step={0.05} value={overlay.speed} text={`${overlay.speed.toFixed(2)}배`}
            onChange={(voiceSpeed) => void save(change({ voiceSpeed }))} />}
        </SettingRow>
      </Group>
      <Group title="통화">
        <SettingRow name="듣기 방식" desc={!local ? (app.hasKey ? '통화 중 말한 녹음이 OpenAI로 전송되고 요금이 나가요.' : 'OpenAI로 들으려면 AI 연결에서 API 키를 넣어 주세요.')
          : app.sttModelDir ? '이 PC에서 알아들어요. 녹음을 밖으로 보내지 않아요.' : '아래 고급에서 듣기 모델 폴더를 골라 주세요.'}>
          {(save) => <Select value={app.sttEngine} onChange={(sttEngine) => void save(change({ sttEngine }))}
            options={[{ value: 'openai', label: 'OpenAI' }, { value: 'local', label: '내 PC' }]} />}
        </SettingRow>
      </Group>
      <Group title="고급">
        <Fold name="목소리 실행 환경" desc="직접 설치한 파이썬과 모델을 쓸 때만 바꿔요." show={needed}>
          <Folder name="파이썬" path={app.voicePython} none="고르지 않음" op="voice.choosePython" />
          <Folder name="추가 코드 폴더" path={app.voiceExtraPath} none="없음" op="voice.chooseExtra" />
          <Folder name="모델 폴더" desc="팩에 목소리가 없을 때 써요." path={app.voiceModelDir} none="팩 사용" op="voice.chooseModel" />
          <SettingRow name="화자 이름" desc="팩에 목소리가 없을 때 써요." wide>
            {(save) => <TextInput value={app.voiceSpeaker} save={save} commit={(name) => change({ voiceSpeaker: name.trim() })} />}
          </SettingRow>
          {local && (
            <>
              <Folder name="듣기 모델 폴더" path={app.sttModelDir} none="고르지 않음" op="voice.chooseStt" />
              <SettingRow name="듣기 계산 방식" desc="float16은 그래픽 메모리를 더 써요.">
                {(save) => <Select value={app.sttComputeType} onChange={(sttComputeType) => void save(change({ sttComputeType }))}
                  options={[{ value: 'int8_float16', label: 'int8_float16 (기본)' }, { value: 'float16', label: 'float16' }]} />}
              </SettingRow>
            </>
          )}
        </Fold>
      </Group>
    </>
  )
}

function Folder({ name, desc, path, none, op }: {
  name: string; desc?: string; path: AppInfo['voicePython']; none: string
  op: 'voice.choosePython' | 'voice.chooseExtra' | 'voice.chooseModel' | 'voice.chooseStt'
}) {
  return (
    <SettingRow name={name} desc={desc}>
      {(save) => (
        <>
          <span className="path" title={path || undefined}><bdi>{path || none}</bdi></span>
          <Button aria-label={`${name} ${path ? '바꾸기' : '고르기'}`} onClick={() => void save(attempt({ op }), true)}>{path ? '바꾸기' : '고르기'}</Button>
        </>
      )}
    </SettingRow>
  )
}

// ---- AI 연결 ----

export function AiPage({ state, shared }: { state: MainState; shared: Shared }) {
  const usage = shared.settings?.usage
  return (
    <>
      <ConnectionForm app={state.app} />
      <Group title="사용량">
        <SettingRow name="하루 모델 호출 상한" desc={usage ? '넘으면 다음 날까지 답하지 않아요.' : waiting(shared)} off={!usage}>
          {(save) => <NumberInput min={0} max={100_000} unit="번" value={usage?.daily_call_limit ?? null} disabled={!usage} save={save}
            commit={(daily_call_limit) => shared.update({ usage: { daily_call_limit } })} />}
        </SettingRow>
      </Group>
      <ModelsPanel models={state.models} />
    </>
  )
}

// ---- 데이터 ----

const WIPE_PHRASE = '모두 지우기'

export function DataPage() {
  const [data, setData] = useState('')
  const [diagnostics, setDiagnostics] = useState('')
  const [wiping, setWiping] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <Group title="내 데이터">
        <SettingRow name="데이터 내보내기" desc="모든 친구의 대화와 기억을 파일로 저장해요.">
          <span className="unit" role="status">{data}</span>
          <Button aria-label="데이터 내보내기" onClick={() => void exported('data.export', setData)}>내보내기</Button>
        </SettingRow>
        <SettingRow name="데이터 폴더">
          {(save) => <Button aria-label="데이터 폴더 열기" onClick={() => void save(attempt({ op: 'folder.open' }), true)}>폴더 열기</Button>}
        </SettingRow>
        <SettingRow name="진단 내보내기" desc="문제를 알릴 때 써요. 로그, 설정, 버전, 사용량 요약만 들어가고 대화와 API 키는 넣지 않아요.">
          <span className="unit" role="status">{diagnostics}</span>
          <Button aria-label="진단 내보내기" onClick={() => void exported('diagnostics.export', setDiagnostics)}>내보내기</Button>
        </SettingRow>
      </Group>
      <Group title="되돌릴 수 없는 동작">
        <SettingRow name="모두 지우기" desc={error ? <span className="bad" role="alert">{error}</span> : '모든 친구의 대화와 기억, 설정이 사라져요.'}>
          <Button kind="danger" onClick={() => { setError(''); setWiping(true) }}>모두 지우기…</Button>
        </SettingRow>
      </Group>
      {wiping && <Wipe onClose={() => setWiping(false)} onError={setError} />}
    </>
  )
}

function Wipe({ onClose, onError }: { onClose: () => void; onError: (message: string) => void }) {
  const [phrase, setPhrase] = useState('')
  const [clearKey, setClearKey] = useState(false)
  async function wipe() {
    const error = await attempt({ op: 'data.wipe', clearKey })
    if (error) onError(error)
    onClose()
  }
  return (
    <Confirm title="모두 지울까요?" confirm="지우기" disabled={phrase !== WIPE_PHRASE} onCancel={onClose} onConfirm={() => void wipe()}>
      <p>모든 친구의 대화와 기억, 설정을 지우고 처음 상태로 돌려요. 되돌릴 수 없어요. 검색 모델은 남아요. 필요하면 먼저 데이터를 내보내 주세요.</p>
      <label className="check">
        <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />
        API 키도 지우고 처음부터 시작
      </label>
      <label className="field">확인하려면 “{WIPE_PHRASE}”를 입력해 주세요.
        <input value={phrase} onChange={(event) => setPhrase(event.target.value)} />
      </label>
    </Confirm>
  )
}

// ---- 정보 ----

export const aiNotice = (name: string, feed: boolean): string =>
  `${name}의 말은 AI 모델이 만들어요. ${name}의 ${feed ? 'SNS와 사진은' : '사진은'} 이 앱 안에서만 보여요.`

export function InfoPage({ state }: { state: MainState }) {
  return (
    <>
      <Group title="앱">
        <SettingRow name={DEFAULT_APP_NAME} desc={`버전 ${state.app.version}`}>
          {(save) => <Button onClick={() => void save(attempt({ op: 'releases.open' }), true)}>새 버전 확인</Button>}
        </SettingRow>
      </Group>
      <Group title="AI 안내"><p className="prose">{aiNotice('친구들', state.features.feed)}</p></Group>
      <Group title="라이선스">
        <Fold name="사용한 오픈소스와 글꼴">
          <dl className="licenses">
            <dt>MIT</dt><dd>Electron, React, PixiJS, zod, koffi, TanStack Virtual</dd>
            <dt>OFL 1.1</dt><dd>Pretendard 글꼴</dd>
            <dt>ISC</dt><dd>Lucide 아이콘</dd>
            <dt>MIT, Apache-2.0</dt><dd>bge-m3, bge-reranker-v2-m3</dd>
          </dl>
        </Fold>
      </Group>
    </>
  )
}
