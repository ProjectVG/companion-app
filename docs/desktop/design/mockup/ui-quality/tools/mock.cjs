// 화면에 상태만 넣는 가짜 다리. 엔진도 모델도 없다. 대화는 모두 지어낸 예시다.
const s = JSON.parse(decodeURIComponent((process.argv.find((a) => a.startsWith('--scn=')) || '--scn=%7B%7D').slice(6)))
const now = Date.now(), min = 60000, H = 60 * min
const iso = (ago) => new Date(now - ago).toISOString()
const ok = (data) => Promise.resolve({ ok: true, data })
const fail = (userMessage) => Promise.resolve({ ok: false, error: { code: 'internal', retryable: true, userMessage } })
const lines = { intro: '{name:은/는} 이세계 저택에서 온 메이드예요.', call_answer: '네, 주인님.', call_answer_asleep: '으응…', call_hold: '잠시만요!', call_hold_done: '다녀왔습니다.', call_incoming: '주인님, 저예요.', call_nudge: '듣고 계세요?', call_closing: '슬슬 주무실까요?', call_bye: '안녕히 주무세요.', suggestions: ['오늘 하루 어땠어?', '차 한 잔 추천해 줘', '지금 뭐 하고 있어?'] }
const presence = (label, awake = true) => ({ activity: 'work', label, place: 'home', outfit: null, busy: 0, awake, props: [], pose: null, mood: {}, weather: { sky: 'snow', temp_c: -2 } })
const room = (cid, name, intro, label, last, more = {}) => ({ id: 'c:' + cid, characterId: cid, name, intro, ok: true, lines, last,
  conversation: { lastSeq: 50, connected: true, typing: false, unread: 0, sessionEpoch: 'e1', ...(more.conv || {}) }, presence: presence(label), pinned: false, muted: false, sendFailed: false, ...more, conv: undefined })
const rooms = {}
const add = (r) => { rooms[r.id] = r }
if (s.rooms !== 0) {
  add(room('liria', '리리아', '이세계 저택의 메이드. 차분하고 다정하게 곁을 지켜요.', '서고 정리 중', { at: iso(3 * min), text: '그럼 따뜻한 캐모마일로 준비해 둘게요.' }, { pinned: true }))
  add(room('jiwoo', '지우', '장난기 많은 동갑 친구. 별일 없어도 말 걸어요.', '과제하는 중', { at: iso(2 * H), text: '아 근데 너 어제 그거 봤어? 마지막에 반전 진짜 미쳤던데 나 소리 지름' }, { conv: { unread: 2 } }))
}
if (s.many) {
  add(room('ex-a', '예시 친구 하나', '긴 이름과 긴 소개가 들어가는 경우를 보는 예시예요. 두 줄을 넘기면 어떻게 되는지 봅니다.', '산책하는 중', { at: iso(26 * H), text: '사진은 나중에 보여 줄게' }, { muted: true }))
  add(room('ex-b', '도윤', '예시 친구', '자는 중', { at: iso(50 * H), text: '오늘 밤에 비 온대, 우산 챙겨' }, { sendFailed: true }))
  add(room('ex-c', '하린', '예시 친구', '책 읽는 중', { at: iso(24 * 9 * H), text: '주말 잘 보내' }, { conv: { unread: 128, typing: true } }))
}
if (s.broken) { rooms['c:jiwoo'].ok = false; rooms['c:jiwoo'].presence = null; rooms['c:jiwoo'].conversation.connected = false }
if (s.oneOnly) delete rooms['c:jiwoo']
if (s.offline) for (const r of Object.values(rooms)) { r.conversation.connected = false }
if (s.typing) rooms['c:liria'].conversation.typing = true
if (s.asleep) rooms['c:liria'].presence.awake = false
const feats = { feed: false, visit: false, together: false, video: false }
const state = {
  features: feats,
  app: { appName: 'MIYOU', characterName: '리리아', lines, onboarded: !s.onboarding, hasKey: !s.nokey, model: 'gpt-6.2-sol', notificationPreview: false, doNotDisturb: false, theme: s.theme || 'system', version: '0.3.0', openChat: 0, openRoom: '', feedNotification: false, voiceEnabled: !s.novoice, voicePython: s.novoice ? '' : 'C:\\Users\\example\\miniconda3\\envs\\voice\\python.exe', voiceExtraPath: '', voiceModelDir: s.novoice ? '' : 'D:\\models\\qwen3-tts-1.7b-customvoice', voiceSpeaker: s.novoice ? '' : 'Sohee', sttEngine: s.stt || 'openai', sttModelDir: '', sttComputeType: 'int8_float16', ...(s.app || {}) },
  models: s.models || { phase: 'ready' }, engine: s.engine || { phase: 'ready', memoryReady: true },
  rooms, activeRoom: s.rooms === 0 ? '' : (s.active || 'c:liria'), feed: { unseen: false, unlockSeen: true },
  voice: s.voice || (s.novoice ? { phase: 'off' } : { phase: 'ready', tier: 'full' }),
  overlay: { open: false, suppressed: false, volume: .8, speed: 1, scale: 1, alwaysOnTop: true, outfit: 'auto' },
  pack: s.pack || { status: 'none', dir: '', photos: {}, rev: 1, outfits: [] },
  call: { phase: 'idle', roomId: '', sessionId: 'x', video: false, direction: 'out', startedAt: iso(0), blocked: s.novoice ? 'voice_off' : '', prefs: { micId: '', headphones: false, talkMode: 'open', subtitles: true, ringSound: true }, ...(s.call || {}) },
}
if (s.call) { state.call.startedAt = iso(s.call.ago || 0); state.call.prefs = { micId: '', headphones: false, talkMode: 'open', subtitles: true, ringSound: true, ...(s.call.prefs || {}) } }
let seq = 0
const ev = []
const you = (ago, text) => { const id = 'm' + (++seq); ev.push({ seq, type: 'input.accepted', at: iso(ago), text, message_id: id, channel: 'messenger' }); return id }
const me = (ago, texts, to) => ev.push({ seq: ++seq, type: 'reply.completed', at: iso(ago), text: texts.join('\n'), reply_to: to ? [to] : [], messages: texts.map((text, index) => ({ message_id: 'r' + seq, index, text })), channel: 'messenger' })
function talk(id) {
  if (s.empty) return []
  if (ev.length) return ev
  if (id === 'c:jiwoo') {
    const a = you(3 * H, '야 과제 다 했어?'); me(3 * H - min, ['묻지 마ㅋㅋㅋㅋ', '이제 제목 씀'], a)
    me(2 * H, ['아 근데 너 어제 그거 봤어? 마지막에 반전 진짜 미쳤던데 나 소리 지름', '빨리 봐 스포하기 전에'])
    return ev
  }
  let a = you(27 * H, '오늘 좀 늦게 들어왔어'); me(27 * H - min, ['다녀오셨어요, 주인님.', '많이 늦으셨네요. 저녁은 드셨어요?'], a)
  a = you(27 * H - 3 * min, '회사에서 대충 먹었어'); me(27 * H - 4 * min, ['대충은 안 되는데요. 내일은 제대로 드시기로 약속해요.'], a)
  ev.push({ seq: ++seq, type: 'call.started', at: iso(26 * H), session_id: 'k1' }); ev.push({ seq: ++seq, type: 'call.ended', at: iso(26 * H - 754000), session_id: 'k1', duration_s: 754 })
  ev.push({ seq: ++seq, type: 'call.missed', at: iso(5 * H), session_id: 'k2' })
  a = you(30 * min, s.long ? '이번 주 계획을 정리해 봤는데, 월요일은 발표 자료 마무리하고 화요일은 병원 예약이 있어. 수요일부터 금요일까지는 새 프로젝트 준비 때문에 야근할 것 같고, 주말에는 부모님 댁에 다녀올까 해. 근데 이렇게 쓰고 보니 쉬는 날이 하나도 없네.' : '눈 온다. 창밖 봐 봐')
  me(29 * min, s.long ? ['월요일 발표, 화요일 병원, 수요일부터는 야근까지… 정말 쉴 틈이 없는 한 주네요. 병원 예약은 몇 시인가요? 그 시간만큼은 다른 일정이 들어오지 않게 꼭 지켜 드리고 싶어요.\n\n주말에 부모님 댁에 가시는 것도 좋지만, 토요일 오전 하나만이라도 아무것도 안 하는 시간으로 비워 두시면 어떨까요?', 'https://example.com/아주-긴-주소가-줄을-넘기면-어떻게-되는지-보는-예시입니다/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] : ['정말요? 서고 창문에도 하얗게 쌓이고 있어요.', '이런 날은 따뜻한 차가 제일이죠. 뭘로 드릴까요?'], a)
  a = you(4 * min, '잠 잘 오는 걸로'); me(3 * min, ['그럼 따뜻한 캐모마일로 준비해 둘게요.'], a)
  if (s.failed) { a = you(1 * min, '내일 몇 시에 깨워 줄래?'); ev.push({ seq: ++seq, type: 'turn.failed', at: iso(0), turn_id: 't', attempt: 1, retryable: true, code: s.failed }) }
  if (s.running) { a = you(10000, '내일 몇 시에 깨워 줄래?'); ev.push({ seq: ++seq, type: 'turn.started', at: iso(5000), turn_id: 't', attempt: 1 }) }
  return ev
}
const mem = (id, text, kind, seqs = [3], extra = {}) => ({ id, text, kind, status: 'active', source_seqs: seqs, evidence: 'user_said', ...extra })
const memories = s.nomem ? [] : [mem('1', '눈 오는 날을 좋아한다', 'preference'), mem('2', '늦게 퇴근하는 날이 많고 저녁을 대충 먹을 때가 있다', 'fact', [1, 3]), mem('3', '화요일에 병원 예약이 있다', 'fact', [9]), mem('4', '커피보다 차를 더 자주 마신다. 특히 잠들기 전에는 카페인이 없는 것을 찾는다.', 'preference', [9, 12]), mem('5', '고수는 못 먹는다', 'preference', [], { evidence: 'user_edit' }), mem('6', '내일 저녁은 제대로 챙겨 먹기로 약속했다', 'promise'), mem('7', '밤 12시가 넘으면 자라고 말해 달라고 했다', 'instruction'), mem('8', '눈 오는 밤에 함께 캐모마일 이야기를 했다', 'episode'), mem('9', '서고의 낡은 책을 다시 묶었다', 'event', [4], { evidence: 'char_self' }), mem('10', '예전에 다니던 헬스장', 'fact', [2], { status: 'archived' })]
const settings = { proactive: { enabled: true, max_per_day: 3, quiet_start: '23:00', quiet_end: '08:00' }, usage: { daily_call_limit: 500 }, world: { reply_pace: 'fast' }, calls: { enabled: true, from: '19:00', to: '23:00', video: false }, character: { name: '리리아', former: [] } }
const never = new Promise(() => {})
const calls = s.nocalls ? [] : [[2 * H, 'jiwoo', 'missed', 'in', 0], [5 * H, 'liria', 'ended', 'out', 754], [26 * H, 'liria', 'ended', 'in', 188], [27 * H, 'jiwoo', 'declined', 'in', 0], [75 * H, 'liria', 'ended', 'out', 43]].map(([ago, c, status, direction, duration_s], i) => ({ roomId: 'c:' + c, session_id: 's' + i, at: iso(ago), status, video: false, direction, duration_s, first_seq: 1 }))
const patchers = []; let evListener = []
const off = () => {}
window.endCall = () => patchers.forEach((l) => l({ rev: 2, ops: [{ path: '/call', value: { ...state.call, phase: 'idle', roomId: '' } }] }))
window.companion = {
  state: { snapshot: () => s.loading ? never : ok({ rev: 1, state }), onPatch: (l) => { patchers.push(l); return off } },
  conv: { page: (id) => ok({ events: talk(id), has_more: false }), draft: (id, t) => ok(t ?? ''), seen: () => ok(null), send: () => s.sendFail ? fail('x') : ok({ message_id: 'x', status: 'accepted' }), retry: () => ok(null), search: (id, q) => ok(q.includes('없') ? [] : [{ seq: 12, at: iso(3 * min), snippet: '그럼 따뜻한 캐모마일로 준비해 둘게요.', channel: 'messenger' }, { seq: 1, at: iso(27 * H), snippet: '오늘 좀 늦게 들어왔어', channel: 'messenger' }]), remove: () => ok(null), onEvents: (l) => { evListener.push(l); return off }, onDelta: () => off },
  rooms: { request: (r) => r.op === 'remove' && s.removeError ? fail('파일을 쓰는 중이라 지우지 못했어요. 잠시 뒤 다시 해 주세요.') : r.op === 'templates' ? ok([{ id: 'liria', name: '리리아', intro: '이세계 저택의 메이드', added: !!rooms['c:liria'] }, { id: 'jiwoo', name: '지우', intro: '장난기 많은 동갑 친구. 별일 없어도 말 걸어요.', added: !!rooms['c:jiwoo'] }]) : r.op === 'me' ? ok({ name: s.me ?? '' }) : r.op === 'counts' ? ok({ messages: 128, memories: 34 }) : ok(null) },
  models: { restartEngine: () => ok(null), prepare: () => ok(null), cancel: () => ok(null) },
  study: { request: (r) => s.studyError && r.op === 'memory.list' ? fail('기억을 읽지 못했어요.') : r.op === 'memory.list' ? (s.memLoading ? never : ok(memories)) : r.op === 'engine.settings' || r.op === 'engine.update' ? ok(settings) : r.op === 'history.days' ? ok(s.nomem ? [] : [0, 1, 2, 5, 9].map((d, i) => ({ date: new Date(now - d * 24 * H).toLocaleDateString('sv-SE'), messages: [14, 52, 8, 31, 4][i], calls: 0, visits: 0 }))) : r.op === 'memory.deletePreview' ? ok({ memory_id: '2', source_seqs: [1, 3], derived_reply_seqs: [2, 4], sibling_memory_ids: ['3'] }) : r.op === 'model.check' ? ok('ok') : ok(null) },
  visit: { request: () => ok({ scenes: [] }) }, feed: { request: () => fail('') }, overlay: { toggle: () => ok(null), config: () => ok({}) },
  voice: { say: () => ok(null), stop: () => ok(null), onChunk: () => off, onEnd: () => off },
  call: { dial: () => s.dialFail ? Promise.resolve({ ok: false, error: { code: 'internal', detail: s.dialFail, userMessage: '' } }) : ok(null), answer: () => ok(null), hangup: () => ok(null), listen: () => ok([]), interrupt: () => ok(null), prefs: () => ok(null), config: () => ok({ modelUrl: null, avatarMap: null }), list: () => s.callsError ? fail('기록을 읽지 못했어요.') : ok(s.callsPartial ? { calls: calls.filter((c) => c.roomId === 'c:liria'), unread: ['c:jiwoo'] } : { calls, unread: [] }) },
}
