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
const waiting = (shared: Shared) => shared.error || '연결된 후 변경할 수 있어요.'

/** 저장할 곳을 고르는 창을 닫으면 "저장됨"을 보이지 않는다. */
async function exported(op: 'data.export' | 'diagnostics.export', done: (text: string) => void): Promise<void> {
  const result = await window.companion.study!.request({ op })
  if (!result.ok) done(result.error.userMessage)
  else if (result.data) done('내보냈어요.')
}

// ---- 일반 ----

const PACK_ERRORS: Record<string, string> = {
  missing_pack_json: '폴더에 pack.json이 없어요.',
  format_unsupported: '지원하지 않는 팩 형식이에요.',
  path_escape: '팩 폴더 밖의 파일을 참조하고 있어요.',
}

function packMessage(detail: string, name: string): string {
  if (detail === 'character_mismatch') return `pack.json의 character_id가 이 앱의 ${josa(name, '과/와')} 달라요.`
  if (PACK_ERRORS[detail]) return PACK_ERRORS[detail]
  if (detail.startsWith('file_missing:')) return `파일이 없어요: ${detail.slice(13)}`
  if (detail.startsWith('schema:')) return `형식이 맞지 않아요: ${detail.slice(7)}`
  return detail
}

const THEMES = [{ value: 'system', label: '시스템 설정' }, { value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }] as const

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
        <NameField label="앱 이름" desc={`Windows 앱 목록에는 ${DEFAULT_APP_NAME}로 표시돼요.`} value={app.appName}
          validate={validAppName} invalid={nameError(undefined, APP_NAME_MAX)} save={rename} />
        <SettingRow name="테마" wide>
          {(save) => <Segmented value={app.theme} options={THEMES} onChange={(theme) => void save(change({ theme }))} />}
        </SettingRow>
      </Group>
      <Group title="캐릭터 팩">
        <SettingRow name="캐릭터 팩" desc={pack.status === 'none' ? '선택 안 함. 캐릭터 이미지 없이 표시돼요.' : (
          <>
            {pack.status === 'ok' && <span className="line">{pack.name} {pack.version}</span>}
            {pack.status === 'invalid' && <span className="line bad" role="alert">{packMessage(pack.detail ?? '', character)}</span>}
            {pack.status === 'ok' && pack.rights && <span className="line">{pack.rights}</span>}
            {pack.dir && <span className="line">{pack.dir}</span>}
          </>
        )} wide>
          {(save) => (
            <>
              {pack.dir && <Button kind="quiet" onClick={() => void save(attempt({ op: 'pack.clear' }), true)}>캐릭터 팩 제거</Button>}
              <Button onClick={() => void save(attempt({ op: 'pack.choose' }), true)}>캐릭터 팩 선택</Button>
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
      <Group title="알림 설정" foot="친구별 알림은 프로필에서 설정할 수 있어요.">
        <SettingRow name="방해 금지" desc="메시지 알림과 전화 벨소리를 모두 꺼요.">
          {(save) => <Switch checked={app.doNotDisturb} onChange={(doNotDisturb) => void save(change({ doNotDisturb }))} />}
        </SettingRow>
        <SettingRow name="알림에 메시지 미리보기">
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
      <Group title="선톡" foot="선톡 횟수와 전화 수신 시간은 친구별 프로필에서 설정할 수 있어요.">
        <SettingRow name="선톡 제한 시간" desc={proactive ? '이 시간에는 선톡이 오지 않아요. 전화는 제한하지 않아요.' : waiting(shared)} off={!proactive} wide>
          {(save) => <TimeRange name="선톡 제한 시간" from={proactive?.quiet_start ?? ''} to={proactive?.quiet_end ?? ''} disabled={!proactive} save={save}
            commit={({ from, to }) => shared.update({ proactive: { ...(from && { quiet_start: from }), ...(to && { quiet_end: to }) } })} />}
        </SettingRow>
      </Group>
    </>
  )
}

// ---- 목소리와 통화 ----

const VOICE_STATUS: Record<MainState['voice']['phase'], { tone: 'ok' | 'wait' | 'bad' | 'off'; text: string }> = {
  off: { tone: 'off', text: '꺼짐' }, unconfigured: { tone: 'wait', text: '설정 필요' }, loading: { tone: 'wait', text: '준비 중' },
  ready: { tone: 'ok', text: '준비됨' }, failed: { tone: 'bad', text: '실행 실패' },
}
export const voiceText = (voice: MainState['voice']): string => VOICE_STATUS[voice.phase].text

const VOICE_ERRORS: Record<string, string> = {
  vram_low: '그래픽 메모리가 부족해요(여유 3GB 필요). 다른 프로그램을 끄고 다시 켜 주세요.',
  load_failed: '음성 모델을 불러오지 못했어요. 고급에서 Python 경로와 모델 폴더를 확인해 주세요.',
  start_timeout: '시작 시간이 초과됐어요. 다시 켜 주세요.',
  spawn_failed: 'Python을 실행하지 못했어요. 고급에서 Python 경로를 확인해 주세요.',
}

function voiceDesc({ phase, detail, tier }: MainState['voice']): string {
  if (phase === 'unconfigured') return '고급에서 Python 경로와 모델 폴더를 선택해 주세요.'
  if (phase === 'failed') return VOICE_ERRORS[detail ?? ''] ?? detail ?? '잠시 후 다시 켜 주세요.'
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
      <Group title="음성">
        <SettingRow name="음성 사용" desc={voice.phase === 'failed' ? <span className="bad">{voiceDesc(voice)}</span> : voiceDesc(voice)}>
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
        <SettingRow name="말하기 속도">
          {(save) => <Slider min={0.9} max={1.1} step={0.05} value={overlay.speed} text={`${overlay.speed.toFixed(2)}배`}
            onChange={(voiceSpeed) => void save(change({ voiceSpeed }))} />}
        </SettingRow>
      </Group>
      <Group title="통화">
        <SettingRow name="음성 인식" desc={!local ? (app.hasKey ? '통화 중 녹음된 음성이 OpenAI로 전송되고 요금이 청구돼요.' : 'OpenAI를 사용하려면 AI 연결에서 API 키를 입력해 주세요.')
          : app.sttModelDir ? '이 PC에서 처리하고 음성을 외부로 전송하지 않아요.' : '고급에서 음성 인식 모델 폴더를 선택해 주세요.'}>
          {(save) => <Select value={app.sttEngine} onChange={(sttEngine) => void save(change({ sttEngine }))}
            options={[{ value: 'openai', label: 'OpenAI' }, { value: 'local', label: '내 PC' }]} />}
        </SettingRow>
      </Group>
      <Group title="고급">
        <Fold name="음성 실행 환경" desc="직접 설치한 Python과 모델을 사용할 때만 변경해 주세요." show={needed}>
          <Folder name="Python 경로" path={app.voicePython} none="선택 안 함" op="voice.choosePython" />
          <Folder name="추가 모듈 폴더" path={app.voiceExtraPath} none="없음" op="voice.chooseExtra" />
          <Folder name="모델 폴더" desc="캐릭터 팩에 음성이 없을 때 사용해요." path={app.voiceModelDir} none="캐릭터 팩 사용" op="voice.chooseModel" />
          <SettingRow name="화자" desc="캐릭터 팩에 음성이 없을 때 사용해요." wide>
            {(save) => <TextInput value={app.voiceSpeaker} save={save} commit={(name) => change({ voiceSpeaker: name.trim() })} />}
          </SettingRow>
          {local && (
            <>
              <Folder name="음성 인식 모델 폴더" path={app.sttModelDir} none="선택 안 함" op="voice.chooseStt" />
              <SettingRow name="연산 정밀도" desc="float16은 그래픽 메모리를 더 많이 사용해요.">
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
          <Button aria-label={`${name} ${path ? '변경' : '선택'}`} onClick={() => void save(attempt({ op }), true)}>{path ? '변경' : '선택'}</Button>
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
        <SettingRow name="일일 AI 요청 한도" desc={usage ? '한도에 도달하면 다음 날까지 답장이 오지 않아요.' : waiting(shared)} off={!usage}>
          {(save) => <NumberInput min={0} max={100_000} unit="회" value={usage?.daily_call_limit ?? null} disabled={!usage} save={save}
            commit={(daily_call_limit) => shared.update({ usage: { daily_call_limit } })} />}
        </SettingRow>
      </Group>
      <ModelsPanel models={state.models} />
    </>
  )
}

// ---- 데이터 ----

const WIPE_PHRASE = '모든 데이터 삭제'

export function DataPage() {
  const [data, setData] = useState('')
  const [diagnostics, setDiagnostics] = useState('')
  const [wiping, setWiping] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <Group title="데이터">
        <SettingRow name="데이터 내보내기" desc="모든 친구의 대화와 기억을 파일로 저장해요.">
          <span className="unit" role="status">{data}</span>
          <Button aria-label="데이터 내보내기" onClick={() => void exported('data.export', setData)}>내보내기</Button>
        </SettingRow>
        <SettingRow name="데이터 폴더">
          {(save) => <Button aria-label="데이터 폴더 열기" onClick={() => void save(attempt({ op: 'folder.open' }), true)}>폴더 열기</Button>}
        </SettingRow>
        <SettingRow name="진단 정보 내보내기" desc="문제 신고에 사용해요. 로그, 설정, 버전, 사용량 요약만 포함되고 대화와 API 키는 포함되지 않아요.">
          <span className="unit" role="status">{diagnostics}</span>
          <Button aria-label="진단 정보 내보내기" onClick={() => void exported('diagnostics.export', setDiagnostics)}>내보내기</Button>
        </SettingRow>
      </Group>
      <Group title="데이터 삭제">
        <SettingRow name="모든 데이터 삭제" desc={error ? <span className="bad" role="alert">{error}</span> : '모든 대화와 기억, 설정이 삭제되고 복구할 수 없어요.'}>
          <Button kind="danger" aria-label="모든 데이터 삭제" onClick={() => { setError(''); setWiping(true) }}>삭제…</Button>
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
    <Confirm title="모든 데이터를 삭제할까요?" confirm="삭제" disabled={phrase !== WIPE_PHRASE} onCancel={onClose} onConfirm={() => void wipe()}>
      <p>모든 대화와 기억, 설정이 삭제되고 복구할 수 없어요. 기억 검색 모델은 삭제되지 않아요. 필요하면 먼저 데이터를 내보내 주세요.</p>
      <label className="check">
        <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />
        API 키도 삭제하고 첫 설정부터 다시 시작
      </label>
      <label className="field">확인하려면 “{WIPE_PHRASE}”를 입력해 주세요.
        <input value={phrase} onChange={(event) => setPhrase(event.target.value)} />
      </label>
    </Confirm>
  )
}

// ---- 정보 ----

export const aiNotice = (name: string, feed: boolean): string =>
  `${name}의 메시지는 AI가 생성해요. ${name}의 ${feed ? 'SNS와 사진은' : '사진은'} 이 앱에서만 표시돼요.`

export function InfoPage({ state }: { state: MainState }) {
  return (
    <>
      <Group title="앱">
        <SettingRow name={DEFAULT_APP_NAME} desc={`버전 ${state.app.version}`}>
          {(save) => <Button onClick={() => void save(attempt({ op: 'releases.open' }), true)}>업데이트 확인</Button>}
        </SettingRow>
      </Group>
      <Group title="AI 안내"><p className="prose">{aiNotice('친구들', state.features.feed)}</p></Group>
      <Group title="라이선스">
        <Fold name="오픈소스 및 글꼴 라이선스">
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
