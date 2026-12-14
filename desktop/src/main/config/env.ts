/** 개발·실측용 환경 변수. */
import { join } from 'node:path'

export interface Config {
  userData: string
  logs: string
  python: string
  engineSource: string
  /** auto는 저장한 키와 모델로 정한다. echo·none은 개발·시험용. */
  responder: 'auto' | 'echo' | 'none'
  packDir: string | null
  model: string | null
  openWindows: string[]
}

export function loadConfig(env: NodeJS.ProcessEnv, dirs: {
  appData: string; localAppData: string; appPath: string; resources: string; packaged: boolean
}): Config {
  const userData = env.COMPANION_USER_DATA || join(dirs.appData, 'SeohaCompanion')
  return {
    userData,
    logs: env.COMPANION_USER_DATA ? join(userData, 'logs') : join(dirs.localAppData, 'SeohaCompanion', 'logs'),
    python: dirs.packaged ? join(dirs.resources, 'python', 'python.exe') : env.COMPANION_PYTHON || 'python',
    engineSource: dirs.packaged ? join(dirs.resources, 'engine')
      : env.COMPANION_ENGINE_SRC || join(dirs.appPath, '..', 'engine', 'src'),
    responder: env.COMPANION_RESPONDER === 'none' || env.COMPANION_RESPONDER === 'echo' ? env.COMPANION_RESPONDER : 'auto',
    packDir: env.COMPANION_PACK_DIR || null,
    model: env.COMPANION_L2D_MODEL || null,
    openWindows: (env.COMPANION_OPEN_WINDOWS ?? '').split(',').map((name) => name.trim()).filter(Boolean),
  }
}
