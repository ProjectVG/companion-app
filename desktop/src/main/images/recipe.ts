/**
 * 용도와 재료를 받아 지시문과 넣을 그림 목록을 만든다(docs/desktop/design/images.md 1·2·14절). 순수 함수.
 * 사람 그림은 네 겹이다: 화풍(글+기준 그림) + 인물(글+기준 얼굴) + 복장(글 또는 옷 그림) + 배경.
 * 재료에는 캐릭터 설정, 장면, 기준 그림만 있다. 이름, 호칭, 대화, 기억은 받는 자리가 없다.
 */
import type { ImageOrder } from './provider'

export type Purpose = 'portrait' | 'item' | 'selfie' | 'scene'
export type Category = 'expression' | 'angle' | 'light' | 'background' | 'prop'
export type Variation = Partial<Record<Category, string>>

/** 캐릭터 설정 중 그림에 쓰는 것(엔진의 roster.portrait). */
export interface Subject {
  /** 정체성: 나이, 머리, 눈, 늘 지니는 장식. 옷은 적지 않는다. */
  appearance: string
  /** 기본 옷. */
  outfit?: string
  /** 앱에 담긴 기준 얼굴의 이름(desktop/art/characters). 캐릭터 파일이 정한다. */
  base?: string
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
  /** 장소와 하는 일. */
  scene?: string
  /** 기본 옷 대신 입을 옷. 옷 그림이 있으면 쓰지 않는다. */
  wear?: string
  /** 옷·물건 설명. */
  item?: string
  /** 화풍의 기준 그림. 모든 용도에 꼭 있어야 한다. */
  style?: Buffer
  /** 기준 얼굴. */
  face?: Buffer
  /** 옷 그림. 있으면 글보다 먼저다. */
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

/** 화풍 V1.4(docs/desktop/design/portraits.md 3절). 소유자가 정한 문장이다. 기준 그림과 함께 써야 같은 화풍이 나온다. */
const STYLE = [
  'Style: Japanese anime mobile game event illustration.',
  'Match the style reference\'s delicate pressure-sensitive colored lines, with slightly firmer tapered strokes only where a silhouette meets the background. Crisp two-dimensional cel shadow shapes and angular folds. Inside existing shadow masses feather a delicate second layer of form shading, visually equivalent to 10–12% opacity soft airbrush. Retain clean light planes.',
  'Gently lift midtones and selectively enrich muted local colors, keeping already vivid accents controlled. Keep shadows chromatic and the palette clear. Let the light belong to the scene.',
  'Avoid gray haze, blanket desaturation, harsh saturation, heavy outlines, photorealism, 3D gloss, bloom, sparkles, lettering, UI and watermark.',
].join('\n')

/** 사람이 나오는 용도에만 붙는다. */
const FACE_STYLE = 'Figure: fine hairline divisions inside the figure, light peach jaw line, dark tapered upper lashes, tiny iris glint, softly graded lower iris and matte skin. Group hair into interlocking locks with small broken highlights. Soft airbrush under the chin, among hair layers and in cloth folds. Keep the background quieter than the face. Natural anatomy: each arm connects from shoulder to wrist, and each hand has five fingers.'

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
  /** 기준 그림. 화풍은 모든 용도의 마지막에 붙으므로 적지 않는다. */
  refs: readonly ('face' | 'outfit')[]
  /** 기준 얼굴 없이는 만들지 않는가. */
  needsFace?: boolean
  size: string
}

/** 이 모델이 받는 가장 작은 정사각형(총 655,360픽셀 이상, 변은 16의 배수). */
const SQUARE = '816x816'

export const PURPOSES: Record<Purpose, Plan> = {
  portrait: {
    framing: 'A square profile picture of an original fictional adult character for a chat app.\nComposition: one candid everyday moment. Not a posed ID photo: the body is turned, the pose is caught mid-moment, and the subject is slightly off-center. The scene is clearly visible and fills the entire square to all four corners, with no border, frame, or vignette. Framed from the chest up. The face is about 40% of the image height, not covered by anything, and stays within the central area.',
    identity: true, vary: ['expression', 'angle', 'background'], refs: ['face', 'outfit'], size: SQUARE,
  },
  item: {
    framing: 'A square picture of a single clothing item or object, shown on its own against a plain light background. Front view, laid out flat, with every part and color clearly visible. No person, mannequin, face or body parts.',
    identity: false, vary: [], refs: [], size: SQUARE,
  },
  selfie: {
    framing: 'A square picture that an original fictional adult character sends to a friend in a chat app, showing the character in the situation described below.',
    identity: true, vary: ['expression', 'angle', 'light'], refs: ['face', 'outfit'], needsFace: true, size: SQUARE,
  },
  scene: {
    framing: 'A square snapshot of the food, place or scenery described below, as if taken on a phone. No people.',
    identity: false, vary: [], refs: [], size: SQUARE,
  },
}

const ROLES = {
  face: 'is the character. Keep the face, hair, eyes, hair ornaments and age exactly the same. Do not copy its clothing, pose, expression or background.',
  outfit: 'is the clothing. Take only the clothing and dress the character in it exactly, with the same shape, colors and details. Do not use any face or body from this image.',
  style: 'is the style reference. Take only its line weight, facial abstraction, cel shading, airbrushed shadows and color handling. Never take its person, hair, clothing, objects, sky or composition.',
}

const LABELS: Record<Category, string> = { expression: '표정', angle: '각도', light: '빛', background: '배경', prop: '소품' }

export function recipe(purpose: Purpose, materials: Materials): ImageOrder {
  const plan = PURPOSES[purpose]
  const { subject, variation, privateNames } = materials
  // 화풍 그림 없이 만들면 요금만 들고 다른 화풍이 나온다.
  if (!materials.style) throw new Error('style reference missing')
  if (plan.needsFace && !materials.face) throw new Error('reference face missing')
  const given = [...plan.refs.filter((role) => materials[role]), 'style' as const]
  const lines = [plan.framing, plan.identity ? `${STYLE}\n${FACE_STYLE}` : STYLE, SAFETY]
  lines.push(...given.map((role, index) => `Image ${index + 1} ${ROLES[role]}`))
  if (plan.identity) {
    if (subject) lines.push(`Character:\n${identity(subject, materials.looks).slice(0, 1000)}`)
    const wear = materials.wear ? clean(materials.wear, privateNames) : subject?.outfit?.slice(0, 500)
    if (materials.outfit) lines.push(`Outfit: exactly the clothing in Image ${given.indexOf('outfit') + 1}.`)
    else if (wear) lines.push(`Outfit:\n${wear}`)
  }
  const chosen = plan.vary.flatMap((category) => {
    const value = variation?.[category]
    return value ? [`${LABELS[category]}: ${value}`] : []
  })
  if (chosen.length) lines.push(`This picture:\n${chosen.join('\n')}`)
  if (purpose === 'item' && materials.item) lines.push(`Item:\n${clean(materials.item, privateNames)}`)
  if ((purpose === 'selfie' || purpose === 'scene') && materials.scene) lines.push(`Scene:\n${clean(materials.scene, privateNames)}`)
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
