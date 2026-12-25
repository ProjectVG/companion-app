/** 설정 묶음과 줄. 묶음마다 제목과 면 하나를 두고, 줄은 왼쪽에 이름과 설명, 오른쪽에 컨트롤을 둔다. */
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import { useSave, type Save } from './useSave'

/** 줄이 안의 컨트롤에게 주는 이름표와 설명. */
interface RowLabels { control: string; name: string; described: string | undefined }
const RowContext = createContext<RowLabels | null>(null)
export const useRow = (): RowLabels | null => useContext(RowContext)

export function Group({ title, foot, children }: { title: string; foot?: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section className="group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div className="rows">{children}</div>
      {foot && <p className="foot">{foot}</p>}
    </section>
  )
}

export function SettingRow({ name, desc, off, wide, children }: {
  name: string
  /** 한 문장. 꺼진 줄이면 이유를 적는다. */
  desc?: ReactNode
  /** 지금은 쓸 수 없는 줄. 컨트롤의 disabled는 따로 준다. */
  off?: boolean
  /** 좁은 창에서 컨트롤을 다음 줄로 내린다. */
  wide?: boolean
  /** save에 저장을 맡기면 이 줄에 "저장됨"이나 실패한 이유가 보인다. */
  children?: ReactNode | ((save: Save) => ReactNode)
}) {
  const id = useId()
  const { saved, error, save } = useSave()
  const labels = { control: `${id}c`, name: `${id}n`, described: desc || error ? `${id}d` : undefined }
  return (
    <div className="srow" data-off={off || undefined} data-wide={wide || undefined}>
      <div className="srow-name">
        <label id={labels.name} htmlFor={labels.control}>{name}</label>
        <div id={`${id}d`}>
          {desc && <p>{desc}</p>}
          {error && <p className="bad" role="alert">{error}</p>}
        </div>
      </div>
      <div className="srow-control">
        <span className="saved" role="status">{saved && <><Icon name="check" size={14} />저장됨</>}</span>
        <RowContext value={labels}>{typeof children === 'function' ? children(save) : children}</RowContext>
      </div>
    </div>
  )
}

/** 다른 화면으로 가는 줄. 줄 전체가 버튼이다. */
export function LinkRow({ name, desc, value, onClick }: { name: string; desc?: string; value?: string; onClick: () => void }) {
  return (
    <button type="button" className="srow link" onClick={onClick}>
      <span className="srow-name">{name}{desc && <small>{desc}</small>}</span>
      {value && <span className="value">{value}</span>}
      <Icon name="chevron-right" size={16} />
    </button>
  )
}

/** 접어 두는 줄(고급). 접는 것은 한 겹만 쓴다. show가 켜지면 펼친다. */
export function Fold({ name, desc, show = false, children }: { name: string; desc?: string; show?: boolean; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(show)
  useEffect(() => { if (show) setOpen(true) }, [show])
  return (
    <>
      <button type="button" className="srow link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="srow-name">{name}{desc && <small>{desc}</small>}</span>
        <Icon name="chevron-right" size={16} />
      </button>
      <div id={id} className="fold" hidden={!open}>{children}</div>
    </>
  )
}

/** 준비됨·꺼짐 같은 상태. 색만으로 알리지 않게 글자와 함께 쓴다. */
export function StateText({ tone, children }: { tone: 'ok' | 'wait' | 'bad' | 'off'; children: ReactNode }) {
  return <span className="state" data-tone={tone}>{children}</span>
}
