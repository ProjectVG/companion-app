/** 개발·실측용 환경 변수. */
import { join } from 'node:path'
import { readFeatures, type Features } from '../../shared/features'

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
  features: Features
  /** 음성 서버. engine이 fake면 설정과 관계없이 가짜 TTS를 쓴다(시험·실측). */
  voice: { source: string; engine: 'qwen3' | 'fake'; python: string; extraPath: string; sttModelDir: string }
}

export function loadConfig(env: NodeJS.ProcessEnv, dirs: {
  appData: string; localAppData: string; appPath: string; resources: string; packaged: boolean
}): Config {
  const userData = env.COMPANION_USER_DATA || join(dirs.appData, 'ProjectVG Companion')
  return {
    userData,
    logs: env.COMPANION_USER_DATA ? join(userData, 'logs') : join(dirs.localAppData, 'ProjectVG Companion', 'logs'),
    python: dirs.packaged ? join(dirs.resources, 'python', 'python.exe') : env.COMPANION_PYTHON || 'python',
    engineSource: dirs.packaged ? join(dirs.resources, 'engine', 'src')
      : env.COMPANION_ENGINE_SRC || join(dirs.appPath, '..', 'engine', 'src'),
    responder: env.COMPANION_RESPONDER === 'none' || env.COMPANION_RESPONDER === 'echo' ? env.COMPANION_RESPONDER : 'auto',
    packDir: env.COMPANION_PACK_DIR || null,
    model: env.COMPANION_L2D_MODEL || null,
    openWindows: (env.COMPANION_OPEN_WINDOWS ?? '').split(',').map((name) => name.trim()).filter(Boolean),
    features: readFeatures(env.COMPANION_FEATURES),
    voice: {
      source: dirs.packaged ? join(dirs.resources, 'voice')
        : env.COMPANION_VOICE_SRC || join(dirs.appPath, '..', 'voice', 'src'),
      engine: env.COMPANION_VOICE_ENGINE === 'fake' ? 'fake' : 'qwen3',
      python: env.COMPANION_VOICE_PYTHON || '',
      extraPath: env.COMPANION_VOICE_PYTHONPATH || '',
      sttModelDir: env.COMPANION_STT_MODEL_DIR || '',
    },
  }
}
