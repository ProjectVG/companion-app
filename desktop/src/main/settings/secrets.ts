/** API 키는 OS가 암호화한 파일 하나에만 둔다. 화면과 로그에는 키를 돌려주지 않는다. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** electron의 safeStorage 비동기 API. */
export interface Vault {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export class SecretStore {
  constructor(private readonly path: string, private readonly vault: Vault) {}

  get exists(): boolean {
    return existsSync(this.path)
  }

  async save(key: string): Promise<void> {
    if (!(await this.vault.isAsyncEncryptionAvailable())) throw new Error('encryption_unavailable')
    const encrypted = await this.vault.encryptStringAsync(key)
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(`${this.path}.tmp`, encrypted)
    renameSync(`${this.path}.tmp`, this.path)
  }

  /** 없거나 풀 수 없으면(다른 사용자 계정에서 복사한 파일 등) null. */
  async load(): Promise<string | null> {
    if (!this.exists) return null
    try {
      const { result, shouldReEncrypt } = await this.vault.decryptStringAsync(readFileSync(this.path))
      if (shouldReEncrypt) await this.save(result)
      return result
    } catch {
      return null
    }
  }

  clear(): void {
    rmSync(this.path, { force: true })
  }
}
