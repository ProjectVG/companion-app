import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../../src/main/settings/app-settings'
import { SecretStore, type Vault } from '../../src/main/settings/secrets'

const vault: Vault = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (text) => Buffer.from(text).reverse(),
  decryptStringAsync: async (data) => ({ result: Buffer.from(data).reverse().toString(), shouldReEncrypt: false }),
}

describe('앱 설정과 비밀값', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'settings-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('저장한 값을 다시 읽고, 깨진 파일은 남겨 두고 기본값으로 시작한다', () => {
    const path = join(dir, 'app-settings.json')
    new SettingsStore(path).update({ onboarded: true, draft: '쓰던 말' })
    expect(new SettingsStore(path).current).toMatchObject({ onboarded: true, rooms: { 'c:liria': { draft: '쓰던 말' } }, notificationPreview: false })
    writeFileSync(path, '{')
    expect(new SettingsStore(path).current.onboarded).toBe(false)
    expect(existsSync(`${path}.broken`)).toBe(true)
  })

  it('키는 암호화해 두고 지울 수 있다', async () => {
    const path = join(dir, 'secrets.bin')
    const secrets = new SecretStore(path, vault)
    expect(await secrets.load()).toBeNull()
    await secrets.save('not-a-real-key')
    expect(readFileSync(path, 'utf8')).not.toContain('not-a-real-key')
    expect(await secrets.load()).toBe('not-a-real-key')
    secrets.clear()
    expect(secrets.exists).toBe(false)
  })
})
