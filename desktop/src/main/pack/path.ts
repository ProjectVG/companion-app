/** pack:// 주소를 팩 폴더 안의 파일로만 바꾼다(architecture.md 10절). */
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

const ALLOWED = new Set(['.json', '.moc3', '.png', '.webp', '.jpg', '.jpeg', '.ogg', '.wav', '.mp3'])

export const PACK_HOST = 'pack'

export function resolvePackFile(root: string, url: string): string | null {
  // URL 파서가 '..'를 먼저 접어 버리므로 원문에서 막는다.
  if (/(^|[/\\])(\.|%2e){2}([/\\?#]|$)|%2f|%5c|\\/i.test(url)) return null
  let parsed: URL
  let path: string
  try {
    parsed = new URL(url)
    path = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  if (parsed.protocol !== 'pack:' || parsed.host !== PACK_HOST) return null
  const parts = path.split('/').filter(Boolean)
  if (!parts.length || parts.some((part) => part === '..' || part === '.' || /[\\:\0]/.test(part))) return null
  const file = resolve(join(root, ...parts))
  const inside = relative(resolve(root), file)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null
  return ALLOWED.has(extname(file).toLowerCase()) ? file : null
}

export function packUrl(relativePath: string): string {
  const parts = relativePath.split(/[/\\]/).filter(Boolean).map(encodeURIComponent)
  return `pack://${PACK_HOST}/${parts.join('/')}`
}
