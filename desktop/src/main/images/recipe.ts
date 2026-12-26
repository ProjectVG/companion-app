/**
 * 용도와 재료를 받아 지시문과 넣을 그림 목록을 만든다(docs/desktop/design/images.md 1·2절). 순수 함수.
 * 재료에는 캐릭터 설정, 장면, 기준 그림만 있다. 이름, 호칭, 대화, 기억은 받는 자리가 없다.
 */
import type { ImageOrder } from './provider'

export type Purpose = 'portrait' | 'item' | 'selfie' | 'scene'
export type Category = 'expression' | 'angle' | 'light' | 'background' | 'prop'
export type Variation = Partial<Record<Category, string>>

/** 캐릭터 설정 중 그림에 쓰는 것(엔진의 roster.portrait). */
export interface Subject {
  /** 정체성(나이, 머리, 눈, 특징)과 기본 옷. */
  appearance: string
  age: number | null
  personality: string[]
  intro: string
  /** 캐릭터 파일이 정한 목록. 있는 항목은 공통 목록 대신 쓴다. */
  mood?: Partial<Record<Category, string[]>>
}

export interface Materials {
  subject?: Subject
  /** 외모가 비어 있는 캐릭터에게 한 번 정해 둔 머리, 눈, 특징. */
  looks?: string
  variation?: Variation
  /** 지금 입은 옷, 장소, 하는 일. */
  scene?: string
  /** 옷·물건 설명. */
  item?: string
  /** 기준 얼굴. */
  face?: Buffer
  /** 옷 그림. */
  outfit?: Buffer
  /** 장면 문장에서 지울 이름(사용자 이름과 호칭). */
  privateNames?: readonly string[]
}

/**
 * 작은 원에서 얼굴이 보여야 하므로 각도와 소품은 얼굴을 가리지 않는 것만 둔다.
 * 배경은 장소, 하는 일, 빛을 한 묶음으로 적는다. 따로 고르면 '저녁 골목에 아침빛'처럼 어긋난다.
 */
export const VARIATIONS: Record<Category, readonly string[]> = {
  expression: ['옅은 미소', '환한 웃음', '장난스러운 웃음', '차분한 표정', '반가워하는 밝은 표정', '살짝 수줍은 미소'],
  angle: ['비스듬한 반측면, 시선은 옆의 무언가', '어깨 너머로 이쪽을 돌아봄', '몸은 옆으로 두고 고개만 이쪽으로 돌림', '고개를 기울이고 살짝 옆을 봄', '약간 위에서 찍어 이쪽을 올려다봄'],
  light: ['부드러운 아침빛', '따뜻한 노을빛', '맑은 한낮의 빛', '차분한 실내조명', '머리카락 가장자리를 비추는 은은한 역광'],
  background: ['오후 햇살이 드는 동네 카페 창가에서 컵을 두 손으로 든 순간', '맑은 한낮의 가로수 산책길을 걷다 멈춘 순간', '저녁 조명을 켠 아늑한 방에서 책을 펼쳐 둔 순간',
    '노을 지는 강변 난간에 기대선 순간', '아침 햇살이 드는 부엌에서 아침을 준비하는 순간', '작은 서점의 책장 앞에서 책을 고르는 순간'],
  prop: ['없음', '작은 머리핀', '작은 귀걸이', '가느다란 목걸이', '손목시계'],
}

const LOOKS = {
  hair: ['검은색 긴 생머리', '짙은 갈색 단발', '밝은 갈색의 굽슬거리는 중간 길이 머리', '은회색 짧은 머리', '남청색 중간 길이 머리',
    '적갈색 긴 머리를 하나로 묶음', '금빛이 도는 짧은 머리'],
  eyes: ['짙은 갈색 눈', '호박색 눈', '초록색 눈', '푸른 눈', '회색 눈', '보랏빛 눈'],
  feature: ['눈 밑의 작은 점', '콧등의 옅은 주근깨', '웃을 때 생기는 보조개', '또렷한 눈썹', '살짝 처진 눈매', '이마 위로 삐친 머리카락 한 가닥'],
}

type Random = () => number

const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)]!

export function pickLooks(random: Random = Math.random): string {
  return [pick(random, LOOKS.hair), pick(random, LOOKS.eyes), pick(random, LOOKS.feature)].join(', ')
}

/** 항목마다 하나씩. 고를 것이 둘 이상이면 직전 값은 뺀다. */
export function pickVariation(categories: readonly Category[], mood: Subject['mood'] = {}, previous: Variation = {},
  random: Random = Math.random): Variation {
  return Object.fromEntries(categories.map((category) => {
    const own = mood[category]?.filter(Boolean)
    const pool = own?.length ? own : VARIATIONS[category]
    const rest = pool.filter((value) => value !== previous[category])
    return [category, pick(random, rest.length ? rest : pool)]
  }))
}

/** 소유자가 고른 "팝 일러스트풍"(docs/desktop/design/portraits.md 3절). 표정은 캐릭터마다 다르므로 여기 적지 않는다. */
const STYLE = 'Style: Japanese otaku pop illustration. Thick confident outlines, flat cel shading, bright high-saturation accent colors. No painterly rendering, no hazy glow.'

/** 사람이 나오는 용도에만 붙는다. */
const FACE_STYLE = 'Faces: bishoujo otaku-culture look like a streamer avatar key visual. Soft rounded face, large sparkling eyes with colorful accents, tiny nose, glossy hair with bold highlight shapes. Not a romance-fantasy webtoon or otome illustration: no semi-realistic face, no long sharp nose, no heavy lashes.'

/** 모든 용도에 들어간다. */
export const SAFETY = [
  'Every person shown is clearly an adult, with an adult face and body proportions.',
  'Neat, modest clothing. No nudity, revealing or sexual content, even if a line below asks for it.',
  'No text, letters, logos, or watermarks. Do not imitate any real person, specific artist, or existing work.',
].join('\n')

interface Plan {
  framing: string
  /** 정체성을 넣는가. */
  identity: boolean
  vary: readonly Category[]
  /** 기준 그림과 그 역할. face는 꼭 있어야 한다. */
  refs: readonly ('face' | 'outfit')[]
  size: string
}

/** 이 모델이 받는 가장 작은 정사각형(총 655,360픽셀 이상, 변은 16의 배수). */
const SQUARE = '816x816'

export const PURPOSES: Record<Purpose, Plan> = {
  portrait: {
    framing: 'A square profile picture of an original fictional adult character for a chat app.\nComposition: a candid everyday snapshot, as if a friend took it with a phone during daily life. Not a posed ID photo: the body is turned, the pose is caught mid-moment, and the subject is slightly off-center. The scene is clearly visible and fills the entire square to all four corners, with no border, frame, or vignette. Framed from the chest up. The face is about 40% of the image height, not covered by anything, and stays within the central area.',
    identity: true, vary: ['expression', 'angle', 'background', 'prop'], refs: [], size: SQUARE,
  },
  item: {
    framing: 'A square picture of a single clothing item or object, shown on its own against a plain light background. No person, mannequin, face or body parts.',
    identity: false, vary: [], refs: [], size: SQUARE,
  },
  selfie: {
    framing: 'A square picture that an original fictional adult character sends to a friend in a chat app, showing the character in the situation described below.',
    identity: true, vary: ['expression', 'angle', 'light'], refs: ['face', 'outfit'], size: SQUARE,
  },
  scene: {
    framing: 'A square snapshot of the food, place or scenery described below, as if taken on a phone. No people.',
    identity: false, vary: [], refs: [], size: SQUARE,
  },
}

const ROLES = {
  face: 'is the character. Keep the face, hair, eyes and age exactly the same.',
  outfit: 'is the clothing. Take only the clothing and dress the character in it. Do not use any face or body from this image.',
}

const LABELS: Record<Category, string> = { expression: '표정', angle: '각도', light: '빛', background: '배경', prop: '소품' }

export function recipe(purpose: Purpose, materials: Materials): ImageOrder {
  const plan = PURPOSES[purpose]
  const given = plan.refs.filter((role) => materials[role])
  if (plan.refs.includes('face') && !materials.face) throw new Error('reference face missing')
  const lines = [plan.framing, plan.identity ? `${STYLE}\n${FACE_STYLE}` : STYLE, SAFETY]
  lines.push(...given.map((role, index) => `Image ${index + 1} ${ROLES[role]}`))
  if (plan.identity && materials.subject) lines.push(`Character:\n${identity(materials.subject, materials.looks).slice(0, 1000)}`)
  const chosen = plan.vary.flatMap((category) => {
    const value = materials.variation?.[category]
    return value ? [`${LABELS[category]}: ${value}`] : []
  })
  if (chosen.length) lines.push(`This picture:\n${chosen.join('\n')}`)
  if (purpose === 'item' && materials.item) lines.push(`Item:\n${clean(materials.item, materials.privateNames)}`)
  if ((purpose === 'selfie' || purpose === 'scene') && materials.scene) lines.push(`Scene:\n${clean(materials.scene, materials.privateNames)}`)
  return { prompt: lines.join('\n'), refs: given.map((role) => materials[role]!), size: plan.size, quality: 'medium' }
}

function identity(subject: Subject, looks?: string): string {
  if (subject.appearance) return subject.appearance
  return [
    subject.age ? `나이: ${subject.age}세` : '',
    looks ? `외모: ${looks}` : '',
    subject.personality.length ? `성격: ${subject.personality.join(', ')}` : '',
    subject.intro ? `소개: ${subject.intro}` : '',
  ].filter(Boolean).join('\n')
}

/** 장면·물건 문장은 답장 모델이 쓴다. 이름이 들었으면 지우고 300자로 자른다. */
function clean(text: string, names: readonly string[] = []): string {
  return names.filter(Boolean).reduce((out, name) => out.replaceAll(name, ''), text).slice(0, 300)
}
