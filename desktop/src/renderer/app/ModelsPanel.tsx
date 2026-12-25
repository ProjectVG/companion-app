/** 기억 검색 모델 준비: 상태, 진행, 실패 원인과 다시 시도. 첫 실행과 설정에서 같이 쓴다. */
import type { ModelsState } from '../../shared/ipc'
import { Button } from '../shared/ui/Button'
import { Group, SettingRow, StateText } from '../shared/ui/Rows'

const FAILURES: Record<string, string> = {
  network: '내려받지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요. 받은 데까지는 남아 있어요.',
  disk_full: '저장 공간이 부족해요. 데이터 드라이브에 11GB쯤 비워 주세요.',
  missing_packages: '모델 변환에 필요한 구성 요소가 없어요. 앱을 다시 설치해 주세요.',
  spawn_failed: '준비 프로그램을 실행하지 못했어요. 앱을 다시 설치해 주세요.',
  failed: '모델을 준비하지 못했어요. 다시 시도해 주세요.',
}

export function progressText(models: ModelsState): string {
  if (models.stage === 'download' && models.total) {
    const percent = Math.floor(((models.done ?? 0) / models.total) * 100)
    return `내려받는 중 ${percent}% (${gigabytes(models.done ?? 0)} / ${gigabytes(models.total)})`
  }
  if (models.stage === 'convert') return `변환하는 중 (${models.done}/${models.total}). 몇 분 걸려요.`
  return '준비하는 중'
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
        models.phase === 'missing' ? '예전 이야기를 찾는 데 필요해요. 처음 한 번 약 4.6GB를 내려받아 변환해요.'
          : models.phase === 'preparing' ? progressText(models)
            : models.phase === 'failed' ? <span className="bad" role="alert">{failureText(models.code)}</span>
              : '예전 이야기를 찾는 데 써요. 이 PC에서만 돌아가요.'
      }</span>}>
        {models.phase === 'ready' && <StateText tone="ok">준비됨</StateText>}
        {models.phase === 'missing' && <Button onClick={() => void api.prepare()}>모델 받기</Button>}
        {models.phase === 'preparing' && <Button onClick={() => void api.cancel()}>중단</Button>}
        {models.phase === 'failed' && <Button onClick={() => void api.prepare()}>다시 시도</Button>}
      </SettingRow>
      {loading && <div className="progress"><progress value={models.done} max={models.total} aria-label="내려받기 진행" /></div>}
    </Group>
  )
}
