/**
 * 숨긴 창(--display hidden)은 프레임이 초당 1번만 나와 requestAnimationFrame을 기다리는 Playwright의 클릭·입력이
 * 한 번에 2초씩 걸린다. 프레임 구독을 걸면 보이는 창처럼 그린다. 앱을 띄운 직후에 부른다.
 */
export const keepFrames = (app) => app.evaluate(({ app: electronApp, BrowserWindow }) => {
  const watch = (win) => win.webContents.beginFrameSubscription(true, () => {})
  BrowserWindow.getAllWindows().forEach(watch)
  electronApp.on('browser-window-created', (_event, win) => watch(win))
})
