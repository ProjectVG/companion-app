/**
 * 장면에 서 있는 서하의 자리. 지금은 팩의 정지 얼굴, 없으면 단순한 그림이다.
 * Live2D(R3의 AvatarRenderer)로 바꿀 때는 이 컴포넌트 안만 바꾼다(같은 속성: 옷, 자세, 말하는 중).
 * 지금 못 하는 이유: 앱 창의 CSP는 wasm과 fetch를 막고(csp.ts, 오버레이 창만 허용),
 * overlay/stage.ts는 창 전체 크기와 클릭 통과에 묶여 있다. 둘을 정한 뒤에 연결한다.
 */
import type { Scene } from '../../../shared/visit'

export function SceneCharacter({ scene, outfit, asleep, speaking, label, faceUrl }: {
  scene: Scene
  outfit: string
  asleep: boolean
  speaking: boolean
  label: string
  faceUrl: string | null
}) {
  const [x, y] = scene.character.anchor
  return (
    <div className="character" data-testid="scene-character" data-outfit={outfit} data-asleep={asleep}
      data-speaking={speaking} role="img" aria-label={`서하, ${label}`}
      style={{ left: `${x * 100}%`, bottom: `${(1 - y) * 100}%`, height: `${scene.character.scale * 100}%` }}>
      <div className="figure">
        {faceUrl ? <img src={faceUrl} alt="" /> : <div className="head" aria-hidden="true" />}
        <div className="torso" aria-hidden="true" />
      </div>
      {asleep && <span className="sleeping" aria-hidden="true">z z</span>}
    </div>
  )
}
