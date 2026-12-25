import { writeFileSync } from 'node:fs'
const nav = (t) => ['click', `.rail .nav[title^="${t}"]`], P = (l) => ['click', `[data-friend="c:${l}"]`]
const full = `(()=>{const e=document.querySelector('.study,.detail>.scroll');return Math.ceil(e.scrollHeight+e.getBoundingClientRect().top)})()`
const B = [
 ['01-settings-general', { do: [nav('설정')], full }], ['02-settings-voice', { do: [nav('설정'), ['click', 'text=목소리·팩']], full }],
 ['03-settings-info', { do: [nav('설정'), ['click', 'text=정보']] }],
 ['04-chats', {}], ['05-friends', { do: [nav('친구')] }], ['06-profile', { do: [nav('친구'), P('liria')], full }],
 ['07-drawer', { do: [nav('친구'), P('liria'), ['click', 'text=기억 서랍']] }], ['08-history', { do: [nav('친구'), P('liria'), ['click', 'text=날짜별 기록']] }],
 ['09-calls', { do: [nav('통화')] }],
 ['10-call', { page: 'call', size: [480, 688], state: { call: { phase: 'active', roomId: 'c:liria', ago: 194000, direction: 'in' } } }],
 ['11-ringing', { page: 'ringing', size: [340, 150], state: { call: { phase: 'ringing', roomId: 'c:liria', direction: 'in' } } }],
]
const one = [
 ['20-onb-welcome', { state: { onboarding: 1 } }], ['21-onb-key', { state: { onboarding: 1, nokey: 1 }, do: [['click', 'text=시작하기']] }],
 ['22-onb-model', { state: { onboarding: 1, models: { phase: 'preparing', stage: 'download', done: 2.1e9, total: 4.9e9 } }, do: [['click', 'text=시작하기'], ['click', 'text=다음']] }],
 ['23-onb-contact', { state: { onboarding: 1 }, do: [['click', 'text=시작하기'], ['click', 'text=다음'], ['click', 'text=다음']] }],
 ['30-loading', { state: { loading: 1 } }], ['31-chats-none', { state: { rooms: 0 } }], ['32-friends-none', { state: { rooms: 0 }, do: [nav('친구')] }],
 ['33-room-first', { state: { empty: 1, oneOnly: 1 } }], ['34-friends-add', { state: { oneOnly: 1 }, do: [nav('친구')] }],
 ['35-calls-none', { state: { nocalls: 1 }, do: [nav('통화')] }], ['36-drawer-none', { state: { nomem: 1 }, do: [nav('친구'), P('liria'), ['click', 'text=기억 서랍']] }],
 ['37-history-none', { state: { nomem: 1 }, do: [nav('친구'), P('liria'), ['click', 'text=날짜별 기록']] }],
 ['40-room-failed', { state: { failed: 'auth_failed' } }], ['41-engine-failed', { state: { engine: { phase: 'failed' }, offline: 1 } }],
 ['42-room-broken', { state: { broken: 1, active: 'c:jiwoo' } }], ['43-profile-broken', { state: { broken: 1 }, do: [nav('친구'), P('jiwoo')] }],
 ['44-send-failed', { state: { sendFail: 1 }, do: [['click', '.composer textarea'], ['type', '이 말은 보내지지 않아요'], ['key', 'Enter']] }],
 ['45-dial-problem', { state: { novoice: 1, dialFail: 'voice_off' }, do: [['click', 'text=음성 통화']] }], ['46-vram', { state: { call: { blocked: 'vram' } } }],
 ['47-drawer-error', { state: { studyError: 1 }, do: [nav('친구'), P('liria'), ['click', 'text=기억 서랍']] }],
 ['48-settings-models', { state: { models: { phase: 'failed', code: 'network' }, nokey: 1 }, do: [nav('설정')], full }],
 ['49-voice-failed', { state: { voice: { phase: 'failed', detail: 'vram_low' }, stt: 'local', pack: { status: 'invalid', detail: 'missing_pack_json', dir: 'D:\\packs\\example', photos: {}, rev: 1 } }, do: [nav('설정'), ['click', 'text=목소리·팩']], full }],
 ['50-room-long', { state: { long: 1 } }], ['51-room-typing', { state: { running: 1, typing: 1 } }], ['52-many', { state: { many: 1 } }], ['53-friends-many', { state: { many: 1 }, do: [nav('친구')] }],
 ['60-menu-room', { do: [['click', 'text=방 메뉴']] }], ['61-menu-list', { do: [['menu', '.roomrow']] }], ['62-menu-message', { do: [['menu', '.seoha .bubble']] }],
 ['63-search', { do: [['click', 'text=방 메뉴'], ['click', 'text=찾기'], ['type', '차'], ['key', 'Enter']] }],
 ['64-dialog-remove', { do: [nav('친구'), P('jiwoo'), ['click', 'text=친구 삭제']] }], ['65-dialog-wipe', { do: [nav('설정'), ['click', 'text=모두 지우기']] }],
 ['66-dialog-memory', { do: [nav('친구'), P('liria'), ['click', 'text=기억 서랍'], ['click', 'text=지우기']] }], ['67-dialog-sleep', { state: { asleep: 1 }, do: [['click', 'text=음성 통화']] }],
 ['68-memory-edit', { do: [nav('친구'), P('liria'), ['click', 'text=기억 서랍'], ['click', 'text=고치기']] }],
 ['70-hover-list', { do: [['hover', '.roomrow[data-room="c:jiwoo"]']] }], ['71-hover-button', { do: [nav('친구'), P('liria'), ['hover', 'text=음성 통화']] }],
 ['72-focus-rail', { do: [['js', 'document.activeElement.blur()'], ['key', 'Tab'], ['key', 'Tab']] }], ['73-focus-list', { do: [['js', "document.querySelector('.roomrow').focus({focusVisible:true})"]] }],
 ['74-focus-check', { do: [nav('설정'), ['js', "document.querySelector('.check input').focus({focusVisible:true})"]] }], ['75-disabled', { state: { offline: 1 }, do: [nav('친구'), P('liria')] }],
 ['76-settings-saved', { do: [nav('설정'), ['click', 'input[type=number]'], ['js', 'document.activeElement.blur()']] }],
 ['80-call-dialing', { page: 'call', size: [480, 688], state: { call: { phase: 'active', roomId: 'c:jiwoo', direction: 'out' } } }],
 ['81-call-settings', { page: 'call', size: [480, 688], state: { call: { phase: 'active', roomId: 'c:liria', ago: 194000, direction: 'in', prefs: { talkMode: 'ptt' } } }, do: [['click', 'summary']] }],
 ['82-call-ended', { page: 'call', size: [480, 688] }], ['83-call-muted', { page: 'call', size: [480, 688], state: { call: { phase: 'active', roomId: 'c:liria', ago: 194000, direction: 'in' } }, do: [['click', 'text=음소거']] }],
]
const L = []
for (const [n, x] of B) { L.push({ name: `light/${n}`, ...x }, { name: `dark/${n}`, dark: true, ...x })
  if (!x.page) L.push({ name: `narrow/${n}`, dark: true, ...x, size: [420, 760] }, { name: `zoom200/${n}`, ...x, size: [1100, 728], zoom: 2 }) }
for (const [n, x] of one) L.push({ name: `state/${n}`, dark: true, ...x })
writeFileSync('before.json', JSON.stringify(L)); console.log(L.length)
