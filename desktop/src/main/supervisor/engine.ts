import { join } from 'node:path'
import type { LaunchSpec } from './process'

export interface EnginePaths {
  python: string
  /** companion_engine 패키지가 있는 폴더(PYTHONPATH). */
  source: string
  dataDir: string
  /** 캐릭터 팩 폴더. 엔진은 장면 설명만 읽는다. */
  packDir?: string | null
}

/** echo는 개발·시험용, none은 모델 미연결(답이 model_unavailable로 실패). */
export type Responder = { kind: 'echo' | 'none' } | { kind: 'openai'; model: string; apiKey: string }

export function engineLaunch(paths: EnginePaths, responder: Responder, appVersion: string): LaunchSpec {
  return {
    command: paths.python,
    args: ['-B', '-m', 'companion_engine', 'serve', '--port', '0', '--managed',
      '--app-version', appVersion, '--responder', responder.kind, '--data-dir', paths.dataDir,
      ...(responder.kind === 'openai' ? ['--openai-model', responder.model] : []),
      ...(paths.packDir ? ['--pack', paths.packDir] : [])],
    // 키는 명령줄이 아니라 환경 변수로 넘긴다.
    env: { PYTHONPATH: paths.source, PYTHONUTF8: '1',
      ...(responder.kind === 'openai' ? { OPENAI_API_KEY: responder.apiKey } : {}) },
  }
}

/** 엔진이 기본으로 찾는 위치(<data-dir>/models). */
export function modelsDir(paths: EnginePaths): string {
  return join(paths.dataDir, 'models')
}

export function modelsLaunch(paths: EnginePaths): LaunchSpec {
  return {
    command: paths.python,
    args: ['-B', '-m', 'companion_engine', 'fetch-models', '--managed', '--download', '--dest', modelsDir(paths)],
    env: { PYTHONPATH: paths.source, PYTHONUTF8: '1' },
  }
}
