import { Menu, nativeImage, Tray } from 'electron'
import type { WindowManager } from '../windows/manager'

/** 아이콘 자산이 생기기 전까지 쓰는 16×16 원(BGRA). */
function placeholderIcon() {
  const size = 16
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (Math.hypot(x - 7.5, y - 7.5) <= 7) pixels.set([0x5c, 0x7a, 0xd9, 0xff], (y * size + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

export function createTray(windows: WindowManager, quit: () => void): Tray {
  const tray = new Tray(placeholderIcon())
  tray.setToolTip('서하')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '서하 열기', click: () => windows.open('app') },
    { label: '같이 있기', click: () => windows.toggle('overlay') },
    { label: '통화 창(시험)', click: () => windows.toggle('call') },
    { label: '수신 창(시험)', click: () => windows.toggle('ringing') },
    { type: 'separator' },
    { label: '끝내기', click: quit },
  ]))
  tray.on('click', () => windows.open('app'))
  return tray
}
