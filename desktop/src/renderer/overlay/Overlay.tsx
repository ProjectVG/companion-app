import { useEffect, useRef, useState } from 'react'
import { loadCubismCore } from './core'

export function Overlay() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let stop = () => {}
    let cancelled = false
    void (async () => {
      const result = await window.companion.overlay!.config()
      if (cancelled) return
      if (!result.ok || !result.data.modelUrl) return setNotice('시험 모델이 설정되지 않았어요.')
      try {
        await loadCubismCore()
        const { startStage } = await import('./stage')
        stop = await startStage(canvas.current!, result.data.modelUrl)
      } catch (error) {
        console.error('overlay_stage_failed', error)
        setNotice('캐릭터를 불러오지 못했어요.')
      }
    })()
    return () => {
      cancelled = true
      stop()
    }
  }, [])

  return (
    <>
      <canvas ref={canvas} />
      {notice && <p>{notice}</p>}
    </>
  )
}
