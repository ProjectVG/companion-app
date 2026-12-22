import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelPreparer } from '../../src/main/models/prepare'
import type { ModelsState } from '../../src/shared/ipc'

const fixture = fileURLToPath(new URL('../fixtures/fake-models.mjs', import.meta.url))

describe('검색 모델 준비', () => {
  let dir: string
  let states: ModelsState[]
  const preparer = (mode: string, command = process.execPath) => new ModelPreparer({
    dir, publish: (state) => states.push(state), launch: () => ({ command, args: [fixture, mode, dir] }),
  })
  const settled = (phase: ModelsState['phase']) => vi.waitFor(() => expect(states.at(-1)!.phase).toBe(phase), { timeout: 10_000 })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'models-'))
    states = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('진행을 알리고 파일이 생기면 ready', async () => {
    const run = preparer('ok')
    expect(states).toEqual([{ phase: 'missing' }])
    run.start()
    await settled('ready')
    expect(states).toContainEqual({ phase: 'preparing', stage: 'download', done: 50, total: 100 })
    expect(states).toContainEqual({ phase: 'preparing', stage: 'convert', done: 1, total: 2 })
  })

  it('실패 원인을 남긴다', async () => {
    preparer('fatal').start()
    await settled('failed')
    expect(states.at(-1)).toEqual({ phase: 'failed', code: 'network' })
  })

  it('말 없이 끝나거나 실행할 수 없으면 실패', async () => {
    preparer('silent').start()
    await settled('failed')
    preparer('ok', join(dir, 'no-such-python')).start()
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ phase: 'failed', code: 'spawn_failed' }))
  })

  it('중단하면 프로세스를 끝내고 missing으로 돌아간다', async () => {
    const run = preparer('hang')
    run.start()
    await vi.waitFor(() => expect(states.length).toBeGreaterThan(2))
    await run.cancel()
    expect(states.at(-1)).toEqual({ phase: 'missing' })
    expect(run.running).toBe(false)
  })
})
