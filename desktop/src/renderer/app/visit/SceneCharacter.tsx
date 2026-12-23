/**
 * 장면에 서 있는 캐릭터. 팩에 Live2D 모델이 있으면 아바타 문서(avatar/avatar.html)를 틀로 넣고,
 * 모델이 없거나 뜨지 못했으면 아무것도 그리지 않는다(도형 대역을 세우지 않는다). 서하 자리는 비고,
 * 장면 그림 안의 물건(걸린 앞치마, 소파의 담요)이 '잠깐 자리를 비운' 느낌을 낸다.
 * 발밑 그림자도 모델이 떠 있을 때만 그린다.
 */
import { useState } from 'react'
import type { AvatarModel } from '../../../shared/avatar'
import type { Presence } from '../../../shared/engine-types'
import type { Scene } from '../../../shared/visit'
import { AvatarFrame } from '../../character/AvatarFrame'
import { moodKey } from '../../character/parts'
import { useNames } from '../../shared/names'

export function SceneCharacter({ scene, outfit, asleep, speaking, label, avatar, presence }: {
  scene: Scene
  outfit: string
  asleep: boolean
  speaking: boolean
  label: string
  avatar: AvatarModel | null
  presence: Presence | null
}) {
  const [live, setLive] = useState(false)
  const { character } = useNames()
  const [x, y] = scene.character.anchor
  const [width, height] = scene.size
  return (
    <>
    {live && (
      <div className="foot-shadow" aria-hidden="true"
        style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${((0.46 * scene.character.scale * height) / width) * 100}%` }} />
    )}
    <div className="character" data-testid="scene-character" data-outfit={outfit} data-asleep={asleep}
      data-speaking={speaking} data-live={live} role="img" aria-label={`${character}, ${label}`}
      style={{ left: `${x * 100}%`, bottom: `${(1 - y) * 100}%`, height: `${scene.character.scale * 100}%` }}>
      {avatar && (
        <AvatarFrame key={avatar.modelUrl} model={avatar} onReady={setLive}
          state={{ activity: asleep ? 'sleep' : presence?.activity ?? 'day_off', mood: moodKey(presence?.mood),
            together: 'idle', outfit, props: presence?.props ?? [] }}
          speech={{ speaking, listening: false, thinking: false }} />
      )}
    </div>
    </>
  )
}
