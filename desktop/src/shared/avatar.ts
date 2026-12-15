/**
 * 아바타 전용 문서(avatar/avatar.html)와 그것을 담는 화면이 postMessage로 주고받는 말(r0-decisions 2절).
 * 방문 장면과 영상 통화가 같이 쓴다. 종류는 이 네 가지뿐이고 대화 글은 넘기지 않는다.
 */
import { z } from 'zod'
import { avatarMap } from './pack-schema'

// 앱 창의 CSP에는 eval이 없다. zod가 시험 삼아 new Function을 부르지 않게 한다.
z.config({ jitless: true })

/** 담는 화면 → 아바타 */
export const toAvatar = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('load'), modelUrl: z.string().startsWith('pack://'), avatarMap: avatarMap.nullable() }),
  /** 일과와 모습. */
  z.strictObject({ type: z.literal('state'), activity: z.string().max(60), mood: z.string().max(60),
    together: z.enum(['idle', 'focus', 'rest']), outfit: z.string().max(60).nullable(),
    props: z.array(z.string().max(60)).max(20) }),
  /** 말하는 중인지와 입 벌림. level이 없으면 아바타가 음절처럼 여닫는다. */
  z.strictObject({ type: z.literal('speech'), speaking: z.boolean(), listening: z.boolean(), thinking: z.boolean(),
    level: z.number().min(0).max(1).optional() }),
  z.strictObject({ type: z.literal('resize'), width: z.number().positive(), height: z.number().positive() }),
])

/** 아바타 → 담는 화면: load의 결과. 실패하면 담는 화면이 정지 그림을 그대로 둔다. */
export const fromAvatar = z.strictObject({ type: z.literal('load'), ok: z.boolean() })

export type ToAvatar = z.infer<typeof toAvatar>
export type FromAvatar = z.infer<typeof fromAvatar>
export type AvatarModel = Pick<Extract<ToAvatar, { type: 'load' }>, 'modelUrl' | 'avatarMap'>
