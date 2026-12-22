/** 음성 서버 호출. TTS 응답은 [u32 LE 길이][u8 종류][데이터] 프레임의 흐름이다. */
import type { Heard, ListenFlags } from '../../shared/call'
import type { Endpoint } from '../supervisor/process'

export interface TtsEnd {
  truncated: boolean
  error?: string
}

const PCM = 1
const END = 2
const ERROR = 3
const MAX_FRAME = 4 * 1024 * 1024

export class VoiceClient {
  constructor(private readonly endpoint: Endpoint, private readonly fetcher: typeof fetch = fetch) {}

  /** PCM16LE 24kHz 조각을 onPcm에 넘기고 끝 정보를 돌려준다. */
  async tts(streamId: string, text: string, onPcm: (pcm: Uint8Array) => void, signal?: AbortSignal): Promise<TtsEnd> {
    const response = await this.post('/v1/tts', { stream_id: streamId, text }, signal)
    if (!response.ok || !response.body) return { truncated: true, error: `http_${response.status}` }
    let buffer = Buffer.alloc(0)
    for await (const chunk of response.body) {
      buffer = Buffer.concat([buffer, chunk as Uint8Array])
      while (buffer.length >= 5) {
        const length = buffer.readUInt32LE(0)
        if (length > MAX_FRAME) return { truncated: true, error: 'bad_frame' }
        if (buffer.length < 5 + length) break
        const kind = buffer.readUInt8(4)
        const data = buffer.subarray(5, 5 + length)
        buffer = buffer.subarray(5 + length)
        if (kind === PCM) onPcm(new Uint8Array(data))
        else if (kind === END) return { truncated: !!json(data).truncated }
        else if (kind === ERROR) return { truncated: true, error: String(json(data).code) }
      }
    }
    return { truncated: true, error: 'incomplete' }
  }

  async cancel(): Promise<void> {
    await this.post('/v1/tts/cancel', { all: true }).then((response) => response.arrayBuffer()).catch(() => {})
  }

  async listen(session: string, pcm: Uint8Array, flags: ListenFlags): Promise<Heard[]> {
    const response = await this.post('/v1/listen',
      { session, pcm: Buffer.from(pcm).toString('base64'), ...flags }, AbortSignal.timeout(30_000))
    if (!response.ok) throw new Error(`http_${response.status}`)
    return ((await response.json()) as { events: Heard[] }).events
  }

  async closeListen(session: string): Promise<void> {
    await this.post('/v1/listen/close', { session }).then((response) => response.arrayBuffer()).catch(() => {})
  }

  async health(): Promise<{ phase: string; tier: 'full' | 'voice' | 'off'; stt?: unknown }> {
    const response = await this.fetcher(`http://127.0.0.1:${this.endpoint.port}/v1/health`, { headers: this.headers() })
    return await response.json() as { phase: string; tier: 'full' | 'voice' | 'off'; stt?: unknown }
  }

  private post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    return this.fetcher(`http://127.0.0.1:${this.endpoint.port}${path}`, {
      method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal,
    })
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.endpoint.token}` }
  }
}

function json(data: Buffer): Record<string, unknown> {
  try {
    return JSON.parse(data.toString('utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}
