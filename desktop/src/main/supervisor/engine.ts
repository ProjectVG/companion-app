import type { LaunchSpec } from './process'

export interface EnginePaths {
  python: string
  /** companion_engine 패키지가 있는 폴더(PYTHONPATH). */
  source: string
  dataDir: string
}

/** R0는 모델을 부르지 않는 응답기만 허용한다. 실제 모델 선택은 R1 설정 화면에서 더한다. */
export type Responder = 'echo' | 'none'

export function engineLaunch(paths: EnginePaths, responder: Responder, appVersion: string): LaunchSpec {
  return {
    command: paths.python,
    args: ['-B', '-m', 'companion_engine', 'serve', '--port', '0', '--managed',
      '--app-version', appVersion, '--responder', responder, '--data-dir', paths.dataDir],
    env: { PYTHONPATH: paths.source, PYTHONUTF8: '1' },
  }
}
