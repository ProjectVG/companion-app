/** "연결 확인": 키와 모델 ID로 모델 정보를 조회한다. 생성 호출이 아니다. 사용자가 누를 때만 부른다. */
export type ModelCheck = 'ok' | 'auth_failed' | 'model_not_found' | 'network' | 'failed'

export async function checkModel(
  key: string, model: string, request: typeof fetch = fetch, base = 'https://api.openai.com/v1',
): Promise<ModelCheck> {
  try {
    const response = await request(`${base}/models/${encodeURIComponent(model)}`, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) return 'ok'
    if (response.status === 401 || response.status === 403) return 'auth_failed'
    return response.status === 404 ? 'model_not_found' : 'failed'
  } catch {
    return 'network'
  }
}
