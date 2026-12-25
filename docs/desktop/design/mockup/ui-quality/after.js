// 다듬은 화면 시안. 대화와 기억은 모두 지어낸 예시다. 실제 앱이 아니며 저장하지 않는다.
// after.html?theme=dark&surface=b#settings-notify
const P = {
  users: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M16 3.1a4 4 0 0 1 0 7.8M22 21v-2a4 4 0 0 0-3-3.9"/>',
  chat: '<path d="M3 16.3a2 2 0 0 1 .1 1.2l-1.1 3.3a1 1 0 0 0 1.2 1.2l3.5-1a2 2 0 0 1 1 .1 10 10 0 1 0-4.7-4.8"/>',
  phone: '<path d="M13.8 16.6a1 1 0 0 0 1.2-.3l.4-.5A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.5.4a1 1 0 0 0-.3 1.2 14 14 0 0 0 6.4 6.4"/>',
  settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" /> <circle cx="12" cy="12" r="3" />',
  day: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/>',
  gear: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8M10 21h4"/>', belloff: '<path d="M8.5 4.2A6 6 0 0 1 18 9c0 2.500.5 4 1 5M6.200 8 6 9c0 5-2 6-2 8h13M10 21h4M3 3l18 18"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/>', micoff: '<path d="M9 9v2a3 3 0 0 0 5 2.200M15 10V5a3 3 0 0 0-5.700-1.300M5 11a7 7 0 0 0 11.500 5.400M19 11a7 7 0 0 1-.6 2.900M12 18v4M3 3l18 18"/>',
  plug: '<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>', data: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.700 3.600 3 8 3s8-1.300 8-3V5M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 11v5M12 8h.01"/>', window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', right: '<path d="m9 18 6-6-6-6"/>', left: '<path d="m15 18-6-6 6-6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.300-4.300"/>', up: '<path d="m5 12 7-7 7 7M12 19V5"/>', check: '<path d="m5 12 5 5L20 7"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M12 17v5M9 3h6l-1 7 4 4v3H6v-3l4-4z"/>', book: '<path d="M12 6v15M12 6a5 5 0 0 0-4-2H3v14h5a5 5 0 0 1 4 3 5 5 0 0 1 4-3h5V4h-5a5 5 0 0 0-4 2"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  cc: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 14h5M14 14h4M6 10h3M12 10h6"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>', warn: '<path d="M12 3 2 20h20zM12 10v4M12 17h.01"/>', out: '<path d="m15 9 6-6M21 8V3h-5"/>',
}
const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`
const hangup = `<svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(135deg)">${P.phone}</svg>`
const q = new URLSearchParams(location.search), el = document.documentElement
if (q.get('theme')) el.dataset.theme = q.get('theme')
el.dataset.surface = q.get('surface') || 'b'

const av = (ch, tone, d = 44) => `<span class="av" data-tone="${tone}" style="--d:${d}px" aria-hidden="true">${ch}</span>`
const sw = (on, name) => `<button class="sw" role="switch" aria-checked="${on}" aria-label="${name}"></button>`
const btn = (t, k = '', i = '') => `<button class="btn ${k}">${i && ic(i)}${t}</button>`
const sel = (v, name) => `<button class="sel" aria-label="${name}: ${v}">${v}${ic('down')}</button>`
const seg = (list, on, name) => `<span class="seg" role="radiogroup" aria-label="${name}">${list.map((t, i) => `<button role="radio" aria-checked="${i === on}">${t}</button>`).join('')}</span>`
const row = (n, d, c, k = '') => `<div class="row ${k}"><div class="n">${n}${d ? `<small>${d}</small>` : ''}</div><div class="c">${c}</div></div>`
const go = (n, v = '', d = '') => `<button class="row go"><span class="n">${n}${d ? `<small>${d}</small>` : ''}</span><span class="v">${v}</span>${ic('right')}</button>`
const group = (h, rows, foot = '') => `<section class="group">${h ? `<h3>${h}</h3>` : ''}<div class="rows">${rows.join('')}</div>${foot ? `<p class="foot">${foot}</p>` : ''}</section>`
const time = (a, b, n) => `<input class="in time" value="${a}" aria-label="${n} 시작"><span class="unit">부터</span><input class="in time" value="${b}" aria-label="${n} 끝"><span class="unit">까지</span>`

const CATS = [['general', 'window', '일반', '이름, 테마, 캐릭터 팩'], ['notify', 'bell', '알림', '23:00부터 08:00까지 조용히'], ['voice', 'mic', '목소리와 통화', '목소리 준비됨'], ['ai', 'plug', 'AI 연결', 'API 키 저장됨'], ['data', 'data', '데이터', '내보내기, 지우기'], ['info', 'info', '정보', '버전 0.3.0']]
const SETTINGS = {
  general: () => group('앱', [row('앱 이름', 'Windows 앱 목록에는 MIYOU로 보여요.', `${btn('기본값으로', 'quiet')}<input class="in name" value="MIYOU" aria-label="앱 이름">`, 'stack'), row('테마', '', seg(['시스템', '밝게', '어둡게'], 0, '테마'))])
    + group('캐릭터 팩', [row('팩 폴더', '팩이 없으면 그림 없이 메시지만 써요.', btn('폴더 고르기'))]),
  notify: () => group('알림 받기', [row('방해 금지', '켜 두면 알림도 전화벨도 울리지 않아요.', sw(false, '방해 금지')), row('메시지 내용 보이기', '끄면 알림에 이름만 나와요.', `<span class="saved" role="status">${ic('check')}저장됨</span>${sw(true, '메시지 내용 보이기')}`), row('전화 벨소리', '', sw(true, '전화 벨소리'))])
    + group('조용한 시간', [row('먼저 메시지 보내지 않기', '전화 시간은 친구마다 프로필에서 정해요.', time('23:00', '08:00', '조용한 시간'), 'stack')], '한 친구의 알림만 끄려면 그 친구의 프로필에서 바꿔요.'),
  voice: () => group('목소리', [row('목소리 켜기', 'NVIDIA 그래픽 카드가 필요해요.', `<span class="state">준비됨</span>${sw(true, '목소리 켜기')}`), row('음량', '', '<input type="range" value="80" style="--p:80%" aria-label="음량"><span class="val">80%</span>'), row('말 속도', '', '<input type="range" value="50" aria-label="말 속도"><span class="val">1.00배</span>')])
    + group('통화', [row('듣기 방식', '통화 중 말한 녹음이 OpenAI로 전송되고 요금이 나가요.', sel('OpenAI', '듣기 방식'))])
    + `<section class="group"><h3>고급</h3><div class="rows"><button class="row go" data-fold aria-expanded="${q.has('adv')}"><span class="n">목소리 실행 환경<small>직접 설치한 파이썬과 모델을 쓸 때만 바꿔요.</small></span>${ic('right')}</button><div class="fold" ${q.has('adv') ? '' : 'hidden'}>`
    + [row('파이썬', '', `<span class="path">…\\envs\\voice\\python.exe</span>${btn('바꾸기')}`), row('추가 코드 폴더', '', `<span class="unit">없음</span>${btn('고르기')}`), row('모델 폴더', '팩에 목소리가 없을 때 써요.', `<span class="path">…\\qwen3-tts-1.7b</span>${btn('바꾸기')}`), row('화자 이름', '팩에 목소리가 없을 때 써요.', '<input class="in name" value="Sohee" aria-label="화자 이름">')].join('') + '</div></div></section>',
  ai: () => group('모델 연결', [row('API 키', '저장돼 있어요. 바꿀 때만 새로 입력하세요.', '<input class="in wide" type="password" placeholder="새 키" aria-label="API 키">', 'stack'), row('모델 ID', '', '<input class="in wide" value="gpt-6.2-sol" aria-label="모델 ID">', 'stack'), `<div class="row"><div class="n"><span class="state">연결 확인됨</span></div><div class="c">${btn('키 지우기', 'quiet')}${btn('연결 확인')}<button class="btn primary" disabled>저장</button></div></div>`])
    + group('사용량', [row('하루 모델 호출 상한', '넘으면 다음 날까지 답하지 않아요.', '<input class="in num" value="500" aria-label="하루 모델 호출 상한"><span class="unit">번</span>')])
    + group('기억', [row('기억 검색 모델', '예전 이야기를 찾는 데 써요. 이 PC에서만 돌아가요.', '<span class="state">준비됨</span>')]),
  data: () => group('내 데이터', [row('데이터 내보내기', '모든 친구의 대화와 기억을 파일로 저장해요.', btn('내보내기')), row('데이터 폴더', '', btn('폴더 열기')), row('진단 내보내기', '문제를 알릴 때 써요. 대화와 API 키는 넣지 않아요.', btn('내보내기'))])
    + group('되돌릴 수 없는 동작', [row('모두 지우기', '모든 친구의 대화와 기억이 사라져요.', btn('모두 지우기…', 'danger'))]),
  info: () => group('앱', [row('MIYOU', '버전 0.3.0', btn('새 버전 확인'))]) + group('AI 안내', [`<div class="row"><p class="n" style="line-height:22px">친구들의 말은 AI 모델이 만들어요. 친구들의 사진은 이 앱 안에서만 보여요.</p></div>`]) + group('라이선스', [go('사용한 오픈소스와 글꼴')]),
}
const rail = (on) => `<nav class="rail" aria-label="화면">${[['friends', 'users', '친구'], ['chats', 'chat', '채팅', 2], ['calls', 'phone', '통화', 1], ['settings', 'settings', '설정']].map(([id, i, t, n]) => `<button class="${id === 'settings' ? 'end' : ''}" data-go="${id === 'settings' ? 'settings-general' : id === 'friends' ? 'profile' : id}" title="${t}" ${on === id ? 'aria-current="page"' : ''}>${ic(i)}<span class="lb">${t}</span>${n ? `<span class="badge" aria-label="${n}개">${n}</span>` : ''}</button>`).join('')}</nav>`
const app = (on, list, pane, side = 'detail') => `<div class="app" data-side="${side}">${rail(on)}<aside class="list">${list}</aside><main class="pane">${pane}</main></div>`
const back = (k = 'back-narrow') => `<button class="icon-btn ${k}" aria-label="뒤로" style="margin-left:-8px">${ic('left')}</button>`
const friends = `<div class="head"><h1>친구</h1><span class="sp"></span></div><div class="items" style="padding-bottom:0"><button class="item">${av('나', 0)}<span class="t"><b>내 이름 정하기</b><span class="l2"><span>이 앱의 화면에만 보여요</span></span></span></button></div><p class="list-title">친구 2</p><div class="items" style="padding-top:0"><button class="item" aria-current="true">${av('리', 0)}<span class="t"><b>리리아</b><span class="l2"><span>서고 정리 중</span></span></span></button><button class="item">${av('지', 3)}<span class="t"><b>지우</b><span class="l2"><span>과제하는 중</span></span></span></button></div>`
const chatlist = `<div class="head"><h1>채팅</h1></div><div class="items"><button class="item" aria-current="true" data-go="chats">${av('리', 0)}<span class="t"><span class="l1"><b>리리아</b>${ic('pin')}<time>20:56</time></span><span class="l2"><span>그럼 따뜻한 캐모마일로 준비해 둘게요.</span></span></span></button><button class="item">${av('지', 3)}<span class="t"><span class="l1"><b>지우</b><time>18:59</time></span><span class="l2"><span>아 근데 너 어제 그거 봤어? 마지막에 반전 진짜 미쳤던데</span><span class="badge" aria-label="안 읽은 메시지 2개">2</span></span></span></button></div>`
const her = (t, at = '', n = false) => `<div class="m ${n ? 'n' : ''}">${n ? '<span class="gap"></span>' : av('리', 0, 32)}<p class="bub">${t}</p>${at && `<time>${at}</time>`}</div>`
const you = (t, at) => `<div class="m y"><p class="bub">${t}</p><time>${at}</time></div>`
const room = (o = {}) => `<div class="head">${back()}${av('리', 0, 36)}<div><h2 style="font:600 15px/20px var(--font-ui)">리리아</h2><p style="font:var(--t-caption);color:var(--ink-soft)">서고 정리 중 · 눈</p></div><span class="sp"></span><button class="icon-btn" aria-label="음성 통화">${ic('phone')}</button><button class="icon-btn" aria-label="더 보기" data-menu aria-expanded="${!!o.menu}">${ic('more')}</button></div>
<div class="menu" role="menu" ${o.menu ? '' : 'hidden'}><button role="menuitem">${ic('search')}찾기</button><button role="menuitem">${ic('day')}날짜별 기록</button><hr><button role="menuitem">${ic('belloff')}알림 끄기</button><button role="menuitem">${ic('pin')}고정 풀기</button><hr><button role="menuitem" data-go="profile">${ic('user')}프로필</button></div>
${o.err ? `<div class="strip" role="alert">${ic('warn')}<p>API 키가 맞지 않아 답을 받지 못했어요.</p>${btn('다시 시도')}${btn('AI 연결 열기', 'primary')}</div>` : ''}
<div class="msgs">${her('다녀오셨어요, 주인님.')}${her('많이 늦으셨네요. 저녁은 드셨어요?', '18:00', true)}${you('회사에서 대충 먹었어', '18:02')}${her('대충은 안 되는데요. 내일은 제대로 드시기로 약속해요.', '18:03')}<p class="log">${ic('phone')}음성 통화 12분 34초 · 18:59</p><p class="day">오늘</p><p class="log miss">${ic('phone')}부재중 전화 · 15:59<button>다시 걸기</button></p>${you('눈 온다. 창밖 봐 봐', '20:29')}${her('정말요? 서고 창문에도 하얗게 쌓이고 있어요.')}${her('이런 날은 따뜻한 차가 제일이죠. 뭘로 드릴까요?', '20:30', true)}${you('잠 잘 오는 걸로', '읽음<br>20:55')}${her('그럼 따뜻한 캐모마일로 준비해 둘게요.', '20:56')}</div>
<div class="compose"><div class="box"><span>메시지 입력</span><button class="send" aria-label="보내기" title="Enter로 보내기, Shift+Enter로 줄 바꾸기">${ic('up')}</button></div></div>`
const profile = () => `<div class="head in-col"><div class="col">${back()}<h2>프로필</h2></div></div><div class="scroll"><div class="col"><div class="who">${av('리', 0, 80)}<div class="d"><h2>리리아</h2><p>이세계 저택의 메이드. 차분하고 다정하게 곁을 지켜요.</p><p class="soft">서고 정리 중 · 눈</p></div></div><div class="acts">${btn('대화', 'primary lg', 'chat')}${btn('음성 통화', 'lg', 'phone')}</div>`
  + group('함께한 기록', [go('기억 서랍', '9개').replace('<button', '<button data-go="drawer"'), go('날짜별 기록')])
  + group('이 친구', [row('이름', '', `${btn('기본값으로', 'quiet')}<input class="in name" value="리리아" aria-label="이름">`, 'stack'), row('알림', '메시지가 오면 알려요.', sw(true, '알림')), row('채팅 목록 위에 고정', '', sw(true, '채팅 목록 위에 고정')), row('답장 속도', '현실적이면 바쁠 때 늦게 읽어요.', seg(['현실적', '빠르게'], 1, '답장 속도'))])
  + group('먼저 연락', [row('먼저 메시지 보내기', '', sw(true, '먼저 메시지 보내기')), row('하루에 최대', '', '<input class="in num" value="3" aria-label="하루 횟수"><span class="unit">번</span>'), row('먼저 전화하기', '', sw(true, '먼저 전화하기')), row('전화 받을 시간', '', time('19:00', '23:00', '전화 받을 시간'), 'stack')])
  + group('대화와 기억', [row('내보내기', '이 친구와의 대화와 기억을 파일로 저장해요.', btn('내보내기')), row('대화 새로 시작', '대화와 기억을 지우고 처음부터 시작해요.', btn('새로 시작…', 'danger')), row('친구 삭제', '대화와 기억까지 모두 사라져요.', btn('삭제…', 'danger'))]) + '</div></div>'
const mem = (t, s, src = '') => `<li class="mem"><div><p>${t}</p><small>${s}${src && ` · <button>${src}</button>`}</small></div><button class="icon-btn" aria-label="${t} 더 보기">${ic('more')}</button></li>`
const drawer = () => `<div class="head in-col"><div class="col">${back('')}<h2>기억 서랍</h2><span class="unit">리리아</span></div></div><div class="scroll"><div class="col"><div class="tabs" role="tablist">${[['나에 대해', 5], ['우리 사이', 2], ['있었던 일', 1], ['리리아의 이야기', 1], ['보관함', 1]].map(([t, n], i) => `<button role="tab" aria-selected="${!i}">${t}<i>${n}</i></button>`).join('')}</div><div class="tools"><span class="in find">${ic('search')}기억 찾기</span>${btn('직접 적기', '', 'plus')}</div><ul style="margin-top:8px">${mem('눈 오는 날을 좋아한다', '취향', '근거 말 1개')}${mem('늦게 퇴근하는 날이 많고 저녁을 대충 먹을 때가 있다', '사실', '근거 말 2개')}${mem('화요일에 병원 예약이 있다', '사실', '근거 말 1개')}${mem('커피보다 차를 더 자주 마신다. 특히 잠들기 전에는 카페인이 없는 것을 찾는다.', '취향', '근거 말 2개')}${mem('고수는 못 먹는다', '취향 · 직접 적음')}</ul></div></div>`
const key = (i, t, k = '', on) => `<button class="key ${k}" ${on === undefined ? '' : `aria-pressed="${on}"`}><span>${i === 'end' ? hangup : ic(i)}</span>${t}</button>`
const call = (o = {}) => `<div class="call"><h1>리리아</h1><p class="sub" role="timer">03:12 · ${o.mute ? '음소거' : '듣는 중'}</p><div class="face ${o.sheet ? 'up' : 'talking'}">${av('리', 0, 208)}</div><p class="cap">${o.sheet ? '' : '창밖에 눈이 꽤 쌓였어요.<br>내일 길 미끄러우니 조심하세요.'}</p>${o.sheet ? `<div class="sheet" role="dialog" aria-label="통화 설정">${row('마이크', '', sel('기본 마이크', '마이크'))}${row('헤드폰 사용', '스피커 소리가 섞이지 않아 말하는 중에도 들려요.', sw(false, '헤드폰 사용'))}${row('누르고 말하기', '스페이스를 누르는 동안만 들어요.', sw(false, '누르고 말하기'))}</div>` : ''}<div class="keys">${key(o.mute ? 'micoff' : 'mic', o.mute ? '음소거됨' : '음소거', '', !!o.mute)}${key('cc', '자막', '', true)}${key('gear', '설정', '', !!o.sheet)}${key('end', '끊기', 'end')}</div></div>`
const ring = () => `<div class="ring">${av('리', 0, 48)}<div class="d"><b>리리아</b><span class="sub" style="font:var(--t-body-s);color:var(--ink-soft)">음성 통화가 왔어요</span></div><div class="keys">${key('phone', '받기', 'yes')}${key('end', '거절', 'end')}</div></div>`
const first = () => `<div class="first"><div class="body"><div class="col"><p class="step">4단계 중 4단계</p><h1>연락 방식</h1><p class="lead">리리아가 먼저 연락해도 되는지 정해요. 나중에 바꿀 수 있어요.</p>${group('메시지', [row('먼저 메시지 보내기', '', sw(true, '먼저 메시지 보내기')), row('조용한 시간', '이 시간에는 먼저 메시지를 보내지 않아요.', time('23:00', '08:00', '조용한 시간'), 'stack')])}${group('전화', [row('먼저 전화하기', '', sw(true, '먼저 전화하기'))], '리리아의 말은 AI 모델이 만들어요. 리리아의 사진은 이 앱 안에서만 보여요.')}</div></div><footer><div class="col">${btn('이전', 'quiet lg')}${btn('리리아 만나기', 'primary lg')}</div></footer></div>`
const calls = () => app('calls', `<div class="head"><h1>통화</h1></div><div class="none"><p>이 시안에는 통화 목록이 없어요.</p></div>`, `<div class="none"><b>통화를 골라 주세요</b><p>왼쪽 목록에서 고르면 자세히 볼 수 있어요.</p></div>`)

const VIEWS = { chats: () => app('chats', chatlist, room({ menu: q.has('menu'), err: q.has('err') })), 'chats-list': () => app('chats', chatlist, room(), 'list'), profile: () => app('friends', friends, profile()), drawer: () => app('friends', friends, drawer()), call: () => call({ sheet: q.has('sheet'), mute: q.has('mute') }), ringing: ring, first, calls }
function draw() {
  const id = location.hash.slice(1) || 'settings-general', cat = id.startsWith('settings-') && id.slice(9)
  const side = CATS.map(([k, i, t, s]) => `<button class="nav" data-go="settings-${k}" ${k === cat ? 'aria-current="page"' : ''}>${ic(i)}<span><b>${t}</b><small>${s}</small></span></button>`).join('')
  if (id === 'call' || id === 'ringing') el.dataset.theme = 'dark' // 통화 창은 지금처럼 늘 어둡다
  document.getElementById('root').innerHTML = cat ? app('settings', `<div class="head"><h1>설정</h1></div><nav class="items" aria-label="설정 분류">${side}</nav>`, `<div class="head in-col"><div class="col">${back()}<h2>${CATS.find((c) => c[0] === cat)[2]}</h2></div></div><div class="scroll"><div class="col">${SETTINGS[cat]()}</div></div>`, q.get('side') || 'detail') : (VIEWS[id] || VIEWS.chats)()
  const m = document.querySelector('.msgs'); if (m) m.scrollTop = 1e6
}
addEventListener('hashchange', draw)
addEventListener('click', (e) => {
  const b = e.target.closest('button'), menu = document.querySelector('.menu')
  if (menu && !b?.matches('[data-menu]')) menu.hidden = true
  if (!b) return
  if (b.dataset.go) location.hash = b.dataset.go
  else if (b.matches('.sw')) b.setAttribute('aria-checked', b.getAttribute('aria-checked') !== 'true')
  else if (b.matches('[role=radio]')) for (const x of b.parentNode.children) x.setAttribute('aria-checked', x === b)
  else if (b.matches('[data-menu]')) menu.hidden = !menu.hidden
  else if (b.matches('[data-fold]')) { const f = b.nextElementSibling; f.hidden = !f.hidden; b.setAttribute('aria-expanded', !f.hidden) }
  else if (b.matches('.key[aria-pressed]')) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true')
})
draw()
