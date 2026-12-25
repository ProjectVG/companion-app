/** 기억 검색 모델 준비: 상태, 진행, 실패 원인과 다시 시도. 첫 실행과 설정에서 같이 쓴다. */
import type { ModelsState } from '../../shared/ipc'
import { Button } from '../shared/ui/Button'
import { Group, SettingRow, StateText } from '../shared/ui/Rows'

const FAILURES: Record<string, string> = {
  network: '다운로드하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요. 이미 받은 파일은 유지돼요.',
  disk_full: '저장 공간이 부족해요. 데이터 드라이브에 약 11GB의 여유 공간이 필요해요.',
  missing_packages: '모델 변환에 필요한 구성 요소가 없어요. 앱을 다시 설치해 주세요.',
  spawn_failed: '설치 프로그램을 실행하지 못했어요. 앱을 다시 설치해 주세요.',
  failed: '모델을 설치하지 못했어요. 다시 시도해 주세요.',
}

export function progressText(models: ModelsState): string {
  if (models.stage === 'download' && models.total) {
    const percent = Math.floor(((models.done ?? 0) / models.total) * 100)
    return `다운로드 중 ${percent}% (${gigabytes(models.done ?? 0)} / ${gigabytes(models.total)})`
  }
  if (models.stage === 'convert') return `변환 중 (${models.done}/${models.total}). 몇 분 걸려요.`
  return '설치 준비 중'
}

export function failureText(code: string | undefined): string {
  return FAILURES[code ?? 'failed'] ?? FAILURES.failed!
}

const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)}GB`

export function ModelsPanel({ models }: { models: ModelsState }) {
  const api = window.companion.models!
  const loading = models.phase === 'preparing' && models.stage === 'download'
  return (
    <Group title="기억">
      <SettingRow name="기억 검색 모델" wide desc={<span data-testid="models">{
        models.phase === 'missing' ? '이전 대화를 기억하는 데 필요해요. 처음 한 번 약 4.6GB를 다운로드해요.'
          : models.phase === 'preparing' ? progressText(models)
            : models.phase === 'failed' ? <span className="bad" role="alert">{failureText(models.code)}</span>
              : '이전 대화를 기억하는 데 사용해요. 이 PC에서만 실행돼요.'
      }</span>}>
        {models.phase === 'ready' && <StateText tone="ok">설치됨</StateText>}
        {models.phase === 'missing' && <Button onClick={() => void api.prepare()}>다운로드</Button>}
        {models.phase === 'preparing' && <Button onClick={() => void api.cancel()}>취소</Button>}
        {models.phase === 'failed' && <Button onClick={() => void api.prepare()}>다시 시도</Button>}
      </SettingRow>
      {loading && <div className="progress"><progress value={models.done} max={models.total} aria-label="다운로드 진행률" /></div>}
    </Group>
  )
}
