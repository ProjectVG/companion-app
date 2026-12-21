/**
 * 감정 효과 층: 모델의 표정과 상관없이 앱이 머리 옆에 그리는 만푸 기호(반짝임·땀방울·zzz·느낌표).
 * 표정 파라미터가 약한 모델에서도 기분이 읽히게 하는 보조 수단이다. 서하 모델에서도 보조로 남는다.
 * 이모지가 아니라 SVG이고, 색은 디자인 시스템 토큰을 쓴다(overlay.css의 .fx-*).
 */
import type { Ref } from 'react'
import type { EffectKind } from '../character/director'

export interface Fx {
  id: number
  kind: EffectKind
}

/** 효과가 화면에 머무는 시간(ms). overlay.css의 애니메이션 길이 이상이어야 한다. */
export const FX_MS: Record<EffectKind, number> = { joy: 1900, sorry: 1800, sleepy: 3700, surprise: 1200 }

const STAR = 'M12 0C13 8 16 11 24 12C16 13 13 16 12 24C11 16 8 13 0 12C8 11 11 8 12 0Z'

function Glyph({ kind }: { kind: EffectKind }) {
  if (kind === 'joy') {
    return <>{[1, 2, 3].map((n) => (
      <svg key={n} className={`fx-glyph star s${n}`} viewBox="-2 -2 28 28"><path d={STAR} /></svg>
    ))}</>
  }
  if (kind === 'sorry') {
    return (
      <svg className="fx-glyph drop" viewBox="0 0 20 26">
        <path d="M10 1C10 1 3 10.5 3 16a7 7 0 0 0 14 0C17 10.5 10 1 10 1Z" />
        <path className="shine" d="M7 15.5a3.4 3.4 0 0 0 2.2 3.1" />
      </svg>
    )
  }
  if (kind === 'sleepy') {
    return <>{[1, 2, 3].map((n) => (
      <svg key={n} className={`fx-glyph zed z${n}`} viewBox="0 0 24 24"><path d="M5 5H19L5 19H19" /></svg>
    ))}</>
  }
  return (
    <svg className="fx-glyph bang" viewBox="-6 -4 40 40">
      <path className="mark" d="M14 3V18" />
      <circle className="dot" cx="14" cy="26" r="3.2" />
      <path className="burst" d="M3 8L-2 5M25 8L30 5M2 17L-3 18M26 17L31 18" />
    </svg>
  )
}

export function Effects({ items, layer }: { items: Fx[]; layer: Ref<HTMLDivElement> }) {
  return (
    <div className="fx" ref={layer} aria-hidden="true">
      {items.map(({ id, kind }) => <div key={id} className={`fx-item fx-${kind}`}><Glyph kind={kind} /></div>)}
    </div>
  )
}
