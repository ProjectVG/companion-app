// 모니터 목록을 JSON 한 줄로 내고 끝난다(시험 창을 둘 화면을 고르는 데 쓴다).
const { app, screen } = require('electron')
app.whenReady().then(() => {
  const primary = screen.getPrimaryDisplay().id
  process.stdout.write(`DISPLAYS ${JSON.stringify(screen.getAllDisplays().map((d) => ({
    id: d.id, primary: d.id === primary, scale: d.scaleFactor, bounds: d.bounds, workArea: d.workArea })))}\n`)
  app.quit()
})
