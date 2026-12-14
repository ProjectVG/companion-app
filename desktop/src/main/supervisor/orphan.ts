/**
 * 지난번에 남은 엔진 정리. 남은 엔진은 데이터 폴더를 잠그고 있어 새 엔진이 뜨지 못한다.
 * 엔진을 띄울 때 PID와 포트를 적어 두고, 앱 시작 때 그 PID가 정말 우리 엔진일 때만 끝낸다.
 * 'PID가 살아 있음'만으로는 부족하다(PID는 다시 쓰인다). 명령줄에 엔진과 이 데이터 폴더가 있어야 한다.
 */
import { execFile } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { killTree, type ProcessInfo } from './process'

export function recordEngine(file: string, info: ProcessInfo | null): void {
  try {
    if (info) writeFileSync(file, JSON.stringify(info), 'utf8')
    else rmSync(file, { force: true })
  } catch {
    // 기록하지 못해도 실행은 이어 간다. 다음 시작의 정리만 못 한다.
  }
}

export type Orphan =
  | { found: 'none' }
  /** 적힌 PID가 우리 엔진이 아니거나 확인할 수 없어 건드리지 않았다. */
  | { found: 'other'; pid: number }
  | { found: 'killed' | 'stuck'; pid: number; listening: boolean }

export interface OrphanDeps {
  commandLine?: (pid: number) => Promise<string | null>
  kill?: (pid: number) => void
}

export async function cleanupOrphan(file: string, dataDir: string, deps: OrphanDeps = {}): Promise<Orphan> {
  const record = read(file)
  if (!record) return { found: 'none' }
  const { pid, port } = record
  if (!alive(pid)) {
    recordEngine(file, null)
    return { found: 'none' }
  }
  const line = await (deps.commandLine ?? commandLine)(pid)
  if (!line || !ours(line, dataDir)) {
    // 확인에 실패한 것이면 다음 시작에 다시 볼 수 있게 기록을 남긴다.
    if (line) recordEngine(file, null)
    return { found: 'other', pid }
  }
  const listening = port !== undefined && await accepts(port)
  ;(deps.kill ?? killTree)(pid)
  const gone = await until(() => !alive(pid), 3000)
  if (gone) recordEngine(file, null)
  return { found: gone ? 'killed' : 'stuck', pid, listening }
}

function read(file: string): ProcessInfo | null {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as ProcessInfo
    return Number.isInteger(value.pid) && value.pid > 0 ? value : null
  } catch {
    return null
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function ours(line: string, dataDir: string): boolean {
  const fold = (text: string) => (process.platform === 'win32' ? text.toLowerCase() : text)
  const folded = fold(line)
  return folded.includes('companion_engine') && folded.includes(' serve ') && folded.includes(fold(join(dataDir)))
}

function commandLine(pid: number): Promise<string | null> {
  const [command, args] = process.platform === 'win32'
    ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]]
    : ['ps', ['-o', 'command=', '-p', String(pid)]]
  return new Promise((resolve) => {
    execFile(command as string, args as string[], { timeout: 10_000, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout.trim() || null))
  })
}

/** 포트가 아직 연결을 받는가. 멈춘 엔진은 안 받을 수 있어 판단에는 쓰지 않고 로그에 남긴다. */
function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(1000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() >= end) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}
