/** 진단 내보내기: 로그, 앱 설정(입력 중인 글과 폴더 경로 제외), 버전, 엔진 지표를 zip 하나로. */
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings } from '../settings/app-settings'

/** 쓰던 말, 사용자 이름이 드러날 수 있는 폴더 경로, 사용자가 지은 이름은 뺀다. */
export function withoutPrivate(settings: AppSettings): Omit<AppSettings, 'draft' | 'packDir' | 'appName' | 'characterName' | 'rooms'> {
  // 방 설정에는 쓰던 글과 캐릭터 이름이 있다.
  const { draft: _draft, packDir: _packDir, appName: _appName, characterName: _characterName, rooms: _rooms, ...rest } = settings
  return rest
}

export async function exportDiagnostics(target: string, parts: {
  logs: string; settings: AppSettings; info: Record<string, unknown>
}): Promise<void> {
  const stage = mkdtempSync(join(tmpdir(), 'companion-diagnostics-'))
  try {
    const settings = withoutPrivate(parts.settings)
    writeFileSync(join(stage, 'app-settings.json'), JSON.stringify(settings, null, 2), 'utf8')
    writeFileSync(join(stage, 'info.json'), JSON.stringify(parts.info, null, 2), 'utf8')
    if (existsSync(parts.logs)) cpSync(parts.logs, join(stage, 'logs'), { recursive: true })
    await compress(stage, target)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function compress(folder: string, target: string): Promise<void> {
  // 경로는 환경 변수로 넘겨 명령 문자열에 섞지 않는다.
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Compress-Archive -Path (Join-Path $env:COMPANION_ZIP_FROM '*') -DestinationPath $env:COMPANION_ZIP_TO -Force"],
  { env: { ...process.env, COMPANION_ZIP_FROM: folder, COMPANION_ZIP_TO: target }, stdio: 'ignore', windowsHide: true })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`zip_${code}`))))
  })
}
