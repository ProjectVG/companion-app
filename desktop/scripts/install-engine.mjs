// build/python에 엔진 의존성을 해시 고정 잠금 파일로 설치한다(fetch-python 다음).
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => fileURLToPath(new URL(path, import.meta.url))
const python = at('../build/python/python.exe')
const lock = at('../../engine/requirements-desktop.lock')
if (!existsSync(python)) throw new Error('먼저 node scripts/fetch-python.mjs를 실행해 주세요.')
if (!existsSync(lock)) throw new Error('잠금 파일이 없어요. engine/requirements-desktop.in 머리말의 명령으로 만들어 주세요.')

execFileSync(python, ['-m', 'pip', 'install', '--require-hashes', '--no-compile', '--no-warn-script-location',
  '--extra-index-url', 'https://download.pytorch.org/whl/cpu', '-r', lock], { stdio: 'inherit' })
