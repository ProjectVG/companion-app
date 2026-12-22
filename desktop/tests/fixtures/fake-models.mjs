/** fetch-models 흉내. 인자: ok | fatal | silent | hang, 만들 폴더. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [mode, dir] = process.argv.slice(2)
const say = (line) => process.stdout.write(JSON.stringify(line) + '\n')

say({ event: 'progress', stage: 'download', done: 50, total: 100 })
say({ event: 'progress', stage: 'convert', model: 'bge-m3', step: 1, steps: 2 })
if (mode === 'ok') {
  for (const folder of ['bge-m3-int8', 'bge-reranker-v2-m3-fp32']) {
    mkdirSync(join(dir, folder), { recursive: true })
    writeFileSync(join(dir, folder, 'model.onnx'), 'm')
    writeFileSync(join(dir, folder, 'tokenizer.json'), 't')
  }
  say({ event: 'done' })
} else if (mode === 'fatal') {
  say({ event: 'fatal', code: 'network' })
  process.exitCode = 5
} else if (mode === 'silent') {
  process.exitCode = 1
} else {
  process.stdin.resume()
  process.stdin.on('end', () => process.exit(5))
}
