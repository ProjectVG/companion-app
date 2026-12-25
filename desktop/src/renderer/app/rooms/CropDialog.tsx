/** 고른 이미지를 정사각형으로 자른다: 끌거나 화살표 키로 옮기고 슬라이더로 확대한다. */
import { useEffect, useRef, useState } from 'react'
import { cropRect, PORTRAIT_SIZE, ZOOM_MAX, type Crop } from '../../../shared/portrait'
import { Confirm } from '../../shared/ui/Confirm'

const VIEW = 280
const STEP = 0.02

export function CropDialog({ src, onCancel, onSave, onError }: {
  src: string
  onCancel: () => void
  onSave: (bytes: Uint8Array) => void
  onError: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [crop, setCrop] = useState<Crop>({ zoom: 1, x: 0.5, y: 0.5 })
  const drag = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const loading = new Image()
    loading.src = src
    let live = true
    loading.decode().then(() => live && setImage(loading), () => live && onError())
    return () => { live = false }
  }, [src]) // eslint-disable-line react-hooks/exhaustive-deps -- 이미지가 바뀔 때만 다시 읽는다.

  useEffect(() => {
    if (image) draw(canvas.current!, image, crop)
  }, [image, crop])

  /** 화면에서 옮긴 거리(px)만큼 자를 자리를 옮긴다. 그림을 끄는 쪽과 자리는 반대다. */
  function move(dx: number, dy: number) {
    if (!image) return
    setCrop((now) => {
      const { left, top, side } = cropRect(image.naturalWidth, image.naturalHeight, now)
      const scale = side / VIEW
      return { ...now, x: (left - dx * scale + side / 2) / image.naturalWidth, y: (top - dy * scale + side / 2) / image.naturalHeight }
    })
  }

  function save() {
    const output = document.createElement('canvas')
    output.width = output.height = PORTRAIT_SIZE
    draw(output, image!, crop)
    output.toBlob((blob) => {
      if (!blob) return onError()
      void blob.arrayBuffer().then((buffer) => onSave(new Uint8Array(buffer)))
    }, 'image/jpeg', 0.92)
  }

  return (
    <Confirm title="이미지 자르기" confirm="저장" kind="primary" disabled={!image} onCancel={onCancel} onConfirm={save}>
      <canvas ref={canvas} className="crop" width={VIEW} height={VIEW} tabIndex={0} role="img"
        aria-label="자를 자리. 끌거나 화살표 키로 옮겨요."
        onPointerDown={(event) => { drag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={(event) => {
          if (!drag.current) return
          move(event.clientX - drag.current.x, event.clientY - drag.current.y)
          drag.current = { x: event.clientX, y: event.clientY }
        }}
        onPointerUp={() => { drag.current = null }}
        onPointerCancel={() => { drag.current = null }}
        onKeyDown={(event) => {
          const by = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key]
          if (!by) return
          event.preventDefault()
          // 화살표는 자를 자리를 그 방향으로 옮긴다.
          move(by[0]! * VIEW * STEP, by[1]! * VIEW * STEP)
        }} />
      <label className="crop-zoom">
        <span>확대</span>
        <input type="range" min={1} max={ZOOM_MAX} step={0.01} value={crop.zoom}
          onChange={(event) => setCrop((now) => ({ ...now, zoom: Number(event.target.value) }))} />
      </label>
    </Confirm>
  )
}

function draw(target: HTMLCanvasElement, image: HTMLImageElement, crop: Crop): void {
  const { left, top, side } = cropRect(image.naturalWidth, image.naturalHeight, crop)
  const context = target.getContext('2d')!
  // 투명한 부분은 흰색이 된다(JPEG로 저장한다).
  context.fillStyle = '#fff'
  context.fillRect(0, 0, target.width, target.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, left, top, side, side, 0, 0, target.width, target.height)
}
