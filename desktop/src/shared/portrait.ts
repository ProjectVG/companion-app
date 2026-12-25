/** 캐릭터 프로필 이미지(docs/desktop/design/portraits.md). */

/** user는 사용자가 정한 것(직접 선택, "AI로 생성"), ai는 친구를 추가할 때 자동으로 만든 것. */
export type PortraitSource = 'user' | 'ai'

export type PortraitError = 'key' | 'verify' | 'denied' | 'quota' | 'rate' | 'safety' | 'network' | 'failed'

export interface Portrait {
  /** 저장된 이미지가 없으면 null. */
  source: PortraitSource | null
  busy: boolean
  error: PortraitError | null
}

export const NO_PORTRAIT: Portrait = { source: null, busy: false, error: null }

export const PORTRAIT_ERRORS: Record<PortraitError, string> = {
  key: 'API 키가 올바르지 않아요. 설정의 AI 연결에서 키를 확인해 주세요.',
  verify: 'OpenAI 조직 인증이 필요해요. OpenAI 콘솔의 조직 설정에서 인증한 뒤 다시 시도해 주세요.',
  denied: '이 API 키로는 이미지 모델을 사용할 수 없어요. OpenAI 콘솔에서 권한을 확인해 주세요.',
  quota: 'OpenAI 잔액이나 사용 한도가 부족해요. 결제 설정을 확인해 주세요.',
  rate: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
  safety: 'OpenAI 안전 기준에 걸려 만들지 못했어요. 다시 시도하거나 이미지를 직접 선택해 주세요.',
  network: '인터넷에 연결할 수 없어요. 연결 상태를 확인해 주세요.',
  failed: '이미지를 만들지 못했어요. 잠시 후 다시 시도해 주세요.',
}

/** 이번 달에 만든 이미지. usd는 응답의 토큰 수로 계산한 어림값이고, 토큰 수를 받지 못했으면 null. */
export interface ImageUsage { images: number; usd: number | null }

/** 어림 환율(docs/desktop/design/images.md 6절). */
const KRW_PER_USD = 1350

export function imageUsageText({ images, usd }: ImageUsage): string {
  return usd === null ? `${images}장` : `${images}장 · 약 $${usd.toFixed(3)} (${Math.round(usd * KRW_PER_USD)}원)`
}

/** 요금이 청구된다는 안내. 첫 설정과 친구 추가 자리에 쓴다. */
export const PORTRAIT_NOTICE = '프로필 이미지 생성에 OpenAI 요금이 청구돼요.'

export const PICK_MAX_BYTES = 10 * 1024 * 1024
/** 저장하는 이미지의 한 변. */
export const PORTRAIT_SIZE = 512

export type PortraitRequest =
  /** 파일 창을 연다. 고르지 않았으면 null. */
  | { op: 'pick' }
  /** 화면에서 정사각형으로 자른 이미지. */
  | { op: 'save'; roomId: string; bytes: Uint8Array }
  | { op: 'generate'; roomId: string }
  | { op: 'remove'; roomId: string }

export interface PortraitResults {
  pick: { dataUrl: string } | null
  save: null
  generate: null
  remove: null
}

/** 파일 내용의 앞부분으로 형식을 본다. 확장자는 믿지 않고 SVG는 받지 않는다. */
export function imageType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const at = (offset: number, ...values: number[]) => values.every((value, index) => bytes[offset + index] === value)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  return null
}

export interface Crop {
  /** 1이면 짧은 변이 꽉 찬다. */
  zoom: number
  /** 자를 자리의 가운데(0~1). */
  x: number
  y: number
}

export const ZOOM_MAX = 4

/** 원본에서 잘라 낼 정사각형. 늘 원본 안에 있다. */
export function cropRect(width: number, height: number, { zoom, x, y }: Crop): { left: number; top: number; side: number } {
  const side = Math.min(width, height) / Math.min(Math.max(zoom, 1), ZOOM_MAX)
  const within = (center: number, length: number) => Math.min(Math.max(center * length - side / 2, 0), length - side)
  return { left: within(x, width), top: within(y, height), side }
}

/** 팩의 faces({옷: 주소})에서 지금 옷의 얼굴, 없으면 집·첫 번째. 사진이 없으면 null. */
export function profilePhoto(faces: Record<string, string> | undefined, outfit: string | null | undefined): string | null {
  if (!faces) return null
  return (outfit && faces[outfit]) || faces.home || Object.values(faces)[0] || null
}
