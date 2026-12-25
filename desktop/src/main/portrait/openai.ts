/**
 * 프로필 이미지 생성 호출. 키가 있는 main에서만 부르고, 캐릭터 설정 말고는 아무것도 보내지 않는다.
 * 모델·요청·요금의 근거(2026-12-25 확인): https://developers.openai.com/api/docs/guides/image-generation
 */
import type { PortraitError } from '../../shared/portrait'

export const IMAGE_MODEL = {
  id: 'gpt-image-2.6-flare',
  quality: 'medium',
  size: '1024x1024',
  /** 한 장의 출력 요금(1,449 토큰). 지시문 입력 토큰은 따로 청구된다. */
  usdPerImage: 0.043,
} as const

export const IMAGE_URL = 'https://api.openai.com/v1/images/generations'

/** 가이드의 "복잡한 지시문은 2분까지"보다 넉넉히 기다린다. */
const TIMEOUT_MS = 180_000

/** 캐릭터 설정 중 그림에 쓰는 것. 이름, 호칭, 대화, 기억은 들어가지 않는다. */
export interface Subject {
  appearance: string
  age: number | null
  personality: string[]
  intro: string
}

const STYLE = [
  'A square profile picture of an original fictional adult character for a chat app.',
  'Style: soft, clean anime-inspired digital illustration with gentle cel shading, warm muted colors, and a plain pastel background.',
  'Framing: head and shoulders, centered, looking at the viewer, friendly natural expression.',
  'The character is clearly an adult. Neat, modest everyday clothing.',
  'No text, letters, logos, or watermarks. Do not imitate any real person, specific artist, or existing work.',
].join('\n')

export function portraitPrompt(subject: Subject): string {
  const about = subject.appearance || [
    subject.age ? `나이: ${subject.age}세` : '',
    subject.personality.length ? `성격: ${subject.personality.join(', ')}` : '',
    subject.intro ? `소개: ${subject.intro}` : '',
  ].filter(Boolean).join('\n')
  return `${STYLE}\nCharacter:\n${about.slice(0, 1000)}`
}

export class PortraitFailure extends Error {
  constructor(readonly kind: PortraitError, readonly status = 0) {
    super(kind)
  }
}

export type ImageRequest = (url: string, init: RequestInit) => Promise<Response>

export async function requestPortrait(
  key: string, prompt: string, signal: AbortSignal, request: ImageRequest,
): Promise<Buffer> {
  let response: Response
  try {
    response = await request(IMAGE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: IMAGE_MODEL.id, prompt, n: 1, size: IMAGE_MODEL.size, quality: IMAGE_MODEL.quality,
        output_format: 'png', background: 'opaque' }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    })
  } catch {
    throw new PortraitFailure('network')
  }
  if (!response.ok) throw new PortraitFailure(await failureOf(response), response.status)
  try {
    const body = await response.json() as { data?: { b64_json?: unknown }[] }
    const image = body.data?.[0]?.b64_json
    if (typeof image === 'string' && image) return Buffer.from(image, 'base64')
  } catch {
    // 아래에서 실패로 처리한다.
  }
  throw new PortraitFailure('failed', response.status)
}

async function failureOf(response: Response): Promise<PortraitError> {
  let error: { code?: unknown; type?: unknown; message?: unknown } = {}
  try {
    error = ((await response.json()) as { error?: typeof error }).error ?? {}
  } catch {
    // 본문이 JSON이 아니면 상태 코드만 본다.
  }
  const code = String(error.code ?? '')
  const { status } = response
  if (status === 401) return 'key'
  if (code === 'moderation_blocked' || code === 'content_policy_violation') return 'safety'
  // 조직 인증 오류의 코드는 문서에 없어 문장으로 가린다.
  if (status < 500 && /verif/i.test(String(error.message ?? ''))) return 'verify'
  if (code === 'billing_hard_limit_reached') return 'quota'
  if (status === 429) {
    return error.type === 'insufficient_quota' || /insufficient_quota|credit_balance|(spend|usage)_limit/.test(code) ? 'quota' : 'rate'
  }
  if (status === 403 || status === 404 || code === 'model_not_found') return 'denied'
  return 'failed'
}
