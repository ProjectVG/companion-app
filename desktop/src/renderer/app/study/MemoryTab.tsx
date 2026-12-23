/** 기억: 목록, 정정과 되돌리기, 보관, 지우기 전에 범위 보이기(DESK-04·10). */
import { useState } from 'react'
import type { DeletePreview, Memory } from '../../../shared/ipc'
import { Confirm } from '../../shared/ui/Confirm'
import { useNames } from '../../shared/names'
import { ask, useLoaded } from './api'

const KINDS: Record<string, string> = {
  fact: '사실', preference: '취향', episode: '있었던 일', event: '일정', relationship: '관계',
  promise: '약속', instruction: '부탁', roleplay: '역할놀이',
}

export function MemoryTab({ epoch, focusSeq, onClearFocus, onError }: {
  epoch: string | null
  focusSeq: number | null
  onClearFocus: () => void
  onError: (message: string) => void
}) {
  const { data, reload } = useLoaded({ op: 'memory.list' }, epoch, onError)
  const { character } = useNames()
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [undo, setUndo] = useState<{ id: string; text: string } | null>(null)
  const [removing, setRemoving] = useState<{ memory: Memory; preview: DeletePreview } | null>(null)
  const [redactSources, setRedactSources] = useState(false)

  const current = (data ?? []).filter((memory) => memory.status !== 'superseded' && !memory.superseded)
  const shown = focusSeq === null ? current : current.filter((memory) => memory.source_seqs.includes(focusSeq))

  async function correct(id: string, text: string, previous: string | null) {
    const result = await ask({ op: 'memory.correct', memoryId: id, text }, onError)
    if (!result) return
    setEditing(null)
    setUndo(previous === null ? null : { id: result.data.id, text: previous })
    await reload()
  }

  async function toggle(memory: Memory) {
    const op = memory.status === 'archived' ? 'memory.restore' : 'memory.archive'
    if (await ask({ op, memoryId: memory.id }, onError)) await reload()
  }

  async function askRemove(memory: Memory) {
    const result = await ask({ op: 'memory.deletePreview', memoryId: memory.id }, onError)
    if (!result) return
    setRedactSources(false)
    setRemoving({ memory, preview: result.data })
  }

  async function remove() {
    const result = await ask({ op: 'memory.delete', memoryId: removing!.memory.id, redactSources }, onError)
    setRemoving(null)
    if (result) await reload()
  }

  return (
    <section aria-label="기억">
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
      {data && shown.length === 0 && <p className="note">{focusSeq === null ? '아직 기억이 없어요.' : '이 말에서 생긴 기억은 없어요.'}</p>}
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
                  {memory.evidence === 'char_self' ? `${character} 자신에 대한 기억 · 이건 ${character}의 하루예요`
                    : `${KINDS[memory.kind] ?? memory.kind} · 근거 말 ${memory.source_seqs.length}개`}
                  {memory.status === 'archived' && ' · 보관함'}
                </span>
                <span className="actions">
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
          <label className="check">
            <input type="checkbox" checked={redactSources} onChange={(event) => setRedactSources(event.target.checked)} />
            근거가 된 말 {removing.preview.source_seqs.length}개와 거기서 이어진 답 {removing.preview.derived_reply_seqs.length}개의 내용도 지우기
          </label>
          {removing.preview.sibling_memory_ids.length > 0 && (
            <p>같은 말에서 생긴 다른 기억이 {removing.preview.sibling_memory_ids.length}개 있어요.</p>
          )}
        </Confirm>
      )}
    </section>
  )
}
