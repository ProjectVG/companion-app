/** 피드의 글자 표기. */
/** character는 지금 쓰는 캐릭터 이름. 'seoha'는 화면에 보이지 않는 내부 식별자다. */
export const authorName = (author: string, character: string): string =>
  (author === 'user' ? '나' : author === 'seoha' ? character : author)

export function when(at: string, now = new Date()): string {
  const then = new Date(at)
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return `${minutes}분 전`
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((day(now) - day(then)) / 86_400_000)
  if (days === 0) return `${Math.floor(minutes / 60)}시간 전`
  if (days === 1) return '어제'
  if (days < 7) return `${days}일 전`
  return `${then.getMonth() + 1}월 ${then.getDate()}일`
}
