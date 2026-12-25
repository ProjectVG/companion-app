/**
 * 프로필 이미지 생성 호출. 키가 있는 main에서만 부르고, 캐릭터 설정 말고는 아무것도 보내지 않는다.
 * 모델·요청·요금의 근거(2026-12-25 확인): https://developers.openai.com/api/docs/guides/image-generation
 */
import type { PortraitError } from '../../shared/portrait'

export const IMAGE_MODEL = {
  id: 'gpt-image-2.5-flare',
  quality: 'medium',
  /** 이 모델이 받는 가장 작은 정사각형(총 655,360픽셀 이상, 변은 16의 배수). 저장은 512로 줄인다. */
  size: '816x816',
  /** 1024 기준 한 장의 출력 요금(439 토큰). 816은 미확인이며 실제 토큰 수는 로그에 남긴다. */
  usdAt1024: 0.013,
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
  'Style: Japanese subculture anime and game illustration. Crisp linework, cel shading, finely detailed luminous eyes and hair highlights, vivid but cohesive colors.',
  'Composition: it is shown as a small circle. Head and shoulders, centered, looking at the viewer. The face fills about half of the image height, with margin at the edges so the head and chin stay inside a circular crop.',
  'The character has a clearly adult face and body proportions. Neat, modest outfit that fits the character.',
  'No text, letters, logos, or watermarks. Do not imitate any real person, specific artist, or existing work.',
].join('\n')

export function portraitPrompt(subject: Subject): string {
  const about = subject.appearance || [
    subject.age ? `나이: ${subject.age}세` : '',
    subject.personality.length ? `성격: ${subject.personality.join(', ')}` : '',
    subject.intro ? `소개: ${subject.intro}` : '',
  ].filter(Boolean).join('\n')
  // 표정과 배경은 외모 문장이 정한다. 없으면 성격에 맞춰 고르게 한다.
  const mood = subject.appearance ? '' : '\nChoose a facial expression that fits the personality, and a simple single-color background.'
  return `${STYLE}${mood}\nCharacter:\n${about.slice(0, 1000)}`
}

export class PortraitFailure extends Error {
  constructor(readonly kind: PortraitError, readonly status = 0) {
    super(kind)
  }
}

export type ImageRequest = (url: string, init: RequestInit) => Promise<Response>

/** 요금 확인용 토큰 수. 답에 없으면 null. */
export interface Usage { inputTokens: number; outputTokens: number }

export async function requestPortrait(
  key: string, prompt: string, signal: AbortSignal, request: ImageRequest,
): Promise<{ image: Buffer; usage: Usage | null }> {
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
    const body = await response.json() as { data?: { b64_json?: unknown }[]; usage?: { input_tokens?: unknown; output_tokens?: unknown } }
    const image = body.data?.[0]?.b64_json
    const { input_tokens: input, output_tokens: output } = body.usage ?? {}
    const usage = typeof input === 'number' && typeof output === 'number' ? { inputTokens: input, outputTokens: output } : null
    if (typeof image === 'string' && image) return { image: Buffer.from(image, 'base64'), usage }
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
