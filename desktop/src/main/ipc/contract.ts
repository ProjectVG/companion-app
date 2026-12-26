/** 렌더러가 보낸 인자 검사와 채널별 허용 창. */
import { z } from 'zod'
import { CHANNEL, type WindowKind } from '../../shared/ipc'
import { validAppName, validName } from '../../shared/names'
import { MAX_PHOTOS, PHOTO_ID, PHOTO_MAX_BYTES } from '../../shared/photo'
import { PORTRAIT_SIZE } from '../../shared/portrait'
import { MY_NAME_MAX, ROOM_ID } from '../../shared/rooms'

const id = z.string().min(1).max(100)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

/** 명단에 있는지는 처리기가 본다. */
const roomId = z.string().regex(ROOM_ID)
const kind = z.enum(['fact', 'preference', 'relationship', 'promise', 'instruction', 'episode', 'event'])

export const studyRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('memory.list'), roomId }),
  z.strictObject({ op: z.literal('memory.add'), roomId, text: z.string().max(500).refine((text) => text.trim().length > 0), kind }),
  z.strictObject({ op: z.literal('memory.correct'), roomId, memoryId: id, text: z.string().min(1).max(500) }),
  z.strictObject({ op: z.enum(['memory.archive', 'memory.restore', 'memory.deletePreview']), roomId, memoryId: id }),
  z.strictObject({ op: z.literal('memory.delete'), roomId, memoryId: id, redactSources: z.boolean() }),
  z.strictObject({ op: z.literal('history.days'), roomId }),
  z.strictObject({ op: z.literal('engine.settings'), roomId }),
  z.strictObject({
    op: z.literal('engine.update'),
    roomId,
    changes: z.strictObject({
      proactive: z.strictObject({ enabled: z.boolean(), max_per_day: z.int().min(0).max(24),
        quiet_start: hhmm, quiet_end: hhmm }).partial(),
      usage: z.strictObject({ daily_call_limit: z.int().min(0).max(100_000) }),
      world: z.strictObject({ reply_pace: z.enum(['realistic', 'fast']) }),
      calls: z.strictObject({ enabled: z.boolean(), from: hhmm, to: hhmm, video: z.boolean() }).partial(),
      character: z.strictObject({ name: z.string().refine((name) => validName(name) === name).nullable() }),
    }).partial(),
  }),
  z.strictObject({
    op: z.literal('app.update'),
    changes: z.strictObject({ onboarded: z.boolean(), autoPortrait: z.boolean(), notificationPreview: z.boolean(), doNotDisturb: z.boolean(),
      theme: z.enum(['system', 'light', 'dark']), model: z.string().regex(/^[\w.:-]{1,100}$/),
      feedNotification: z.boolean(), sttComputeType: z.enum(['int8_float16', 'float16']),
      sttEngine: z.enum(['openai', 'local']),
      voiceEnabled: z.boolean(), voiceSpeaker: z.string().max(100), voiceVolume: z.number().min(0).max(1),
      voiceSpeed: z.number().min(0.9).max(1.1), overlayScale: z.number().min(0.6).max(1.4),
      overlayOnTop: z.boolean(), overlayOutfit: z.string().max(60),
      appName: z.string().refine((name) => validAppName(name) === name).nullable() }).partial(),
  }),
  z.strictObject({ op: z.literal('key.save'), key: z.string().min(8).max(500).regex(/^\S+$/) }),
  z.strictObject({ op: z.literal('data.wipe'), clearKey: z.boolean() }),
  z.strictObject({ op: z.literal('data.export'), roomId: roomId.optional() }),
  z.strictObject({ op: z.enum(['key.clear', 'model.check', 'diagnostics.export', 'folder.open', 'releases.open',
    'pack.choose', 'pack.clear', 'voice.choosePython', 'voice.chooseExtra', 'voice.chooseModel', 'voice.chooseStt']) }),
])

export const roomsRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['open', 'counts', 'remove', 'reset', 'folder']), roomId }),
  z.strictObject({ op: z.literal('prefs'), roomId, pinned: z.boolean().optional(), muted: z.boolean().optional() }),
  z.strictObject({ op: z.enum(['templates', 'me']) }),
  z.strictObject({ op: z.literal('add'), template: z.string().regex(/^[a-z0-9-]{1,40}$/) }),
  z.strictObject({ op: z.literal('setMe'), name: z.string().max(MY_NAME_MAX) }),
])

export const portraitRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('pick') }),
  z.strictObject({ op: z.literal('save'), roomId,
    // 화면이 자른 JPEG. 압축 없는 크기보다 클 수 없다.
    bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length <= PORTRAIT_SIZE * PORTRAIT_SIZE * 4) }),
  z.strictObject({ op: z.enum(['generate', 'remove']), roomId }),
])

const place = z.enum(['shop', 'home'])
export const visitRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['scenes', 'places']) }),
  z.strictObject({ op: z.literal('enter'), place }),
  z.strictObject({ op: z.literal('act'), sessionId: id, object: z.string().min(1).max(60), verb: z.enum(['look', 'pet']) }),
  z.strictObject({ op: z.literal('leave'), sessionId: id }),
  z.strictObject({ op: z.literal('say'), place, messageId: z.uuid(),
    text: z.string().max(4000).refine((text) => text.trim().length > 0) }),
])

const postId = z.string().min(1).max(100)

export const feedRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), account: z.enum(['shop', 'personal']), beforeId: postId.optional(),
    limit: z.int().min(1).max(30) }),
  z.strictObject({ op: z.literal('like'), postId, liked: z.boolean() }),
  z.strictObject({ op: z.literal('comment'), postId, text: z.string().max(200).refine((text) => text.trim().length > 0) }),
  z.strictObject({ op: z.literal('remove'), seq: z.int().min(1) }),
  z.strictObject({ op: z.enum(['seen', 'unlockSeen']) }),
])

export const requests = {
  [CHANNEL.visit]: { windows: ['app'], args: visitRequest },
  [CHANNEL.rooms]: { windows: ['app'], args: roomsRequest },
  [CHANNEL.portrait]: { windows: ['app'], args: portraitRequest },
  [CHANNEL.feed]: { windows: ['app'], args: feedRequest },
  [CHANNEL.study]: { windows: ['app'], args: studyRequest },
  [CHANNEL.stateSnapshot]: { windows: ['app', 'overlay', 'call', 'ringing'], args: z.undefined() },
  [CHANNEL.convSend]: {
    windows: ['app', 'overlay', 'call'],
    args: z.strictObject({
      roomId,
      text: z.string().max(4000),
      messageId: z.uuid(),
      channel: z.enum(['overlay', 'call']).optional(),
      photos: z.array(z.strictObject({
        id: z.string().regex(PHOTO_ID),
        bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length <= PHOTO_MAX_BYTES),
      })).min(1).max(MAX_PHOTOS).refine((photos) => new Set(photos.map((photo) => photo.id)).size === photos.length).optional(),
    })
      // 글이나 사진 가운데 하나는 있어야 한다. 사진은 메시지 창에서만 보낸다.
      .refine(({ text, photos }) => text.trim().length > 0 || !!photos)
      .refine(({ channel, photos }) => !channel || !photos),
  },
  [CHANNEL.convPage]: {
    windows: ['app'],
    args: z.strictObject({ roomId, limit: z.int().min(1).max(200), beforeAt: z.string().max(40).optional() }),
  },
  [CHANNEL.convRetry]: {
    windows: ['app', 'overlay'],
    args: z.strictObject({ roomId, turnId: z.string().min(1).max(100), attempt: z.int().min(1) }),
  },
  [CHANNEL.convSearch]: { windows: ['app'], args: z.strictObject({ roomId, query: z.string().min(1).max(200) }) },
  [CHANNEL.convDelete]: { windows: ['app'], args: z.strictObject({ roomId, seq: z.int().min(1) }) },
  [CHANNEL.convDraft]: { windows: ['app'], args: z.strictObject({ roomId, text: z.string().max(4000).optional() }) },
  [CHANNEL.convSeen]: { windows: ['app'], args: z.strictObject({ roomId: roomId.nullable() }) },
  [CHANNEL.engineRestart]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.modelsPrepare]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.modelsCancel]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.overlayConfig]: { windows: ['overlay', 'call'], args: z.undefined() },
  [CHANNEL.overlaySetIgnoreMouse]: { windows: ['overlay'], args: z.strictObject({ ignore: z.boolean() }) },
  [CHANNEL.overlayToggle]: { windows: ['app', 'overlay'], args: z.undefined() },
  [CHANNEL.overlayHide]: { windows: ['overlay'], args: z.undefined() },
  [CHANNEL.overlayDrag]: { windows: ['overlay'], args: z.strictObject({ phase: z.enum(['start', 'move', 'end']) }) },
  [CHANNEL.overlayScale]: { windows: ['overlay'], args: z.strictObject({ scale: z.number().min(0.3).max(3) }) },
  [CHANNEL.overlayMenu]: { windows: ['overlay'], args: z.undefined() },
  [CHANNEL.overlayInput]: { windows: ['overlay'], args: z.strictObject({ open: z.boolean() }) },
  [CHANNEL.overlayOpenApp]: { windows: ['overlay'], args: z.undefined() },
  [CHANNEL.voiceSay]: {
    windows: ['overlay', 'call'],
    args: z.strictObject({ streamId: z.string().regex(/^[\w.:-]{1,80}$/), text: z.string().min(1).max(120) }),
  },
  [CHANNEL.voiceStop]: { windows: ['overlay', 'call'], args: z.undefined() },
  [CHANNEL.callDial]: { windows: ['app'], args: z.strictObject({ roomId, video: z.boolean() }) },
  [CHANNEL.callAnswer]: { windows: ['ringing'], args: z.strictObject({ accept: z.boolean() }) },
  [CHANNEL.callHangup]: { windows: ['call'], args: z.undefined() },
  [CHANNEL.callListen]: {
    windows: ['call'],
    args: z.strictObject({
      // 2초 분량까지.
      pcm: z.instanceof(Uint8Array).refine((pcm) => pcm.length <= 64_000 && pcm.length % 2 === 0),
      speaking: z.boolean(), headphones: z.boolean(), ptt: z.boolean(), end: z.boolean(),
    }),
  },
  [CHANNEL.callInterrupt]: {
    windows: ['call'],
    args: z.strictObject({ turnId: z.string().min(1).max(100), attempt: z.int().min(1),
      messageIndex: z.int().min(0).max(10), chars: z.int().min(0).max(4000) }),
  },
  [CHANNEL.callList]: { windows: ['app'], args: z.undefined() },
  [CHANNEL.voiceDictate]: {
    windows: ['overlay'],
    args: z.strictObject({
      pcm: z.instanceof(Uint8Array).refine((pcm) => pcm.length <= 64_000 && pcm.length % 2 === 0),
      end: z.boolean(),
    }),
  },
  [CHANNEL.callPrefs]: {
    windows: ['app', 'call'],
    args: z.strictObject({ micId: z.string().max(300), headphones: z.boolean(), talkMode: z.enum(['open', 'ptt']),
      subtitles: z.boolean(), ringSound: z.boolean() }).partial(),
  },
} satisfies Record<string, { windows: WindowKind[]; args: z.ZodType }>

export type RequestChannel = keyof typeof requests

export function allowed(channel: RequestChannel, kind: WindowKind | null): boolean {
  return kind !== null && (requests[channel].windows as WindowKind[]).includes(kind)
}
