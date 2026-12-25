import type { LaunchSpec } from './process'

/** 음성 서버를 띄우는 데 필요한 것. 모델과 파이썬 환경은 사용자 것을 가리키기만 한다. */
export interface VoiceOptions {
  python: string
  /** companion_voice 패키지가 있는 폴더 */
  source: string
  /** faster-qwen3-tts처럼 설치하지 않고 PYTHONPATH로 넣는 폴더 */
  extraPath: string
  engine: 'qwen3' | 'fake'
  modelDir: string | null
  speaker?: string
  language?: string
  refAudio?: string | null
  refText?: string
  /** openai면 말 구간을 OpenAI로 보낸다(sttModelDir은 쓰지 않는다). */
  sttEngine?: 'openai' | 'local'
  openaiKey?: string | null
  sttModelDir?: string
  sttComputeType?: string
}

export function voiceLaunch(options: VoiceOptions): LaunchSpec {
  const flag = (name: string, value: string | null | undefined) => (value ? [name, value] : [])
  return {
    command: options.python,
    args: ['-B', '-m', 'companion_voice', 'serve', '--port', '0', '--managed', '--engine', options.engine,
      ...flag('--model-dir', options.modelDir), ...flag('--speaker', options.speaker),
      ...flag('--language', options.language), ...flag('--ref-audio', options.refAudio),
      ...flag('--ref-text', options.refText),
      // 키가 없어도 openai를 알린다. 음성 서버가 통화에 필요한 메모리를 목소리 기준으로 잡는다.
      ...(options.sttEngine === 'openai' ? ['--stt', 'openai']
        : options.sttModelDir
          ? ['--stt-model-dir', options.sttModelDir, ...flag('--stt-compute-type', options.sttComputeType)] : [])],
    env: {
      PYTHONPATH: [options.source, options.extraPath].filter(Boolean).join(process.platform === 'win32' ? ';' : ':'),
      PYTHONUTF8: '1',
      // 모델은 이 PC의 파일만 읽는다. 내려받지 않는다.
      HF_HUB_OFFLINE: '1',
      // 키는 환경 변수로만 넘긴다. 명령줄과 로그에 남지 않는다.
      ...(options.sttEngine === 'openai' && options.openaiKey ? { OPENAI_API_KEY: options.openaiKey } : {}),
    },
  }
}
