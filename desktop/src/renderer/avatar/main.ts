/**
 * 아바타만 그리는 문서. Live2D에 필요한 wasm과 pack: 읽기는 이 문서와 오버레이에만 열려 있다.
 * preload가 없어 앱의 기능을 부를 수 없고, 담는 화면의 말(shared/avatar.ts)만 듣는다.
 */
import { toAvatar, type FromAvatar, type ToAvatar } from '../../shared/avatar'
import { Director } from '../character/director'
import { partsFor } from '../character/parts'
import { loadCubismCore } from '../overlay/core'
import type { EmbeddedStage } from '../overlay/stage'

const canvas = document.getElementById('stage') as HTMLCanvasElement
let state: Extract<ToAvatar, { type: 'state' }> = { type: 'state', activity: 'day_off', mood: 'neutral',
  together: 'idle', outfit: null, props: [] }
let speech: Extract<ToAvatar, { type: 'speech' }> = { type: 'speech', speaking: false, listening: false,
  thinking: false }
let stage: EmbeddedStage | null = null
let dress = () => {}
let loading = false

const reply = (message: FromAvatar) => window.parent.postMessage(message, '*')

async function load({ modelUrl, avatarMap }: Extract<ToAvatar, { type: 'load' }>): Promise<void> {
  // 한 캔버스에 무대는 한 번만 만들 수 있다. 팩이 바뀌면 담는 화면이 문서를 새로 연다.
  if (loading) return
  loading = true
  try {
    await loadCubismCore()
    const { startStage } = await import('../overlay/stage')
    const director = new Director({ map: avatarMap ?? undefined })
    stage = await startStage(canvas, modelUrl, {
      mode: 'embedded',
      map: avatarMap,
      frame: (dt) => director.update(dt, {
        activity: state.activity, mood: state.mood, together: state.together,
        listening: speech.listening, thinking: speech.thinking && !speech.speaking, speaking: speech.speaking,
        mouth: speech.level ?? (speech.speaking ? Math.abs(Math.sin(performance.now() / 90)) * 0.6 : 0),
        pointer: null,
      }),
    })
    dress = () => {
      if (avatarMap) stage?.setParts(partsFor(avatarMap, state.outfit, state.props))
    }
    dress()
    reply({ type: 'load', ok: true })
  } catch (error) {
    console.error('avatar_stage_failed', error)
    reply({ type: 'load', ok: false })
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return
  const parsed = toAvatar.safeParse(event.data)
  if (!parsed.success) return
  const message = parsed.data
  if (message.type === 'load') void load(message)
  else if (message.type === 'speech') speech = message
  else if (message.type === 'resize') stage?.refit()
  else {
    state = message
    dress()
  }
})
