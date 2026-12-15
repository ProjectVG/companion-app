/** TTS 조각을 이어 붙여 재생하고, 지금 나는 소리의 크기를 잰다(architecture.md 6.3). */
export class Player {
  private context: AudioContext | null = null
  private gain!: GainNode
  private analyser!: AnalyserNode
  private samples!: Float32Array<ArrayBuffer>
  private sources = new Set<AudioBufferSourceNode>()
  private next = 0
  private rest = new Uint8Array(0)
  private drained: (() => void) | null = null
  private startedAt: number | null = null
  private length = 0
  volume = 0.8
  /** 말 속도(0.9~1.1). 재생 속도를 바꾼다. */
  speed = 1

  /** 새 문장: 앞 문장 끝에서 잠깐 쉬고 잇는다. */
  begin(): void {
    const context = this.ensure()
    this.rest = new Uint8Array(0)
    this.startedAt = null
    this.length = 0
    this.next = Math.max(context.currentTime + 0.08, this.next + 0.3)
  }

  /** PCM16LE 24kHz 조각. */
  push(pcm: Uint8Array): void {
    const context = this.ensure()
    const bytes = new Uint8Array(this.rest.length + pcm.length)
    bytes.set(this.rest)
    bytes.set(pcm, this.rest.length)
    const count = bytes.length >> 1
    this.rest = bytes.slice(count * 2)
    if (!count) return
    const view = new DataView(bytes.buffer)
    const buffer = context.createBuffer(1, count, 24000)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < count; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768
    const source = context.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = this.speed
    source.connect(this.analyser)
    this.gain.gain.value = this.volume
    this.next = Math.max(this.next, context.currentTime + 0.02)
    source.start(this.next)
    this.startedAt ??= this.next
    this.length += buffer.duration / this.speed
    this.next += buffer.duration / this.speed
    this.sources.add(source)
    source.onended = () => {
      this.sources.delete(source)
      if (!this.sources.size) this.drained?.()
    }
  }

  /** 지금까지 넣은 소리가 다 날 때까지. */
  finished(): Promise<void> {
    if (!this.sources.size) return Promise.resolve()
    return new Promise((resolve) => {
      this.drained = () => {
        this.drained = null
        resolve()
      }
    })
  }

  stop(): void {
    for (const source of this.sources) {
      source.onended = null
      source.stop()
    }
    this.sources.clear()
    this.next = 0
    this.drained?.()
  }

  /** 지금 문장에서 들린 시간과 지금까지 받은 길이(초). */
  position(): { elapsed: number; duration: number } {
    const elapsed = this.context && this.startedAt !== null ? this.context.currentTime - this.startedAt : 0
    return { elapsed: Math.max(0, Math.min(elapsed, this.length)), duration: this.length }
  }

  /** 0..1 지금 소리의 크기(RMS). */
  level(): number {
    if (!this.sources.size) return 0
    this.analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const sample of this.samples) sum += sample * sample
    return Math.min(1, Math.sqrt(sum / this.samples.length) * 5)
  }

  private ensure(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext()
      this.gain = this.context.createGain()
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = 1024
      this.samples = new Float32Array(this.analyser.fftSize)
      this.analyser.connect(this.gain)
      this.gain.connect(this.context.destination)
    }
    if (this.context.state === 'suspended') void this.context.resume()
    return this.context
  }
}
