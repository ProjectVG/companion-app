/**
 * 전체 화면·발표 중인지 Windows에 묻는다(SHQueryUserNotificationState).
 * koffi로 shell32 함수 하나만 부른다. 못 부르면 늘 false다.
 */
import koffi from 'koffi'

/**
 * 알림을 미룰 상태: NOT_PRESENT(1, 자리 비움·화면 보호기), BUSY(2, 전체 화면 앱),
 * RUNNING_D3D_FULL_SCREEN(3), PRESENTATION_MODE(4), QUIET_TIME(6, Windows 조용한 시간).
 */
const FULLSCREEN_STATES = new Set([1, 2, 3, 4, 6])

export function fullscreenDetector(): () => boolean {
  if (process.platform !== 'win32') return () => false
  try {
    const query = koffi.load('shell32.dll').func('int __stdcall SHQueryUserNotificationState(_Out_ int *state)')
    return () => {
      const state = [0]
      return query(state) === 0 && FULLSCREEN_STATES.has(state[0]!)
    }
  } catch {
    return () => false
  }
}
