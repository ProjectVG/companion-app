// 16kHz 마이크 입력을 1024표본(64ms) PCM16 조각으로 모아 보낸다.
class MicChunks extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Int16Array(1024)
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i += 1) {
      this.buffer[this.filled++] = Math.max(-1, Math.min(1, channel[i])) * 32767
      if (this.filled === this.buffer.length) {
        this.port.postMessage(new Uint8Array(this.buffer.buffer.slice(0)))
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('mic-chunks', MicChunks)
