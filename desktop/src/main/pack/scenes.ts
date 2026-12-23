/**
 * 팩의 장면(character-pack.md 3절)을 읽어 화면이 쓸 모양으로 바꾼다. 팩은 읽기만 한다.
 * 검증 규칙은 engine/src/companion_engine/world/scene_pack.py와 같고, 두 시험이 같은 예제 팩을 넣는다.
 * 잘못된 장면은 그 장소만 빠진다(팩 형식 4절).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { fillName } from '../../shared/names'
import type { CatSprite, Light, Place, Scene, Scenes } from '../../shared/visit'
import { packUrl, resolvePackFile } from './path'

const PLACES: Place[] = ['shop', 'home']
const LIGHTS: Light[] = ['day', 'late', 'evening', 'night']

const ratio = z.number().min(0).max(1)
const file = z.string().min(1).max(200)
const layerSet = z.object({ back: file, mid: file, front: file })
const sceneSchema = z.object({
  place: z.enum(['shop', 'home']),
  name: z.string().min(1).max(40),
  backgrounds: z.object({ day: file, late: file, evening: file, night: file }).partial(),
  size: z.tuple([z.int().positive(), z.int().positive()]),
  character: z.object({ anchor: z.tuple([ratio, ratio]), scale: z.number().positive().max(2) }),
  objects: z.array(z.object({
    id: z.string().min(1).max(60),
    name: z.string().min(1).max(40),
    rect: z.tuple([ratio, ratio, ratio, ratio]),
    image: file.optional(),
    actor: z.literal('cat').optional(),
    sprite: z.object({
      image: file,
      frame: z.tuple([z.int().positive(), z.int().positive()]),
      rows: z.record(z.string(), z.object({ row: z.int().min(0), frames: z.int().positive().max(32), fps: z.number().positive().max(30) })),
      spots: z.array(z.tuple([ratio, ratio, ratio, ratio])).min(1).max(8),
    }).optional(),
    verbs: z.array(z.enum(['look', 'pet'])).min(1),
    desc: z.string().min(1).max(80),
  })),
  ambient: z.object({ rain_overlay: z.boolean(), window: z.tuple([ratio, ratio, ratio, ratio]).nullable() }).partial().optional(),
  outside: z.object({ day: file, late: file, evening: file, night: file }).partial().optional(),
  layers: z.object({ day: layerSet, late: layerSet, evening: layerSet, night: layerSet }).partial().optional(),
})

const packSchema = z.object({ format: z.literal(1), character_id: z.string() })

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''))
}

export function loadScenes(packDir: string | null, characterId = 'default', warn: (detail: string) => void = () => {},
  characterName?: string): Scenes {
  const empty: Scenes = { scenes: [], faces: {} }
  if (!packDir) return empty
  try {
    if (packSchema.parse(read(join(packDir, 'pack.json'))).character_id !== characterId) {
      warn('pack_invalid:character_mismatch')
      return empty
    }
  } catch {
    warn('pack_invalid:pack.json')
    return empty
  }
  const scenes: Scene[] = []
  for (const place of PLACES) {
    if (!existsSync(join(packDir, 'scenes', place, 'scene.json'))) continue
    try {
      const scene = loadScene(packDir, place, (text) => characterName ? fillName(text, characterName) : text)
      if (scene) scenes.push(scene)
      else warn(`pack_invalid:file_missing:scenes/${place}`)
    } catch {
      warn(`pack_invalid:schema:scenes/${place}/scene.json`)
    }
  }
  return { scenes, faces: faces(packDir) }
}

/** 배경이 하나도 없거나 파일이 팩 밖이면 null. */
function loadScene(packDir: string, place: Place, fill: (text: string) => string): Scene | null {
  const data = sceneSchema.parse(read(join(packDir, 'scenes', place, 'scene.json')))
  if (data.place !== place || new Set(data.objects.map((o) => o.id)).size !== data.objects.length) {
    throw new Error('schema')
  }
  const url = (name: string): string | null => {
    const address = packUrl(`scenes/${place}/${name}`)
    const path = resolvePackFile(packDir, address)
    return path && existsSync(path) ? address : null
  }
  const backgrounds: Scene['backgrounds'] = {}
  for (const light of LIGHTS) {
    const name = data.backgrounds[light]
    const address = name ? url(name) : null
    if (address) backgrounds[light] = address
  }
  if (!Object.keys(backgrounds).length) return null
  // 층 그림은 셋이 다 있는 시간대만 쓴다. 하나라도 없으면 그 시간대는 한 장 배경으로 보인다.
  const layers: Scene['layers'] = {}
  for (const light of LIGHTS) {
    const set = data.layers?.[light]
    const back = set ? url(set.back) : null
    const mid = set ? url(set.mid) : null
    const front = set ? url(set.front) : null
    if (back && mid && front) layers[light] = { back, mid, front }
  }
  // 바깥 그림은 파일이 있는 시간대만 쓴다.
  const outside: Scene['outside'] = {}
  for (const light of LIGHTS) {
    const name = data.outside?.[light]
    const address = name ? url(name) : null
    if (address) outside[light] = address
  }
  return {
    place,
    name: fill(data.name),
    backgrounds,
    size: data.size,
    character: data.character,
    objects: data.objects.map((o) => ({
      id: o.id, name: fill(o.name), rect: o.rect, verbs: o.verbs, desc: fill(o.desc),
      image: o.image ? url(o.image) : null, actor: o.actor ?? null, sprite: sprite(o.sprite, url),
    })),
    rain: data.ambient?.rain_overlay ?? false,
    window: data.ambient?.window ?? null,
    layers,
    outside,
  }
}

/** 스프라이트 시트 파일이 없으면 null(화면이 도형 고양이로 돌아간다). 동작 네 가지가 다 있어야 쓴다. */
function sprite(data: z.infer<typeof sceneSchema>['objects'][number]['sprite'], url: (name: string) => string | null): CatSprite | null {
  if (!data) return null
  const image = url(data.image)
  if (!image || !['sleep', 'tail', 'sit', 'walk'].every((name) => data.rows[name])) return null
  return { image, frame: data.frame, rows: data.rows, spots: data.spots }
}

/** avatar/faces/{옷}-neutral.png. 없으면 화면이 자리 표시를 그린다. */
function faces(packDir: string): Record<string, string> {
  const dir = join(packDir, 'avatar', 'faces')
  if (!existsSync(dir)) return {}
  const found: Record<string, string> = {}
  for (const name of readdirSync(dir)) {
    const match = /^([a-z]+)-neutral\.png$/.exec(name)
    if (match) found[match[1]!] = packUrl(`avatar/faces/${name}`)
  }
  return found
}
