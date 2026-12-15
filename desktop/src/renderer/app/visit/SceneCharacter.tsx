/**
 * 장면에 서 있는 서하. 팩에 Live2D 모델이 있으면 아바타 문서(avatar/avatar.html)를 틀로 넣고,
 * 뜨기 전이나 뜨지 못했을 때, 모델이 없을 때는 정지 그림(얼굴 또는 단순한 자리 표시)을 보인다.
 */
import { useState } from 'react'
import type { AvatarModel } from '../../../shared/avatar'
import type { Presence } from '../../../shared/engine-types'
import type { Scene } from '../../../shared/visit'
import { AvatarFrame } from '../../character/AvatarFrame'
import { moodKey } from '../../character/parts'

export function SceneCharacter({ scene, outfit, asleep, speaking, label, faceUrl, avatar, presence }: {
  scene: Scene
  outfit: string
  asleep: boolean
  speaking: boolean
  label: string
  faceUrl: string | null
  avatar: AvatarModel | null
  presence: Presence | null
}) {
  const [live, setLive] = useState(false)
  const [x, y] = scene.character.anchor
  return (
    <div className="character" data-testid="scene-character" data-outfit={outfit} data-asleep={asleep}
      data-speaking={speaking} data-live={live} role="img" aria-label={`서하, ${label}`}
      style={{ left: `${x * 100}%`, bottom: `${(1 - y) * 100}%`, height: `${scene.character.scale * 100}%` }}>
      {!live && (
        <div className="figure">
          {faceUrl ? <img src={faceUrl} alt="" /> : <div className="head" aria-hidden="true" />}
          <div className="torso" aria-hidden="true" />
        </div>
      )}
      {avatar && (
        <AvatarFrame key={avatar.modelUrl} model={avatar} onReady={setLive}
          state={{ activity: asleep ? 'sleep' : presence?.activity ?? 'day_off', mood: moodKey(presence?.mood),
            together: 'idle', outfit, props: presence?.props ?? [] }}
          speech={{ speaking, listening: false, thinking: false }} />
      )}
      {asleep && <span className="sleeping" aria-hidden="true">z z</span>}
    </div>
  )
}
