/** 렌더러가 보낸 인자 검사와 채널별 허용 창. */
import { z } from 'zod'
import { CHANNEL, type WindowKind } from '../../shared/ipc'

export const requests = {
  [CHANNEL.stateSnapshot]: { windows: ['app', 'overlay', 'call', 'ringing'], args: z.undefined() },
  [CHANNEL.convSend]: {
    windows: ['app', 'overlay', 'call'],
    args: z.strictObject({
      text: z.string().max(4000).refine((text) => text.trim().length > 0),
      messageId: z.uuid(),
    }),
  },
  [CHANNEL.convPage]: {
    windows: ['app'],
    args: z.strictObject({ limit: z.int().min(1).max(200), beforeAt: z.string().max(40).optional() }),
  },
  [CHANNEL.convRetry]: {
    windows: ['app'],
    args: z.strictObject({ turnId: z.string().min(1).max(100), attempt: z.int().min(1) }),
  },
  [CHANNEL.convSearch]: { windows: ['app'], args: z.strictObject({ query: z.string().min(1).max(200) }) },
  [CHANNEL.convDelete]: { windows: ['app'], args: z.strictObject({ seq: z.int().min(1) }) },
  [CHANNEL.convDraft]: { windows: ['app'], args: z.strictObject({ text: z.string().max(4000).optional() }) },
  [CHANNEL.convSeen]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.modelsPrepare]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.modelsCancel]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.overlayConfig]: { windows: ['overlay'], args: z.undefined() },
  [CHANNEL.overlaySetIgnoreMouse]: { windows: ['overlay'], args: z.strictObject({ ignore: z.boolean() }) },
} satisfies Record<string, { windows: WindowKind[]; args: z.ZodType }>

export type RequestChannel = keyof typeof requests

export function allowed(channel: RequestChannel, kind: WindowKind | null): boolean {
  return kind !== null && (requests[channel].windows as WindowKind[]).includes(kind)
}
