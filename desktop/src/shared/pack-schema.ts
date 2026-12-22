/**
 * 캐릭터 팩에서 앱이 읽는 부분(character-pack.md 3절). 규칙은 engine의 world/photos.py와 같고,
 * 두 시험이 같은 예제 팩을 넣는다.
 */
import { z } from 'zod'

const words = <T extends z.ZodTypeAny>(item: T) => z.array(item)

export const packSchema = z.object({ format: z.literal(1), character_id: z.string().min(1) })

export const photosSchema = z.array(z.object({
  id: z.string().min(1),
  /** photos/ 바로 아래의 파일 이름. */
  file: z.string().regex(/^[^/\\:]+$/).refine((name) => !name.includes('..')),
  tags: words(z.string().min(1)).min(1),
  season: words(z.enum(['spring', 'summer', 'autumn', 'winter', 'all'])).optional(),
  time: words(z.enum(['morning', 'noon', 'afternoon', 'evening', 'night', 'any'])).optional(),
  weather: words(z.enum(['clear', 'cloudy', 'rain', 'snow', 'any'])).optional(),
  desc: z.string().min(1).max(80),
})).refine((items) => new Set(items.map((item) => item.id)).size === items.length)

// 여기부터는 같이 있기(R3)가 읽는 부분. 모르는 필드는 무시한다.

export const packJson = z.object({
  format: z.literal(1),
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(40),
  character_id: z.string().min(1).max(100),
  rights: z.object({ summary: z.string().max(500), distributable: z.boolean() }).optional(),
})

const expression = z.union([z.object({ file: z.string() }), z.record(z.string(), z.number())])
const parts = z.object({ parts: z.record(z.string(), z.number()) })

export const avatarMap = z.object({
  renderer: z.literal('live2d').default('live2d'),
  /** 앱의 표준 이름 → 모델 파라미터 id */
  params: z.record(z.string(), z.string()).default({}),
  expressions: z.record(z.string(), expression).default({}),
  outfits: z.record(z.string(), parts).default({}),
  props: z.record(z.string(), parts).default({}),
  motions: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.null()])).default({}),
  hit_areas: z.record(z.string(), z.object({ y: z.tuple([z.number(), z.number()]) })).default({}),
  mood_map: z.record(z.string(), z.string()).default({}),
})

export type AvatarMap = z.infer<typeof avatarMap>

export const voiceJson = z.object({
  engine: z.string().max(60),
  speaker: z.string().max(100).optional(),
  model_dir: z.string().max(500).optional(),
  language: z.string().max(40).default('Korean'),
  speed: z.number().min(0.9).max(1.1).default(1),
  ref_audio: z.string().max(500).optional(),
  ref_text: z.string().max(1000).optional(),
})

export type VoiceJson = z.infer<typeof voiceJson>

/** 표준 이름 → Cubism 표준 id. avatar-map이 없거나 빠진 키는 이 값을 쓴다. 모델에 없으면 건너뛴다. */
export const DEFAULT_PARAMS: Readonly<Record<string, string>> = {
  mouth_open: 'ParamMouthOpenY', mouth_form: 'ParamMouthForm',
  eye_l: 'ParamEyeLOpen', eye_r: 'ParamEyeROpen',
  eye_smile_l: 'ParamEyeLSmile', eye_smile_r: 'ParamEyeRSmile',
  brow_l_y: 'ParamBrowLY', brow_r_y: 'ParamBrowRY',
  brow_l_angle: 'ParamBrowLAngle', brow_r_angle: 'ParamBrowRAngle',
  gaze_x: 'ParamEyeBallX', gaze_y: 'ParamEyeBallY',
  head_x: 'ParamAngleX', head_y: 'ParamAngleY', head_z: 'ParamAngleZ',
  body_x: 'ParamBodyAngleX', breath: 'ParamBreath', cheek: 'ParamCheek',
}
