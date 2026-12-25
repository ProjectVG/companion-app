/**
 * 앱이 소유하는 설정(architecture.md 8절). 대화 규칙(먼저 연락, 조용한 시간 등)은 엔진이 소유한다.
 * 쓰기는 임시 파일에 쓴 뒤 이름을 바꾼다. 읽을 수 없으면 기본값으로 시작하고 원본은 옆에 남긴다.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { PRIMARY_ROOM } from '../../shared/rooms'

/** 방마다 두는 것(characters.md 7절). */
const room = z.object({
  draft: z.string().max(4000).default(''),
  /** 마지막으로 알린 캐릭터 말의 시각. */
  notifiedAt: z.string().max(40).default(''),
  /** 여기까지 읽었다. */
  readAt: z.string().max(40).default(''),
  pinned: z.boolean().default(false),
  muted: z.boolean().default(false),
  /** 엔진이 뜨기 전 화면에 쓰는 사본. */
  name: z.string().max(40).default(''),
  intro: z.string().max(600).default(''),
})

export type RoomSettings = z.infer<typeof room>

const schema = z.object({
  version: z.literal(1).default(1),
  onboarded: z.boolean().default(false),
  /** null이면 기본 앱 이름(shared/names.ts). */
  appName: z.string().min(1).max(20).nullable().default(null).catch(null),
  /** 엔진 설정 character.name의 사본. 엔진이 뜨기 전 화면에 쓰고, 엔진 값이 항상 우선이다. */
  characterName: z.string().max(12).default('').catch(''),
  /** 실제 응답에 쓰는 OpenAI 모델 ID. 비어 있으면 모델을 연결하지 않는다. */
  model: z.string().regex(/^[\w.:-]{0,100}$/).default('gpt-6.2-sol'),
  notificationPreview: z.boolean().default(false),
  /** 친구를 추가하면 프로필 이미지를 AI로 만든다(요금이 청구된다). */
  autoPortrait: z.boolean().default(true),
  /** 자동 생성을 기다리는 캐릭터 id. */
  portraitPending: z.array(z.string().max(40)).max(20).default([]).catch([]),
  doNotDisturb: z.boolean().default(false),
  theme: z.enum(['system', 'light', 'dark']).default('dark'),
  packDir: z.string().max(1000).nullable().default(null),
  /** 방이 하나이던 때의 값. 리리아의 방으로 옮기고 비운다. */
  draft: z.string().max(4000).default(''),
  voiceEnabled: z.boolean().default(false),
  /** CUDA torch가 있는 파이썬 실행 파일과, 설치 없이 넣을 폴더(faster-qwen3-tts) */
  voicePython: z.string().max(1000).default(''),
  voiceExtraPath: z.string().max(1000).default(''),
  /** 팩에 모델이 없을 때 쓰는 모델 폴더와 화자 */
  voiceModelDir: z.string().max(1000).default(''),
  voiceSpeaker: z.string().max(100).default(''),
  voiceVolume: z.number().min(0).max(1).default(0.8),
  voiceSpeed: z.number().min(0.9).max(1.1).default(1),
  /** 통화의 듣기를 돌리는 곳. openai면 말한 녹음이 OpenAI로 간다. */
  sttEngine: z.enum(['openai', 'local']).default('openai').catch('openai'),
  /** 내 PC 듣기의 faster-whisper 모델 폴더. 비어 있으면 그 방식으로는 통화할 수 없다. */
  sttModelDir: z.string().max(1000).default(''),
  sttComputeType: z.enum(['int8_float16', 'float16']).default('int8_float16'),
  callMicId: z.string().max(300).default(''),
  callHeadphones: z.boolean().default(false),
  callTalkMode: z.enum(['open', 'ptt']).default('open'),
  callSubtitles: z.boolean().default(true),
  callRingSound: z.boolean().default(true),
  overlayScale: z.number().min(0.6).max(1.4).default(1),
  overlayOnTop: z.boolean().default(true),
  overlayOutfit: z.string().max(60).default('auto'),
  overlayPosition: z.object({ x: z.number(), y: z.number() }).nullable().default(null),
  overlayDock: z.enum(['', 'left', 'right']).default(''),
  overlayGreeted: z.boolean().default(false),
  /** 방이 하나이던 때의 값. 리리아의 방으로 옮기고 비운다. */
  notifiedAt: z.string().max(40).default(''),
  rooms: z.record(z.string().max(50), room).default({}).catch({}),
  /** 마지막에 보던 방. */
  activeRoom: z.string().max(50).default('').catch(''),
  feedNotification: z.boolean().default(false),
  /** 피드를 마지막으로 본 새 글의 시각. */
  feedSeenAt: z.string().max(40).default(''),
  feedUnlockSeen: z.boolean().default(false),
})

export type AppSettings = z.infer<typeof schema>

export class SettingsStore {
  private value: AppSettings

  constructor(private readonly path: string, now: () => Date = () => new Date()) {
    this.value = read(path)
    this.moveSingleRoom(now)
  }

  get current(): Readonly<AppSettings> {
    return this.value
  }

  update(change: Partial<AppSettings>): AppSettings {
    this.value = schema.parse({ ...this.value, ...change })
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.value, null, 2), 'utf8')
    renameSync(`${this.path}.tmp`, this.path)
    return this.value
  }

  /** 방 하나의 설정을 바꾼다. */
  room(roomId: string, change: Partial<RoomSettings>): void {
    const next = room.parse({ ...this.value.rooms[roomId], ...change })
    if (JSON.stringify(next) === JSON.stringify(this.value.rooms[roomId])) return
    this.update({ rooms: { ...this.value.rooms, [roomId]: next } })
  }

  forgetRoom(roomId: string): void {
    const { [roomId]: gone, ...rest } = this.value.rooms
    if (gone) this.update({ rooms: rest })
  }

  /**
   * 방이 하나이던 때의 쓰던 글과 읽은 곳을 리리아의 방으로 옮긴다. 알린 적이 없으면 지난 말은 모두 읽은 것으로 본다.
   * 첫 실행 전에는 옮길 것이 없고 첫 인사가 새 말이 된다.
   */
  private moveSingleRoom(now: () => Date): void {
    const { rooms, draft, notifiedAt, onboarded } = this.value
    if (rooms[PRIMARY_ROOM] || Object.keys(rooms).length || !(onboarded || draft || notifiedAt)) return
    this.update({ draft: '', notifiedAt: '', rooms: {
      [PRIMARY_ROOM]: room.parse({ draft, notifiedAt, readAt: notifiedAt || now().toISOString() }) } })
  }
}

function read(path: string): AppSettings {
  if (!existsSync(path)) return schema.parse({})
  try {
    return schema.parse(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    copyFileSync(path, `${path}.broken`)
    return schema.parse({})
  }
}
