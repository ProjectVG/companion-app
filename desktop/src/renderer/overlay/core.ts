/** Cubism Core는 전역 스크립트다. easy-live2d는 import 시점에 전역을 읽으므로 먼저 올린다. */
export function loadCubismCore(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ('Live2DCubismCore' in window) return resolve()
    const script = document.createElement('script')
    script.src = new URL('../live2dcubismcore.min.js', location.href).toString()
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('cubism_core_missing'))
    document.head.append(script)
  })
}
