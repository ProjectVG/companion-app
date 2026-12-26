/** 채팅으로 보낸 사진: 크기, 저장, IPC 계약, 대화 줄, 방 목록(images.md 8절). */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EventHub, type RoomSink } from '../../src/main/hub/events'
import { ImageLibrary } from '../../src/main/images/library'
import { requests } from '../../src/main/ipc/contract'
import { mergeEvents, toMessages } from '../../src/renderer/app/chat/timeline'
import type { EngineEvent } from '../../src/shared/engine-types'
import { CHANNEL } from '../../src/shared/ipc'
import { PHOTO_MAX_BYTES, photoSize } from '../../src/shared/photo'
import { blankRoom, type Room } from '../../src/shared/rooms'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const at = '2026-12-20T12:00:00Z'
const sent = (seq: number, text: string, ...ids: string[]): EngineEvent =>
  ({ seq, type: 'input.accepted', at, text, message_id: `${seq}`, channel: 'messenger', images: ids.map((id) => ({ id })) })

describe('사진 크기', () => {
  it('긴 변만 1024로 줄이고 작은 사진은 키우지 않는다', () => {
    expect(photoSize(4032, 3024)).toEqual({ width: 1024, height: 768 })
    expect(photoSize(600, 3000)).toEqual({ width: 205, height: 1024 })
    expect(photoSize(300, 200)).toEqual({ width: 300, height: 200 })
    expect(photoSize(5000, 1)).toEqual({ width: 1024, height: 1 })
  })
})

describe('사진 파일', () => {
  let home = ''
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('그 캐릭터의 images/chat에만 두고, 지운 친구와 이상한 id에는 쓰지 않는다', () => {
    home = mkdtempSync(join(tmpdir(), 'photos-'))
    mkdirSync(join(home, 'liria'))
    const library = new ImageLibrary(() => home)
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00])
    expect(library.saveChatPhoto('liria', A, bytes)).toBe(true)
    expect(readdirSync(join(home, 'liria', 'images', 'chat'))).toEqual([`${A}.jpg`])
    expect(library.chatPhoto('liria', A)).toEqual(bytes)
    expect(library.chatPhoto('other', A)).toBeNull()
    expect(library.saveChatPhoto('gone', A, bytes)).toBe(false)
    expect(existsSync(join(home, 'gone'))).toBe(false)
    for (const bad of ['../face', 'face', `${A}/..`, '']) {
      expect(library.saveChatPhoto('liria', bad, bytes)).toBe(false)
      expect(library.chatPhoto('liria', bad)).toBeNull()
    }
  })
})

describe('보내기 계약', () => {
  const { args } = requests[CHANNEL.convSend]
  const base = { roomId: 'c:liria', messageId: '00000000-0000-4000-8000-000000000000' }
  const photo = (id: string, size = 10) => ({ id, bytes: new Uint8Array(size) })

  it('글 없이 사진만 보낼 수 있다', () => {
    expect(args.safeParse({ ...base, text: '', photos: [photo(A)] }).success).toBe(true)
    expect(args.safeParse({ ...base, text: '봐', photos: [photo(A), photo(B)] }).success).toBe(true)
  })

  it('다섯 장, 같은 id, 큰 파일, 통화·오버레이의 사진은 거절한다', () => {
    const five = ['1', '2', '3', '4', '5'].map((digit) => photo(digit.repeat(32)))
    for (const photos of [five, [], [photo(A), photo(A)], [photo(A, PHOTO_MAX_BYTES + 1)], [photo('../x')]]) {
      expect(args.safeParse({ ...base, text: '', photos }).success).toBe(false)
    }
    for (const channel of ['call', 'overlay']) {
      expect(args.safeParse({ ...base, text: '봐', channel, photos: [photo(A)] }).success).toBe(false)
    }
  })
})

describe('대화 줄의 사진', () => {
  it('사진 말풍선이 글 위에 오고, 사진만 보냈으면 글 말풍선이 없다', () => {
    const lines = toMessages([sent(1, '이거 봐', A, B), sent(2, '', A)])
    expect(lines.map((line) => [line.seq, line.text, line.images?.length ?? 0])).toEqual([[1, '', 2], [1, '이거 봐', 0], [2, '', 1]])
  })

  it('설명이 오면 붙고, 지우면 사진과 설명이 함께 없어진다', () => {
    const described: EngineEvent = { seq: 2, type: 'image.described', at, target_seq: 1,
      images: [{ id: A, description: '빨간 네모' }] }
    const events = mergeEvents([sent(1, '', A)], [described])
    expect(toMessages(events)[0]!.images).toEqual([{ id: A, description: '빨간 네모' }])
    const erased = mergeEvents(events, [{ seq: 3, type: 'history.redacted', at, target_seq: 1 }])
    expect(toMessages(erased).some((line) => line.images)).toBe(false)
  })
})

describe('방 목록의 마지막 말', () => {
  it('사진만 보낸 말은 "사진"이다', () => {
    let last: Room['last'] = null
    const conversation = blankRoom('liria').conversation
    const sink: RoomSink = {
      name: () => '리리아', conversation: () => conversation, setConversation: () => {}, setPresence: () => {},
      setLast: (value) => { last = value }, setSendFailed: () => {}, memoryReady: () => {}, readAt: () => '', read: () => {},
    }
    const hub = new EventHub('liria', sink, { events: () => {}, delta: () => {} })
    hub['accept']([sent(1, '', A)])
    expect(last).toEqual({ at, text: '사진' })
  })
})
