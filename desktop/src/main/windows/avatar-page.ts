/** 창이 틀로 넣을 수 있는 문서는 그 창 문서 옆의 avatar/avatar.html 하나다. */
export function isAvatarPage(target: string, windowUrl: string): boolean {
  try {
    return new URL(target).href === new URL('../avatar/avatar.html', windowUrl).href
  } catch {
    return false
  }
}
