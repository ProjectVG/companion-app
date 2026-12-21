/**
 * 장소 소리(quality-bar V5). 녹음 파일 대신 Web Audio로 그 자리에서 합성한다.
 * 같은 조각을 되풀이하지 않도록 사건(종이 소리, 시계, 빗방울)은 무작위 간격으로 새로 만든다.
 * 외부 음원이 없어 권리 문제가 없다(자산 출처: 합성, 저작권 없음).
 * 가게: 낮은 방 소리·먼 사람 소리·종이 넘기는 소리·가끔 물 끓는 소리. 집: 시계 초침·냉장고 윙윙·방 소리. 비: 두 곳 모두.
 */
import type { Place } from '../../../shared/visit'

export interface Ambience {
  setVolume(volume: number): void
  setRain(on: boolean): void
  stop(): void
}

/** 설정의 음량(0~1)에 곱해 장소 소리가 말소리를 가리지 않게 낮춘다. */
const BED = 0.3

function noiseBuffer(ctx: AudioContext, color: 'white' | 'brown', seconds = 6): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  let last = 0
  for (let i = 0; i < data.length; i += 1) {
    const white = Math.random() * 2 - 1
    if (color === 'white') data[i] = white
    else { last = (last + 0.02 * white) / 1.02; data[i] = last * 3.5 }
  }
  return buffer
}

export function startAmbience(place: Place, options: { volume: number; raining: boolean }): Ambience | null {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Context) return null
  const ctx = new Context()
  const master = ctx.createGain()
  master.gain.value = 0
  master.connect(ctx.destination)
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const nodes: AudioScheduledSourceNode[] = []
  const white = noiseBuffer(ctx, 'white')
  const brown = noiseBuffer(ctx, 'brown')
  const level = (volume: number) => Math.max(0, Math.min(1, volume)) * BED

  const loop = (buffer: AudioBuffer, rate = 1): AudioBufferSourceNode => {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.playbackRate.value = rate
    source.start(0, Math.random() * buffer.duration)
    nodes.push(source)
    return source
  }
  const filter = (type: BiquadFilterType, frequency: number, q = 0.7): BiquadFilterNode => {
    const node = ctx.createBiquadFilter()
    node.type = type
    node.frequency.value = frequency
    node.Q.value = q
    return node
  }
  const gain = (value: number, to: AudioNode = master): GainNode => {
    const node = ctx.createGain()
    node.gain.value = value
    node.connect(to)
    return node
  }
  const every = (low: number, high: number, act: () => void) => {
    const next = () => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        if (ctx.state === 'closed') return
        act()
        next()
      }, low + Math.random() * (high - low))
      timers.add(timer)
    }
    next()
  }
  /** 짧게 나는 잡음 한 번. */
  const burst = (frequency: number, q: number, peak: number, attack: number, decay: number, to: AudioNode) => {
    if (ctx.state === 'closed') return
    const source = ctx.createBufferSource()
    source.buffer = white
    const band = filter('bandpass', frequency, q)
    const envelope = gain(0, to)
    source.connect(band).connect(envelope)
    const now = ctx.currentTime
    envelope.gain.setValueAtTime(0, now)
    envelope.gain.linearRampToValueAtTime(peak, now + attack)
    envelope.gain.exponentialRampToValueAtTime(0.0001, now + attack + decay)
    source.start(now, Math.random() * 4)
    source.stop(now + attack + decay + 0.05)
  }

  // 방 소리: 아주 낮은 갈색 잡음.
  loop(brown, 0.8).connect(filter('lowpass', 380)).connect(gain(0.5))

  if (place === 'shop') {
    // 먼 사람 소리: 두 대역을 천천히 다르게 키웠다 줄여 웅성임처럼 들리게 한다.
    for (const [frequency, speed] of [[520, 0.11], [1400, 0.07]] as const) {
      const bandGain = gain(0.0)
      loop(white, 0.9).connect(filter('bandpass', frequency, 1.4)).connect(bandGain)
      const lfo = ctx.createOscillator()
      lfo.frequency.value = speed + Math.random() * 0.03
      const depth = ctx.createGain()
      depth.gain.value = 0.05
      depth.connect(bandGain.gain)
      bandGain.gain.value = 0.07
      lfo.connect(depth)
      lfo.start()
      nodes.push(lfo)
    }
    // 종이 넘기는 소리: 높은 대역 잡음이 두세 번 이어진다.
    every(6000, 17000, () => {
      for (let i = 0; i < 2 + Math.floor(Math.random() * 3); i += 1) {
        setTimeout(() => burst(3800 + Math.random() * 2400, 0.8, 0.22, 0.03, 0.14 + Math.random() * 0.2, master), i * (110 + Math.random() * 120))
      }
    })
    // 낮은 음악: 느린 네 코드를 돌며 부드러운 음을 얹고, 가끔 한 음을 흘린다(합성음이라 권리 문제가 없다).
    const chords = [[220, 261.6, 329.6, 392], [174.6, 220, 261.6, 329.6], [196, 261.6, 329.6, 392], [196, 246.9, 293.7, 329.6]]
    const musicBus = ctx.createGain()
    musicBus.gain.value = 0.5
    musicBus.connect(filter('lowpass', 1100)).connect(master)
    const tone = (frequency: number, start: number, length: number, peak: number) => {
      const osc = ctx.createOscillator()
      osc.type = 'triangle'
      osc.frequency.value = frequency
      const env = ctx.createGain()
      env.gain.setValueAtTime(0, start)
      env.gain.linearRampToValueAtTime(peak, start + 0.9)
      env.gain.exponentialRampToValueAtTime(0.0001, start + length)
      osc.connect(env).connect(musicBus)
      osc.start(start)
      osc.stop(start + length + 0.1)
    }
    let step = Math.floor(Math.random() * chords.length)
    const music = () => {
      if (ctx.state === 'closed') return
      const chord = chords[step % chords.length]!
      step += 1
      const now = ctx.currentTime + 0.05
      chord.forEach((frequency, index) => tone(frequency, now + index * 0.12, 6.5, 0.045))
      if (Math.random() < 0.7) tone(chord[Math.floor(Math.random() * 4)]! * 2, now + 2.2 + Math.random() * 2, 3, 0.03)
      timers.add(setTimeout(music, 6000))
    }
    timers.add(setTimeout(music, 1500))
    // 가끔 물 끓는 소리와 잔 부딪히는 소리.
    every(20000, 45000, () => burst(7000, 0.6, 0.07, 1.2, 2.2, master))
    every(15000, 40000, () => {
      const tone = ctx.createOscillator()
      tone.type = 'sine'
      tone.frequency.value = 2300 + Math.random() * 900
      const envelope = gain(0)
      tone.connect(envelope)
      const now = ctx.currentTime
      envelope.gain.linearRampToValueAtTime(0.025, now + 0.004)
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.5)
      tone.start(now)
      tone.stop(now + 0.6)
    })
  } else {
    // 냉장고 윙윙: 50Hz와 100Hz를 천천히 떨게 한다.
    const hum = gain(0.05)
    for (const frequency of [50, 100, 150]) {
      const oscillator = ctx.createOscillator()
      oscillator.frequency.value = frequency
      oscillator.connect(gain(frequency === 50 ? 1 : 0.4, hum))
      oscillator.start()
      nodes.push(oscillator)
    }
    // 시계 초침: 똑딱을 번갈아 내고 간격에 아주 약한 흔들림을 둔다.
    let tock = false
    const tick = () => {
      if (ctx.state === 'closed') return
      burst(tock ? 1700 : 2200, 4, 0.5, 0.001, 0.045, master)
      tock = !tock
      const timer = setTimeout(() => { timers.delete(timer); tick() }, 1000 + (Math.random() - 0.5) * 14)
      timers.add(timer)
    }
    tick()
    // 가끔 냉장고 압축기가 켜졌다 꺼진다.
    every(25000, 70000, () => {
      const now = ctx.currentTime
      hum.gain.cancelScheduledValues(now)
      hum.gain.linearRampToValueAtTime(0.085, now + 2)
      hum.gain.linearRampToValueAtTime(0.05, now + 14)
    })
  }

  // 비: 중고역 잡음 위에 빗방울 소리가 무작위로 얹힌다.
  const rain = gain(0)
  loop(white, 1.0).connect(filter('bandpass', 2600, 0.5)).connect(rain)
  loop(brown, 1.3).connect(filter('lowpass', 900)).connect(gain(0.35, rain))
  every(60, 220, () => {
    if (rain.gain.value > 0.02) burst(3000 + Math.random() * 4000, 6, 0.1 * rain.gain.value * 4, 0.001, 0.03, master)
  })
  const rainLevel = 0.32

  const fade = (param: AudioParam, to: number, seconds: number) => {
    const now = ctx.currentTime
    param.cancelScheduledValues(now)
    param.setValueAtTime(param.value, now)
    param.linearRampToValueAtTime(to, now + seconds)
  }
  const resume = () => { if (ctx.state === 'suspended') void ctx.resume() }
  void ctx.resume()
  window.addEventListener('pointerdown', resume)
  window.addEventListener('keydown', resume)
  fade(master.gain, level(options.volume), 1.6)
  fade(rain.gain, options.raining ? rainLevel : 0, 1.2)

  return {
    setVolume: (volume) => fade(master.gain, level(volume), 0.3),
    setRain: (on) => fade(rain.gain, on ? rainLevel : 0, 2),
    stop: () => {
      window.removeEventListener('pointerdown', resume)
      window.removeEventListener('keydown', resume)
      timers.forEach(clearTimeout)
      timers.clear()
      fade(master.gain, 0, 0.4)
      setTimeout(() => {
        for (const node of nodes) { try { node.stop() } catch { /* 이미 멈춤 */ } }
        void ctx.close()
      }, 450)
    },
  }
}
