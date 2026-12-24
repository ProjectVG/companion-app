import { join } from 'node:path'
import { DEFAULT_FEATURES, type Features } from '../../shared/features'
import type { LaunchSpec } from './process'

export interface EnginePaths {
  python: string
  /** companion_engine 패키지가 있는 폴더(PYTHONPATH). */
  source: string
  dataDir: string
}

/** echo는 개발·시험용, none은 모델 미연결(답이 model_unavailable로 실패). */
export type Responder = { kind: 'echo' | 'none' } | { kind: 'openai'; model: string; apiKey: string }

export function engineLaunch(
  paths: EnginePaths, responder: Responder, appVersion: string, packDir: string | null = null,
  features: Features = DEFAULT_FEATURES,
): LaunchSpec {
  // 화면만 감추면 엔진이 보이지 않는 글을 계속 만든다. 엔진이 아는 기능은 함께 끈다.
  const disabled = (['feed', 'video'] as const).filter((name) => !features[name])
  return {
    command: paths.python,
    args: ['-B', '-m', 'companion_engine', 'serve', '--port', '0', '--managed',
      '--app-version', appVersion, '--responder', responder.kind, '--data-dir', paths.dataDir,
      ...(responder.kind === 'openai' ? ['--openai-model', responder.model] : []),
      ...(packDir ? ['--pack', packDir] : []),
      ...(disabled.length ? ['--disable', ...disabled] : [])],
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
