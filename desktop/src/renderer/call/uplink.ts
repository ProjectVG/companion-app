/**
 * 마이크 조각을 음성 서버로 보내는 줄. 앞 요청의 결과를 받은 뒤에 다음을 보내고,
 * 기다리는 동안 쌓인 조각은 한 번에 보낸다.
 */
import type { Heard, ListenFlags } from '../../shared/call'

/** 한 번에 보내는 상한(2초, 16kHz PCM16). */
const MAX_BYTES = 64_000
/** 받아 적는 중이라는 답을 받으면 이 간격으로 다시 묻는다. */
const POLL_MS = 150

export class Uplink {
  private chunks: Uint8Array[] = []
  private ending = false
  private sending = false
  private poll: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly send: (pcm: Uint8Array, flags: ListenFlags) => Promise<Heard[]>,
    private readonly flags: () => Omit<ListenFlags, 'end'>,
    private readonly heard: (event: Heard) => void,
  ) {}

  push(pcm: Uint8Array): void {
    this.chunks.push(pcm)
    void this.pump()
  }

  /** 누르고 말하기에서 손을 뗐다. */
  end(): void {
    this.ending = true
    void this.pump()
  }

  private async pump(): Promise<void> {
    if (this.sending) return
    this.sending = true
    clearTimeout(this.poll)
    let pending = false
    while (this.chunks.length || this.ending) {
      let size = 0
      let take = 0
      while (take < this.chunks.length && size + this.chunks[take]!.length <= MAX_BYTES) size += this.chunks[take++]!.length
      const pcm = new Uint8Array(size)
      let offset = 0
      for (const chunk of this.chunks.splice(0, take)) {
        pcm.set(chunk, offset)
        offset += chunk.length
      }
      const end = this.ending && !this.chunks.length
      if (end) this.ending = false
      try {
        const events = await this.send(pcm, { ...this.flags(), end })
        pending = events.some((event) => event.type === 'pending')
        for (const event of events) this.heard(event)
      } catch {
        this.chunks = [] // 듣기가 실패해도 통화는 이어진다.
        pending = false
      }
    }
    this.sending = false
    // 마이크 조각이 더 오지 않아도(누르고 말하기, 음소거) 결과를 가져온다.
    if (pending) this.poll = setTimeout(() => this.push(new Uint8Array(0)), POLL_MS)
  }
}
