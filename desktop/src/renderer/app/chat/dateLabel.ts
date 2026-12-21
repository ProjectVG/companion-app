/** 날짜 구분선의 글자(quality-bar M3). */
const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })
const dayKey = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
/** 날짜 구분선의 글자: 오늘·어제, 올해는 월일, 지난해는 연도까지. */
export function dateLabel(at: string, now = new Date()): string {
  const date = new Date(at)
  const days = Math.round((dayKey(now) - dayKey(date)) / 86_400_000)
  if (days === 0) return '오늘'
  if (days === 1) return '어제'
  const text = dateFormat.format(date)
  return date.getFullYear() === now.getFullYear() ? text : `${date.getFullYear()}년 ${text}`
}
