/** 채팅으로 보내는 사진(docs/desktop/design/images.md 8절). 화면·main·시험이 같은 값을 쓴다. */

export const MAX_PHOTOS = 4
/** 고를 수 있는 원본의 크기. 휴대전화 사진이 넉넉히 들어간다. 원본은 저장하지 않는다. */
export const PHOTO_INPUT_MAX_BYTES = 20 * 1024 * 1024
/** 저장하고 모델에 보내는 JPEG의 긴 변. */
export const PHOTO_LONG_EDGE = 1024
/** 줄인 JPEG의 상한. 엔진(images.py MAX_FILE_BYTES)과 같다. */
export const PHOTO_MAX_BYTES = 4_000_000
export const PHOTO_ID = /^[0-9a-f]{32}$/
/** pack://photo/<캐릭터 id>/<사진 id>. 화면은 파일 경로를 모른다. */
export const PHOTO_HOST = 'photo'

export const PHOTO_ACCEPT = 'image/png,image/jpeg,image/webp'

export interface PhotoUpload {
  /** 다시 보낼 때도 같은 값이라 같은 파일을 덮어쓴다. */
  id: string
  bytes: Uint8Array
}

export const chatPhotoUrl = (characterId: string, photoId: string): string => `pack://${PHOTO_HOST}/${characterId}/${photoId}`

/** 긴 변이 PHOTO_LONG_EDGE를 넘지 않는 크기. 작은 사진은 키우지 않는다. */
export function photoSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PHOTO_LONG_EDGE / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}
