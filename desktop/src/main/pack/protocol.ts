import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { PHOTO_HOST } from '../../shared/photo'
import { FACE_HOST } from '../images/library'
import { resolvePackFile } from './path'

/** app ready 전에 불러야 한다. */
export function registerPackScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'pack', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ])
}

/** 설정에서 팩을 바꾸면 다음 요청부터 새 폴더를 쓴다. */
export function handlePackProtocol(root: () => string | null, face: (characterId: string) => Buffer | null,
  photo: (characterId: string, photoId: string) => Buffer | null): void {
  protocol.handle('pack', async (request) => {
    // 캐릭터의 프로필 이미지: pack://face/<id>. 경로는 받지 않는다.
    const url = new URL(request.url)
    // 채팅 사진: pack://photo/<캐릭터>/<사진>.
    if (url.host === FACE_HOST || url.host === PHOTO_HOST) {
      const [first = '', second = ''] = url.pathname.slice(1).split('/')
      const image = url.host === FACE_HOST ? face(url.pathname.slice(1)) : photo(first, second)
      return image ? new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response(null, { status: 404 })
    }
    const current = root()
    const file = current ? resolvePackFile(current, request.url) : null
    if (!file) return new Response(null, { status: 400 })
    try {
      const source = await net.fetch(pathToFileURL(file).toString())
      const headers = new Headers(source.headers)
      // 렌더러는 file:// 출처다. 팩은 읽기 전용이고 이 앱 창만 접근한다.
      headers.set('Access-Control-Allow-Origin', '*')
      return new Response(source.body, { status: source.status, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
