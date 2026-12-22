// 설치본에 담기는 파일(dist/win-unpacked와 app.asar)에 넣으면 안 되는 것이 없는지 확인한다.
import { closeSync, existsSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Live2D 모델과 Cubism Core, 모델 가중치, 음성. */
export const FORBIDDEN = /(\.(moc3|model3\.json|motion3\.json|onnx|safetensors|gguf|wav|mp3|ogg|flac)$)|live2dcubismcore|warfarin/i

/** asar 머리의 파일 목록. [16바이트 앞머리(마지막 4바이트가 JSON 길이), JSON]. */
function asarFiles(path) {
  const fd = openSync(path, 'r')
  const head = Buffer.alloc(16)
  readSync(fd, head, 0, 16, 0)
  const json = Buffer.alloc(head.readUInt32LE(12))
  readSync(fd, json, 0, json.length, 16)
  closeSync(fd)
  const walk = (node, prefix) => Object.entries(node.files).flatMap(([name, child]) =>
    child.files ? walk(child, `${prefix}${name}/`) : [`${prefix}${name}`])
  return walk(JSON.parse(json.toString('utf8')), '')
}

export function bundleFiles(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory())
    .flatMap((entry) => {
      const path = join(entry.parentPath, entry.name)
      const name = relative(root, path).replaceAll('\\', '/')
      return entry.name === 'app.asar' ? [name, ...asarFiles(path).map((inner) => `${name}/${inner}`)] : [name]
    })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2] ?? fileURLToPath(new URL('../dist/win-unpacked', import.meta.url))
  if (!existsSync(root)) throw new Error(`설치본 폴더가 없어요: ${root}`)
  const files = bundleFiles(root).sort()
  const bad = files.filter((name) => FORBIDDEN.test(name))
  writeFileSync(join(root, '..', 'bundle-files.txt'), files.join('\n') + '\n')
  for (const name of bad) console.log(`넣으면 안 되는 파일: ${name}`)
  console.log(`파일 ${files.length}개 중 ${bad.length}개 (목록: bundle-files.txt)`)
  process.exit(bad.length ? 1 : 0)
}
