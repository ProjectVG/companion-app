/**
 * 이미지 공급자 계약과 OpenAI 구현(docs/desktop/design/images.md 7절). 키가 있는 main에서만 부른다.
 * 요청·응답·요금의 근거(2026-12-26 확인): https://developers.openai.com/api/docs/guides/image-generation,
 * https://developers.openai.com/api/reference/resources/images/methods/edit
 */
import { imageType, type PortraitError } from '../../shared/portrait'

export const IMAGE_MODEL = {
  id: 'gpt-image-2.5-flare',
  /** 100만 토큰당 달러. https://developers.openai.com/api/docs/pricing */
  usdPerMillion: { textInput: 5, imageInput: 8, output: 30 },
} as const

export const IMAGES_URL = 'https://api.openai.com/v1/images'

/** 가이드의 "복잡한 지시문은 2분까지"보다 넉넉히 기다린다. */
const TIMEOUT_MS = 180_000

export interface ImageOrder {
  prompt: string
  /** 기준 그림. 있으면 편집, 없으면 새로 만든다. 순서가 지시문의 "Image 1, 2"다. */
  refs: Buffer[]
  size: string
  quality: 'low' | 'medium' | 'high'
}

/** 요금 계산용 토큰 수. */
export interface Usage { textTokens: number; imageTokens: number; outputTokens: number }

export interface ImageProvider {
  generate(order: ImageOrder, auth: { key: string; signal: AbortSignal }): Promise<{ image: Buffer; usage: Usage | null }>
}

export class ImageFailure extends Error {
  constructor(readonly kind: PortraitError, readonly status = 0) {
    super(kind)
  }
}

export type ImageRequest = (url: string, init: RequestInit) => Promise<Response>

export function imageUsd({ textTokens, imageTokens, outputTokens }: Usage): number {
  const price = IMAGE_MODEL.usdPerMillion
  return (textTokens * price.textInput + imageTokens * price.imageInput + outputTokens * price.output) / 1_000_000
}

export function openAiImages(request: ImageRequest): ImageProvider {
  return {
    async generate({ prompt, refs, size, quality }, { key, signal }) {
      const fields = { model: IMAGE_MODEL.id, prompt, n: 1, size, quality, output_format: 'png', background: 'opaque' }
      const headers: Record<string, string> = { Authorization: `Bearer ${key}` }
      let body: string | FormData
      if (refs.length) {
        // multipart의 경계가 든 Content-Type은 fetch가 정한다.
        body = new FormData()
        for (const [name, value] of Object.entries(fields)) body.append(name, String(value))
        for (const [index, ref] of refs.entries()) {
          const type = imageType(ref) ?? 'image/png'
          body.append('image[]', new Blob([new Uint8Array(ref)], { type }), `ref${index + 1}.${type.slice(6)}`)
        }
      } else {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(fields)
      }
      let response: Response
      try {
        response = await request(`${IMAGES_URL}/${refs.length ? 'edits' : 'generations'}`,
          { method: 'POST', headers, body, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) })
      } catch {
        throw new ImageFailure('network')
      }
      if (!response.ok) throw new ImageFailure(await failureOf(response), response.status)
      try {
        const answer = await response.json() as { data?: { b64_json?: unknown }[]; usage?: RawUsage }
        const image = answer.data?.[0]?.b64_json
        if (typeof image === 'string' && image) return { image: Buffer.from(image, 'base64'), usage: usageOf(answer.usage, refs.length > 0) }
      } catch {
        // 아래에서 실패로 처리한다.
      }
      throw new ImageFailure('failed', response.status)
    },
  }
}

interface RawUsage { input_tokens?: unknown; output_tokens?: unknown; input_tokens_details?: { text_tokens?: unknown; image_tokens?: unknown } }

function usageOf(raw: RawUsage | undefined, edited: boolean): Usage | null {
  const { input_tokens: input, output_tokens: output, input_tokens_details: details } = raw ?? {}
  if (typeof input !== 'number' || typeof output !== 'number') return null
  const { text_tokens: text, image_tokens: image } = details ?? {}
  if (typeof text === 'number' && typeof image === 'number') return { textTokens: text, imageTokens: image, outputTokens: output }
  // 나눠 주지 않으면 편집은 비싼 쪽(그림)으로 어림한다.
  return { textTokens: edited ? 0 : input, imageTokens: edited ? input : 0, outputTokens: output }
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
