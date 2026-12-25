/** 기억 서랍(characters.md 3.2): 칸, 검색, 고치기·보관·지우기, 관련 메시지로 이동, 기억 추가. */
import { useState, type KeyboardEvent } from 'react'
import type { DeletePreview, Memory, MemoryKind } from '../../../shared/ipc'
import type { Room } from '../../../shared/rooms'
import { Button, IconButton } from '../../shared/ui/Button'
import { Confirm } from '../../shared/ui/Confirm'
import { Select } from '../../shared/ui/controls'
import { Icon } from '../../shared/ui/Icon'
import { below, Menu, type MenuAt } from '../../shared/ui/Menu'
import { Empty, Loading, Strip } from '../../shared/ui/Pane'
import { ask, useLoaded } from '../study/api'
import { drawers, isWritten, kindOf } from './drawers'

const KINDS: Record<string, string> = {
  fact: '사실', preference: '취향', episode: '사건', event: '일정', relationship: '관계',
  promise: '약속', instruction: '요청', roleplay: '역할극',
}
const WRITABLE: MemoryKind[] = ['fact', 'preference', 'relationship', 'promise', 'instruction', 'episode', 'event']

export function MemoryDrawer({ room, focusSeq, onClearFocus, onSource }: {
  room: Room
  /** 이 말에서 생긴 기억만 본다. */
  focusSeq: number | null
  onClearFocus: () => void
  /** 근거가 된 말로 간다. */
  onSource: (seq: number) => void
}) {
  const roomId = room.id
  const [error, setError] = useState('')
  const { data, reload } = useLoaded({ op: 'memory.list', roomId }, room.conversation.sessionEpoch, setError)
  const retry = () => { setError(''); void reload() }
  const [query, setQuery] = useState('')
  const [box, setBox] = useState('about')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [undo, setUndo] = useState<{ id: string; text: string } | null>(null)
  const [removing, setRemoving] = useState<{ memory: Memory; preview: DeletePreview } | null>(null)
  const [redactSources, setRedactSources] = useState(false)
  const [menu, setMenu] = useState<{ memory: Memory; at: MenuAt } | null>(null)
  /** 직접 적는 중인 글. null이면 칸을 접어 둔다. */
  const [writing, setWriting] = useState<string | null>(null)
  const [kind, setKind] = useState<MemoryKind>('fact')

  const current = (data ?? []).filter((memory) => memory.status !== 'superseded' && !memory.superseded)
  const found = current.filter((memory) => (focusSeq === null || memory.source_seqs.includes(focusSeq))
    && memory.text.toLowerCase().includes(query.trim().toLowerCase()))
  const boxes = drawers(found)
  // 찾는 중이거나 한 말의 기억만 볼 때는 칸을 가리지 않는다.
  const everything = focusSeq !== null || query.trim() !== ''
  const selected = boxes.find((entry) => entry.id === box) ?? boxes[0]!
  const shown = everything ? found : selected.memories

  async function correct(id: string, text: string, previous: string | null) {
    const result = await ask({ op: 'memory.correct', roomId, memoryId: id, text }, setError)
    if (!result) return
    setError('')
    setEditing(null)
    setUndo(previous === null ? null : { id: result.data.id, text: previous })
    await reload()
  }

  async function write() {
    if (!writing?.trim()) return
    if (!(await ask({ op: 'memory.add', roomId, text: writing.trim(), kind }, setError))) return
    setWriting(null)
    await reload()
  }

  async function toggle(memory: Memory) {
    const op = memory.status === 'archived' ? 'memory.restore' : 'memory.archive'
    if (await ask({ op, roomId, memoryId: memory.id }, setError)) await reload()
  }

  async function askRemove(memory: Memory) {
    const result = await ask({ op: 'memory.deletePreview', roomId, memoryId: memory.id }, setError)
    if (!result) return
    setRedactSources(false)
    setRemoving({ memory, preview: result.data })
  }

  async function remove() {
    const result = await ask({ op: 'memory.delete', roomId, memoryId: removing!.memory.id, redactSources }, setError)
    setRemoving(null)
    if (result) await reload()
  }

  function onTabKey(event: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = boxes[(boxes.indexOf(selected) + step + boxes.length) % boxes.length]!
    setBox(next.id)
    event.currentTarget.querySelector<HTMLElement>(`[data-box="${next.id}"]`)?.focus()
  }

  // 읽지 못했으면 개수를 보이지 않는다. 0개로 보이면 기억이 사라진 줄 안다.
  if (!data) {
    if (error) {
      return (
        <Empty title="기억을 불러오지 못했어요" testId="drawer-failed" action={<Button onClick={retry}>다시 시도</Button>}>
          {error} 저장된 기억은 삭제되지 않았어요.
        </Empty>
      )
    }
    return room.conversation.connected ? <Loading /> : <Empty title="아직 연결되지 않았어요">연결되면 기억이 표시돼요.</Empty>
  }

  return (
    <section className="drawer column-body" aria-label="기억">
      {error && <Strip tone="error" actions={<Button kind="quiet" onClick={() => setError('')}>닫기</Button>}>{error}</Strip>}
      {!everything && (
        <div className="tabbar" role="tablist" aria-label="기억 분류" onKeyDown={onTabKey}>
          {boxes.map((entry) => (
            <button key={entry.id} type="button" role="tab" data-box={entry.id} aria-selected={entry.id === selected.id}
              tabIndex={entry.id === selected.id ? 0 : -1} onClick={() => setBox(entry.id)}>{entry.label} <span>{entry.memories.length}</span></button>
          ))}
        </div>
      )}
      <div className="drawer-tools">
        <span className="find">
          <Icon name="search" size={16} />
          <input type="search" value={query} placeholder="기억 검색" aria-label="기억 검색" onChange={(event) => setQuery(event.target.value)} />
        </span>
        <Button icon="plus" aria-expanded={writing !== null} onClick={() => setWriting(writing === null ? '' : null)}>기억 추가</Button>
      </div>
      {writing !== null && (
        <form className="write" onSubmit={(event) => { event.preventDefault(); void write() }}>
          <input value={writing} maxLength={500} autoFocus placeholder={'기억할 내용'} aria-label="추가할 기억"
            onChange={(event) => setWriting(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setWriting(null) }} />
          <Select label="기억 종류" value={kind} options={WRITABLE.map((value) => ({ value, label: KINDS[value]! }))} onChange={setKind} />
          <Button type="submit" kind="primary" disabled={!writing.trim()}>추가</Button>
        </form>
      )}
      {focusSeq !== null && (
        <p className="drawer-note">이 메시지와 관련된 기억 <Button onClick={onClearFocus}>전체 보기</Button></p>
      )}
      {undo && (
        <p className="drawer-note" role="status">수정했어요. <Button onClick={() => void correct(undo.id, undo.text, null)}>실행 취소</Button></p>
      )}
      {shown.length === 0 && (
        focusSeq !== null ? <Empty title="관련 기억이 없어요" />
          : query.trim() ? <Empty title="검색 결과가 없어요">다른 검색어를 입력해 보세요.</Empty>
            : <Empty title={current.length === 0 ? '저장된 기억이 없어요' : '이 분류에 저장된 기억이 없어요'}>
              {current.length === 0 ? '대화를 나누면 자동으로 저장돼요. 직접 추가할 수도 있어요.' : ''}</Empty>
      )}
      <ul className="memories">
        {shown.map((memory) => (
          <li key={memory.id}>
            {editing?.id === memory.id ? (
              <form className="write" onSubmit={(event) => { event.preventDefault(); void correct(memory.id, editing.text, memory.text) }}>
                <input value={editing.text} maxLength={500} autoFocus aria-label="기억 수정"
                  onChange={(event) => setEditing({ id: memory.id, text: event.target.value })}
                  onKeyDown={(event) => { if (event.key === 'Escape') setEditing(null) }} />
                <Button kind="quiet" onClick={() => setEditing(null)}>취소</Button>
                <Button type="submit" kind="primary" disabled={!editing.text.trim()}>저장</Button>
              </form>
            ) : (
              <>
                <div>
                  <p>{memory.text}</p>
                  <small>
                    {memory.evidence === 'char_self' ? '캐릭터 정보'
                      : `${KINDS[kindOf(memory)] ?? '기억'}${isWritten(memory) ? ' · 직접 추가' : ''}`}
                    {everything && memory.status === 'archived' && ' · 보관함'}
                    {memory.source_seqs.length > 0 && (
                      <> · <button type="button" aria-label="관련 메시지로 이동" onClick={() => onSource(Math.min(...memory.source_seqs))}>
                        관련 메시지 {memory.source_seqs.length}개</button></>
                    )}
                  </small>
                </div>
                <IconButton icon="ellipsis" label="더 보기" aria-label={`${memory.text} 더 보기`} aria-haspopup="menu"
                  aria-expanded={menu?.memory.id === memory.id} onClick={(event) => setMenu({ memory, at: below(event.currentTarget) })} />
              </>
            )}
          </li>
        ))}
      </ul>
      {menu && (
        <Menu at={menu.at} onClose={() => setMenu(null)} items={[
          ...(menu.memory.evidence === 'char_self' ? []
            : [{ label: '수정', icon: 'pencil', onSelect: () => setEditing({ id: menu.memory.id, text: menu.memory.text }) } as const]),
          menu.memory.status === 'archived'
            ? { label: '복원', icon: 'archive-restore', onSelect: () => void toggle(menu.memory) }
            : { label: '보관', icon: 'archive', onSelect: () => void toggle(menu.memory) },
          null,
          { label: '삭제…', icon: 'trash-2', danger: true, onSelect: () => void askRemove(menu.memory) },
        ]} />
      )}
      {removing && (
        <Confirm title="기억을 삭제할까요?" confirm="삭제" onCancel={() => setRemoving(null)} onConfirm={() => void remove()}>
          <p>“{removing.memory.text}” 기억이 삭제되고 복구할 수 없어요.</p>
          {removing.memory.source_seqs.length > 0 && (
            <label className="check">
              <input type="checkbox" checked={redactSources} onChange={(event) => setRedactSources(event.target.checked)} />
              관련 메시지 {removing.preview.source_seqs.length}개와 이어진 답장 {removing.preview.derived_reply_seqs.length}개의 내용도 삭제
            </label>
          )}
          {removing.preview.sibling_memory_ids.length > 0 && (
            <p>같은 메시지와 관련된 다른 기억이 {removing.preview.sibling_memory_ids.length}개 있어요.</p>
          )}
        </Confirm>
      )}
    </section>
  )
}
