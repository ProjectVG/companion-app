/** 설정 줄 안의 컨트롤. SettingRow 안에서는 줄의 이름과 설명이 이름표가 된다. 밖에서는 label을 준다. */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useRow } from './Rows'
import type { Save } from './useSave'

function useLabels(label?: string) {
  const row = useRow()
  return { ...(label ? { 'aria-label': label } : { id: row?.control }), 'aria-describedby': row?.described }
}

export function Switch({ checked, disabled, label, onChange }: {
  checked: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void
}) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} disabled={disabled} {...useLabels(label)}
    onClick={() => onChange(!checked)} />
}

/** 두세 개 가운데 하나. 화살표 키로 고른다. */
export function Segmented<T extends string>({ value, options, disabled, onChange }: {
  value: T; options: readonly { value: T; label: string }[]; disabled?: boolean; onChange: (value: T) => void
}) {
  const row = useRow()
  const group = useRef<HTMLDivElement>(null)
  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (options.findIndex((option) => option.value === value) + step + options.length) % options.length
    onChange(options[next]!.value)
    group.current!.querySelectorAll('button')[next]!.focus()
  }
  return (
    <div className="segmented" role="radiogroup" ref={group} aria-labelledby={row?.name} aria-describedby={row?.described} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} disabled={disabled}
          tabIndex={option.value === value ? 0 : -1} onClick={() => { if (option.value !== value) onChange(option.value) }}>{option.label}</button>
      ))}
    </div>
  )
}

export function Select<T extends string>({ value, options, disabled, label, onChange }: {
  value: T; options: readonly { value: T; label: string }[]; disabled?: boolean; label?: string; onChange: (value: T) => void
}) {
  return (
    <select className="select" value={value} disabled={disabled} {...useLabels(label)} onChange={(event) => onChange(event.target.value as T)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  )
}

export function Slider({ value, min, max, step, text, onChange }: {
  value: number; min: number; max: number; step: number; text: string; onChange: (value: number) => void
}) {
  const filled = { '--filled': `${((value - min) / (max - min)) * 100}%` } as CSSProperties
  return (
    <>
      <input type="range" min={min} max={max} step={step} value={value} style={filled} aria-valuetext={text} {...useLabels()}
        onChange={(event) => onChange(Number(event.target.value))} />
      <span className="amount" aria-hidden="true">{text}</span>
    </>
  )
}

/** 칸을 나가거나 Enter를 누르면 저장한다. 저장하지 못하면 이전 값으로 되돌린다. */
function useDraft(value: string, save: Save, commit: (draft: string) => Promise<string | null>) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return {
    value: draft,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: () => {
      if (draft !== value) void save(commit(draft)).then((ok) => { if (!ok) setDraft(value) })
    },
    // 한글 조합 중의 Enter는 저장이 아니다.
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
    },
  }
}

export function TextInput({ value, disabled, label, save, commit }: {
  value: string; disabled?: boolean; label?: string; save: Save; commit: (value: string) => Promise<string | null>
}) {
  return <input className="text" disabled={disabled} spellCheck={false} {...useLabels(label)} {...useDraft(value, save, commit)} />
}

export function NumberInput({ value, min, max, unit, disabled, save, commit }: {
  /** null이면 아직 모르는 값이라 비워 둔다. */
  value: number | null; min: number; max: number; unit?: ReactNode; disabled?: boolean; save: Save; commit: (value: number) => Promise<string | null>
}) {
  const draft = useDraft(value === null ? '' : String(value), save, async (text) => {
    const number = Number(text)
    if (!text.trim() || !Number.isInteger(number) || number < min || number > max) {
      return `${min}부터 ${max.toLocaleString('ko-KR')}까지 입력할 수 있어요.`
    }
    return commit(number)
  })
  return (
    <>
      <input type="number" className="number" min={min} max={max} disabled={disabled} {...useLabels()} {...draft} />
      {unit && <span className="unit">{unit}</span>}
    </>
  )
}

/** 시작과 끝 시각. 한쪽씩 저장한다. */
export function TimeRange({ name, from, to, disabled, save, commit }: {
  /** 두 칸의 이름표 앞부분("조용한 시간" → "조용한 시간 시작"). */
  name: string; from: string; to: string; disabled?: boolean; save: Save
  commit: (change: { from?: string; to?: string }) => Promise<string | null>
}) {
  const required = async (value: string, run: () => Promise<string | null>) => (value ? run() : '시간을 입력해 주세요.')
  const start = useDraft(from, save, (value) => required(value, () => commit({ from: value })))
  const end = useDraft(to, save, (value) => required(value, () => commit({ to: value })))
  return (
    <span className="time-range">
      <input type="time" disabled={disabled} {...useLabels(`${name} 시작`)} {...start} /><span className="unit">부터</span>
      <input type="time" disabled={disabled} {...useLabels(`${name} 종료`)} {...end} /><span className="unit">까지</span>
    </span>
  )
}
