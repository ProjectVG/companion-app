/** 놀러 가기(screens.md 5절)의 타입. 열림·닫힘은 엔진이, 그림과 물건 자리는 팩이 정한다. */
import type { AvatarModel } from './avatar'
import type { Result, SendReceipt } from './ipc'

export type Place = 'shop' | 'home'
export type Verb = 'look' | 'pet'
/** 배경 키(character-pack.md). */
export type Light = 'day' | 'late' | 'evening' | 'night'

export interface PlaceState {
  place: Place
  /** 들어갈 수 있다. 가게는 영업시간에만 열린다. */
  open: boolean
  /** 집은 친밀도가 낮으면 잠겨 있다. */
  locked: boolean
  /** 서하가 지금 그곳에 있다. */
  present: boolean
  asleep: boolean
  light: Light
  /** 06~10시. 낮 그림에 아침 빛을 얹는다. */
  morning: boolean
  /** 서하가 지금 하는 일. */
  label: string
  where: string | null
}

export interface PlacesState {
  places: PlaceState[]
  /** 'rain' 등. 날씨가 아직 없으면 null. */
  sky: string | null
}

/** 먼지 스프라이트 시트. rows의 키는 sleep·tail·sit·walk. 칸은 frame 크기, 한 행이 동작 하나다. */
export interface CatSprite {
  image: string
  frame: [number, number]
  rows: Record<string, { row: number; frames: number; fps: number }>
  /** 먼지가 앉는 자리들(칸 전체의 화면 비율 [x, y, 너비, 높이]). 걸어서 옮겨 다닌다. */
  spots: Array<[number, number, number, number]>
}

export interface SceneObject {
  id: string
  name: string
  /** 배경 크기에 대한 비율 [x, y, 너비, 높이]. */
  rect: [number, number, number, number]
  image: string | null
  actor: 'cat' | null
  /** 먼지의 그림. 없으면 화면이 도형 고양이를 그린다. */
  sprite: CatSprite | null
  verbs: Verb[]
  desc: string
}

export interface Scene {
  place: Place
  name: string
  backgrounds: Partial<Record<Light, string>>
  size: [number, number]
  /** anchor는 발(또는 아래 끝) 위치, scale은 장면 높이에 대한 키. */
  character: { anchor: [number, number]; scale: number }
  objects: SceneObject[]
  rain: boolean
  /** 창 유리의 화면 비율 [x, y, 너비, 높이]. 비 줄기와 햇빛이 여기서 나온다. */
  window: [number, number, number, number] | null
  /** 깊이 3층(뒤·가운데·앞). 있으면 시차로 움직인다. 없으면 backgrounds 한 장을 쓴다. */
  layers: Partial<Record<Light, SceneLayers>>
  /** 나갈 때 잠깐 보이는 바깥(골목에서 본 정면). 시간대별 한 장. 없으면 CSS 그라디언트가 대신한다. */
  outside: Partial<Record<Light, string>>
}

export interface SceneLayers {
  back: string
  mid: string
  front: string
}

export interface Scenes {
  scenes: Scene[]
  /** 팩의 정지 얼굴. 키는 옷 이름(shop, home, out). */
  faces: Record<string, string>
  /** 팩의 Live2D 모델. 없으면 장면은 정지 그림을 쓴다. */
  avatar?: AvatarModel | null
}

export type VisitRequest =
  | { op: 'scenes' | 'places' }
  | { op: 'enter'; place: Place }
  | { op: 'act'; sessionId: string; object: string; verb: Verb }
  | { op: 'leave'; sessionId: string }
  | { op: 'say'; place: Place; text: string; messageId: string }

export interface VisitResults {
  scenes: Scenes
  places: PlacesState
  enter: { sessionId: string; greeting: boolean }
  act: { reacts: boolean }
  leave: { farewell: string | null }
  say: SendReceipt
}

export interface VisitApi {
  request<R extends VisitRequest>(request: R): Promise<Result<VisitResults[R['op']]>>
}
