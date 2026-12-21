/** 선 아이콘(design-system 7절). 모양은 icons.ts(Lucide, ISC). 이름 없이 쓰면 장식이라 스크린 리더가 건너뛴다. */
import { ICONS, type IconName } from './icons'

export function Icon({ name, size = 20, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
  )
}
