/**
 * 고른 사진을 보낼 모양으로 만든다: 형식·크기 검사, 회전 반영, 긴 변 1024 JPEG.
 * canvas로 다시 그리므로 EXIF(위치 포함)는 남지 않는다. main의 nativeImage는 WebP와 EXIF 회전을 모른다.
 */
import { imageType } from '../../../shared/portrait'
import { PHOTO_INPUT_MAX_BYTES, PHOTO_MAX_BYTES, photoSize } from '../../../shared/photo'

export interface StagedPhoto {
  id: string
  bytes: Uint8Array
  /** 미리보기용 blob 주소. 쓰고 나면 놓아야 한다. */
  url: string
  name: string
}

export const PHOTO_PROBLEMS = {
  type: 'PNG, JPEG, WebP 사진만 보낼 수 있어요.',
  big: '사진이 너무 커요. 20MB 이하 파일을 선택해 주세요.',
  broken: '사진을 열지 못했어요. 파일이 손상됐는지 확인해 주세요.',
  many: '사진은 한 번에 4장까지 보낼 수 있어요.',
} as const

export type PhotoProblem = 'type' | 'big' | 'broken'

/** 확장자나 신고된 형식은 믿지 않고 내용의 앞부분을 본다. SVG는 여기서 걸린다. */
export async function preparePhoto(file: File): Promise<StagedPhoto | PhotoProblem> {
  if (file.size > PHOTO_INPUT_MAX_BYTES) return 'big'
  if (!imageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) return 'type'
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return 'broken'
  }
  const { width, height } = photoSize(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  // JPEG에는 투명이 없다.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85))
  if (!blob || blob.size > PHOTO_MAX_BYTES) return 'broken'
  return {
    id: crypto.randomUUID().replace(/-/g, ''),
    bytes: new Uint8Array(await blob.arrayBuffer()),
    url: URL.createObjectURL(blob),
    name: file.name || '붙여넣은 사진',
  }
}
