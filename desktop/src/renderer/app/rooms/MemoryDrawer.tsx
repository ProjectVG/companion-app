/** 기억 서랍(characters.md 3.2): 칸, 검색, 고치기·보관·지우기, 근거 말로 가기, 직접 적기. */
import { useState } from 'react'
import type { DeletePreview, Memory, MemoryKind } from '../../../shared/ipc'
import type { Room } from '../../../shared/rooms'
import { Confirm } from '../../shared/ui/Confirm'
import { ask, useLoaded } from '../study/api'
import { drawers, isWritten, kindOf } from './drawers'

const KINDS: Record<string, string> = {
  fact: '사실', preference: '취향', episode: '있었던 일', event: '일정', relationship: '관계',
  promise: '약속', instruction: '부탁', roleplay: '역할놀이',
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
  const [query, setQuery] = useState('')
  const [box, setBox] = useState('about')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [undo, setUndo] = useState<{ id: string; text: string } | null>(null)
  const [removing, setRemoving] = useState<{ memory: Memory; preview: DeletePreview } | null>(null)
  const [redactSources, setRedactSources] = useState(false)
  const [writing, setWriting] = useState('')
  const [kind, setKind] = useState<MemoryKind>('fact')

  const current = (data ?? []).filter((memory) => memory.status !== 'superseded' && !memory.superseded)
  const found = current.filter((memory) => (focusSeq === null || memory.source_seqs.includes(focusSeq))
    && memory.text.toLowerCase().includes(query.trim().toLowerCase()))
  const boxes = drawers(found, room.name)
  // 찾는 중이거나 한 말의 기억만 볼 때는 칸을 가리지 않는다.
  const everything = focusSeq !== null || query.trim() !== ''
  const selected = boxes.find((entry) => entry.id === box) ?? boxes[0]!
  const shown = everything ? found : selected.memories

  async function correct(id: string, text: string, previous: string | null) {
    const result = await ask({ op: 'memory.correct', roomId, memoryId: id, text }, setError)
    if (!result) return
    setEditing(null)
    setUndo(previous === null ? null : { id: result.data.id, text: previous })
    await reload()
  }

  async function write() {
    if (!writing.trim()) return
    if (!(await ask({ op: 'memory.add', roomId, text: writing.trim(), kind }, setError))) return
    setWriting('')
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

  return (
    <section className="drawer" aria-label="기억 서랍">
      {error && <p className="banner error" role="alert">{error}</p>}
      <input type="search" value={query} placeholder="기억 찾기" aria-label="기억 찾기"
        onChange={(event) => setQuery(event.target.value)} />
      {!everything && (
        <div className="boxes" role="tablist" aria-label="서랍 칸">
          {boxes.map((entry) => (
            <button key={entry.id} type="button" role="tab" className="quiet" aria-selected={entry.id === selected.id}
              onClick={() => setBox(entry.id)}>{entry.label} <span>{entry.memories.length}</span></button>
          ))}
        </div>
      )}
      <form className="write" onSubmit={(event) => { event.preventDefault(); void write() }}>
        <select aria-label="기억 종류" value={kind} onChange={(event) => setKind(event.target.value as MemoryKind)}>
          {WRITABLE.map((value) => <option key={value} value={value}>{KINDS[value]}</option>)}
        </select>
        <input value={writing} maxLength={500} placeholder={`${room.name}에게 알려 둘 것 직접 적기`} aria-label="직접 적어 넣기"
          onChange={(event) => setWriting(event.target.value)} />
        <button type="submit" disabled={!writing.trim()}>적기</button>
      </form>
      {focusSeq !== null && (
        <p className="note">
          이 말에서 생긴 기억만 보고 있어요. <button type="button" onClick={onClearFocus}>모두 보기</button>
        </p>
      )}
      {undo && (
        <p className="note" role="status">
          고쳤어요. <button type="button" onClick={() => void correct(undo.id, undo.text, null)}>되돌리기</button>
        </p>
      )}
      {data && shown.length === 0 && (
        <p className="note">{focusSeq !== null ? '이 말에서 생긴 기억은 없어요.' : query.trim() ? '찾는 기억이 없어요.' : '아직 기억이 없어요.'}</p>
      )}
      <ul className="list">
        {shown.map((memory) => (
          <li key={memory.id} className={memory.status === 'archived' ? 'archived' : ''}>
            {editing?.id === memory.id ? (
              <form onSubmit={(event) => { event.preventDefault(); void correct(memory.id, editing.text, memory.text) }}>
                <input value={editing.text} maxLength={500} autoFocus aria-label="기억 고치기"
                  onChange={(event) => setEditing({ id: memory.id, text: event.target.value })} />
                <button type="submit" className="primary" disabled={!editing.text.trim()}>저장</button>
                <button type="button" onClick={() => setEditing(null)}>그만두기</button>
              </form>
            ) : (
              <>
                <span className="text">{memory.text}</span>
                <span className="meta">
                  {memory.evidence === 'char_self' ? `${room.name} 자신에 대한 기억 · 이건 ${room.name}의 하루예요`
                    : `${KINDS[kindOf(memory)] ?? '기억'} · ${isWritten(memory) ? '직접 적음' : `근거 말 ${memory.source_seqs.length}개`} · 둘이서`}
                  {memory.status === 'archived' && ' · 보관함'}
                </span>
                <span className="actions">
                  {memory.source_seqs.length > 0 && (
                    <button type="button" className="quiet" onClick={() => onSource(Math.min(...memory.source_seqs))}>근거 말로</button>
                  )}
                  {memory.evidence !== 'char_self' && (
                    <button type="button" className="quiet" onClick={() => setEditing({ id: memory.id, text: memory.text })}>고치기</button>
                  )}
                  <button type="button" className="quiet" onClick={() => void toggle(memory)}>
                    {memory.status === 'archived' ? '되살리기' : '보관하기'}
                  </button>
                  <button type="button" className="quiet" onClick={() => void askRemove(memory)}>지우기</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      {removing && (
        <Confirm title="이 기억을 지울까요?" confirm="지우기" onCancel={() => setRemoving(null)} onConfirm={() => void remove()}>
          <p>“{removing.memory.text}”를 지워요. 되돌릴 수 없어요.</p>
          {removing.memory.source_seqs.length > 0 && (
            <label className="check">
              <input type="checkbox" checked={redactSources} onChange={(event) => setRedactSources(event.target.checked)} />
              근거가 된 말 {removing.preview.source_seqs.length}개와 거기서 이어진 답 {removing.preview.derived_reply_seqs.length}개의 내용도 지우기
            </label>
          )}
          {removing.preview.sibling_memory_ids.length > 0 && (
            <p>같은 말에서 생긴 다른 기억이 {removing.preview.sibling_memory_ids.length}개 있어요.</p>
          )}
        </Confirm>
      )}
    </section>
  )
}
