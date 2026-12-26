// PR에서 바뀐 파일로 돌릴 시험을 고른다(docs/desktop/design/build-and-test.md 7절).
//   node .github/scripts/select-tests.mjs [바뀐 파일 목록]   (목록이 없거나 비었으면 전부)
// 여러 파일이면 합집합이다. 어느 규칙인지 모르는 파일은 전부 돈다. 결과는 GITHUB_OUTPUT에 쓴다.
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MESSENGER = ['messenger-chat', 'messenger-settings', 'messenger-layout']

/** 화면 시험. 이름은 작업 이름과 artifact 이름이 된다. */
export const E2E = {
  'messenger-chat': 'e2e/messenger.e2e.mjs --part chat',
  'messenger-settings': 'e2e/messenger.e2e.mjs --part settings',
  'messenger-layout': 'e2e/messenger.e2e.mjs --part layout',
  portraits: 'e2e/portraits.e2e.mjs',
  photos: 'e2e/photos.e2e.mjs',
  // 전체는 Live2D 시험 모델(개인용)과 Cubism Core(저장소·CI에 못 넣음)가 필요하다. 모델 없이 성립하는 부분만 돈다.
  overlay: 'e2e/overlay.e2e.mjs --no-model --seconds 6',
  // 작은 시험 장면 팩으로 놀러 가기를 확인한다. Live2D가 필요한 확인은 건너뛴다.
  visit: 'e2e/visit.e2e.mjs --pack tests/fixtures/scene-pack',
}

const all = () => ({ engine: true, desktop: true, e2e: Object.keys(E2E) })
const none = () => ({ engine: false, desktop: false, e2e: [] })
const desktop = (...e2e) => ({ engine: false, desktop: true, e2e })

/** 화면 위 캐릭터 창에서만 쓰는 파일. renderer/overlay의 core·stage·sentences는 통화와 아바타 화면도 쓴다. */
const OVERLAY_ONLY = /^desktop\/src\/(main\/overlay\/|renderer\/overlay\/(Effects\.tsx|Overlay\.tsx|TalkButton\.tsx|bubble-layout\.ts|speaker\.ts|main\.tsx|index\.html|overlay\.css)$)/
/** 놀러 가기 전용. visit.css는 앱 창 전체에 불러 다른 화면에 번질 수 있어 뺀다. */
const VISIT_ONLY = /^desktop\/src\/(main\/visit\/|renderer\/app\/visit\/(?!.*\.css$))/

/** 파일 하나가 요구하는 시험. 위에서부터 처음 맞는 규칙을 쓴다. */
function need(file) {
  if (file.startsWith('.github/')) return all()
  // 엔진 폴더는 .md도 설치본에 담긴다. 데스크톱 계약 시험과 화면 시험이 엔진 파일을 읽고 띄운다.
  if (file.startsWith('engine/')) return all()
  if (file.startsWith('docs/')) return none()
  if (file.endsWith('.md') && !file.startsWith('desktop/licenses/')) return none()

  const script = /^desktop\/e2e\/([\w-]+)\.e2e\.mjs$/.exec(file)?.[1]
  if (script === 'messenger') return desktop(...MESSENGER)
  if (script && Object.hasOwn(E2E, script)) return desktop(script)

  // 친구 추가·삭제가 이미지 모듈을 지나므로 messenger의 대화 부분도 돈다.
  if (file.startsWith('desktop/src/main/images/')) return desktop('messenger-chat', 'portraits', 'photos')
  if (VISIT_ONLY.test(file)) return desktop('visit')
  if (OVERLAY_ONLY.test(file)) return desktop('overlay')
  // 시험 장면 팩은 놀러 가기·화면 위 캐릭터 시험과 엔진 시험(test_visit.py)이 함께 쓴다.
  if (file.startsWith('desktop/tests/fixtures/scene-pack/')) return { ...desktop('visit', 'overlay'), engine: true }
  if (file.startsWith('desktop/')) return desktop(...Object.keys(E2E))
  return all()
}

/** @param {string[]} files 바뀐 파일. 비어 있으면 알아내지 못한 것으로 보고 전부 돈다. */
export function select(files) {
  if (!files.length) return all()
  const needs = files.map(need)
  return {
    engine: needs.some((n) => n.engine),
    desktop: needs.some((n) => n.desktop),
    e2e: Object.keys(E2E).filter((name) => needs.some((n) => n.e2e.includes(name))),
  }
}

/** 워크플로가 읽는 출력 줄. e2e는 matrix.include로 그대로 쓴다. */
export function outputs({ engine, desktop, e2e }) {
  return [`engine=${engine}`, `desktop=${desktop}`, `e2e=${JSON.stringify(e2e.map((name) => ({ name, args: E2E[name] })))}`]
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let files = []
  try {
    files = readFileSync(process.argv[2], 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  } catch {
    console.log('바뀐 파일 목록이 없어 전부 돈다')
  }
  console.log(files.join('\n'))
  const lines = outputs(select(files))
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
}
