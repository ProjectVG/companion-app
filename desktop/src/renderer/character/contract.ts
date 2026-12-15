/** 렌더러 계약(character-direction.md 6절). 키는 표준 이름이며 모델 id 연결은 렌더러가 한다. */
export type Params = Record<string, number>

export interface AvatarRenderer {
  setParams(params: Params): void
  /** 옷·소품 부위의 불투명도. 모델에 없는 부위는 건너뛴다. */
  setParts(parts: Record<string, number>): void
  /** 모션 파일이 있으면 재생하고 true. 없으면 false(파라미터 연출로 대신한다). */
  playMotion(name: string): boolean
  /** 창 좌표(CSS px)가 모델의 어느 부위인지. 밖이면 null. */
  hitTest(x: number, y: number): string | null
  dispose(): void
}
