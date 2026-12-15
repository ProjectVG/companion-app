/** 마이크 열기와 벨·발신음. 소리 파일을 두지 않고 만든다. */
import workletUrl from './mic-worklet.js?url&no-inline'

/** 마이크를 열어 64ms PCM16 조각을 넘긴다. 돌려준 함수를 부르면 닫는다. */
export async function openMic(deviceId: string, onChunk: (pcm: Uint8Array) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...(deviceId ? { deviceId: { ideal: deviceId } } : {}), echoCancellation: true, noiseSuppression: true,
      channelCount: 1 },
  })
  const context = new AudioContext({ sampleRate: 16000 })
  try {
    await context.audioWorklet.addModule(workletUrl)
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    void context.close()
    throw error
  }
  const node = new AudioWorkletNode(context, 'mic-chunks')
  node.port.onmessage = (event: MessageEvent<Uint8Array>) => onChunk(event.data)
  context.createMediaStreamSource(stream).connect(node)
  node.connect(context.destination) // 출력은 비어 있다. 연결해야 돌아간다.
  return () => {
    node.port.onmessage = null
    stream.getTracks().forEach((track) => track.stop())
    void context.close()
  }
}

/** every초마다 짧은 두 음. 돌려준 함수를 부르면 멈춘다. */
export function tone(frequencies: [number, number], every: number, volume: number): () => void {
  const context = new AudioContext()
  const play = () => {
    frequencies.forEach((frequency, index) => {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      const at = context.currentTime + index * 0.18
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(volume, at + 0.02)
      gain.gain.linearRampToValueAtTime(0, at + 0.16)
      oscillator.connect(gain).connect(context.destination)
      oscillator.start(at)
      oscillator.stop(at + 0.17)
    })
  }
  play()
  const timer = setInterval(play, every * 1000)
  return () => {
    clearInterval(timer)
    void context.close()
  }
}
