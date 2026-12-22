/**
 * 하루 단위 JSON 줄 로그, 7일 보관. 대화 원문·기억·키는 넣지 않는다:
 * 값은 코드·숫자만 받고, 엔진 stderr는 엔진 로거 형식 줄과 예외 종류만 남긴다.
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export type Meta = Record<string, string | number | boolean | null | undefined>

const ENGINE_LINE = /^\d{4}-\d{2}-\d{2} [\d:,]+ companion_engine[\w.]* /
const EXCEPTION_TYPE = /^((?:\w+\.)*\w*(?:Error|Exception))\b/

export class Logger {
  constructor(private readonly dir: string, private readonly keepDays = 7) {
    mkdirSync(dir, { recursive: true })
    this.prune()
  }

  info(code: string, meta: Meta = {}): void {
    this.write('info', code, meta)
  }

  warn(code: string, meta: Meta = {}): void {
    this.write('warn', code, meta)
  }

  engineStderr(line: string): void {
    if (ENGINE_LINE.test(line)) this.write('info', 'engine.log', { line: line.slice(0, 300) })
    else {
      const type = EXCEPTION_TYPE.exec(line)?.[1]
      if (type) this.write('warn', 'engine.exception', { type })
    }
  }

  private write(level: string, code: string, meta: Meta): void {
    const at = new Date().toISOString()
    try {
      appendFileSync(join(this.dir, `main-${at.slice(0, 10)}.log`),
        JSON.stringify({ at, up: Math.round(process.uptime() * 1000), level, code, ...meta }) + '\n', 'utf8')
    } catch {
      // 로그 실패로 앱을 멈추지 않는다.
    }
  }

  private prune(): void {
    const names = readdirSync(this.dir).filter((name) => /^main-\d{4}-\d{2}-\d{2}\.log$/.test(name)).sort()
    for (const name of names.slice(0, Math.max(0, names.length - this.keepDays))) {
      rmSync(join(this.dir, name), { force: true })
    }
  }
}
