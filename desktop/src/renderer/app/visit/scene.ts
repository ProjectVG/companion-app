/** 놀러 가기 화면의 순수 함수. */
import { josa } from '../../../shared/names'
import type { Light, PlaceState, Scene, SceneLayers } from '../../../shared/visit'

const ORDER: Light[] = ['day', 'late', 'evening', 'night']

/** 없는 키는 가장 가까운 앞 키를 쓰고, 앞에 없으면 뒤에서 찾는다(character-pack.md). */
export function backgroundFor(scene: Scene, light: Light): string | undefined {
  const at = ORDER.indexOf(light)
  const nearest = [...ORDER.slice(0, at + 1).reverse(), ...ORDER.slice(at + 1)]
  return nearest.map((key) => scene.backgrounds[key]).find(Boolean)
}

/** 깊이층. backgroundFor와 같은 규칙으로 가까운 시간대를 쓴다. 층이 하나도 없으면 undefined(한 장 배경). */
export function layersFor(scene: Scene, light: Light): SceneLayers | undefined {
  const at = ORDER.indexOf(light)
  const nearest = [...ORDER.slice(0, at + 1).reverse(), ...ORDER.slice(at + 1)]
  return nearest.map((key) => scene.layers[key]).find(Boolean)
}

/** 나갈 때 보이는 바깥 그림. 가까운 시간대를 쓰고, 하나도 없으면 undefined(CSS 그라디언트). */
export function outsideFor(scene: Scene, light: Light): string | undefined {
  const at = ORDER.indexOf(light)
  const nearest = [...ORDER.slice(0, at + 1).reverse(), ...ORDER.slice(at + 1)]
  return nearest.map((key) => scene.outside[key]).find(Boolean)
}

/** 장면 제목의 시각. 예: "저녁 7:12" */
export function timeLabel(moment: Date): string {
  const hour = moment.getHours()
  const part = hour < 6 ? '새벽' : hour < 12 ? '아침' : hour < 17 ? '낮' : hour < 21 ? '저녁' : '밤'
  return `${part} ${hour % 12 || 12}:${String(moment.getMinutes()).padStart(2, '0')}`
}

const WHERE: Record<string, string> = { shop: '가게', home: '집', out: '밖' }

/** 장소 카드의 한 줄. 들어갈 수 없으면 disabled. */
export function placeStatus(state: PlaceState, character: string): { text: string; disabled: boolean } {
  if (state.locked) return { text: '아직은 갈 수 없어요', disabled: true }
  if (!state.open) return { text: '문 닫았어요', disabled: true }
  if (state.asleep) return { text: `${josa(character, '은/는')} 자고 있어요`, disabled: false }
  if (state.present) return { text: `${josa(character, '이/가')} 있어요`, disabled: false }
  return { text: awayText(state, character), disabled: false }
}

/** 캐릭터가 그곳에 없을 때 입력칸에 보이는 말. */
export function awayText(state: PlaceState, character: string): string {
  return `${josa(character, '은/는')} 지금 ${WHERE[state.where ?? ''] ?? '다른 곳'}에 있어요`
}
