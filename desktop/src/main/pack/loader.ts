/** 팩 폴더를 읽어 검증한다. 오류는 pack_invalid의 detail 모양(character-pack.md 5절)이다. 팩에 쓰지 않는다. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { z } from 'zod'
import { avatarMap, packJson, voiceJson, type AvatarMap, type VoiceJson } from '../../shared/pack-schema'
import { packUrl } from './path'

export interface LoadedPack {
  dir: string
  name: string
  version: string
  rights: string
  /** 모델이 없으면 null: 오버레이 대신 안내만 나온다. */
  modelUrl: string | null
  avatarMap: AvatarMap
  voice: (VoiceJson & { modelDir: string | null; refAudio: string | null }) | null
}

export type PackResult = { ok: true; pack: LoadedPack } | { ok: false; detail: string }

/** 엔진 캐릭터 id. 지금은 하나뿐이다. */
export const CHARACTER_ID = 'default'

export function loadPack(dir: string, options: { model?: string | null; characterId?: string } = {}): PackResult {
  try {
    if (!existsSync(join(dir, 'pack.json'))) {
      // 개발·실측: 팩 형식이 아닌 폴더에서 모델 파일 하나를 바로 지정한다.
      if (options.model) return { ok: true, pack: bare(dir, options.model) }
      return { ok: false, detail: 'missing_pack_json' }
    }
    const info = read(dir, 'pack.json', packJson)
    if (info.character_id !== (options.characterId ?? CHARACTER_ID)) return { ok: false, detail: 'character_mismatch' }
    const model = options.model ?? findModel(dir)
    const map = existsSync(join(dir, 'avatar', 'avatar-map.json'))
      ? read(dir, 'avatar/avatar-map.json', avatarMap) : avatarMap.parse({})
    let voice: LoadedPack['voice'] = null
    if (existsSync(join(dir, 'voice', 'voice.json'))) {
      const spec = read(dir, 'voice/voice.json', voiceJson)
      const inside = (path: string) => inPack(join(dir, 'voice'), dir, path)
      voice = { ...spec, modelDir: spec.model_dir ? inside(spec.model_dir) : null,
        refAudio: spec.ref_audio ? inside(spec.ref_audio) : null }
    }
    return { ok: true, pack: { dir, name: info.name, version: info.version, rights: info.rights?.summary ?? '',
      modelUrl: model ? packUrl(model) : null, avatarMap: map, voice } }
  } catch (error) {
    return { ok: false, detail: error instanceof PackError ? error.message : 'schema:unreadable' }
  }
}

class PackError extends Error {}

function bare(dir: string, model: string): LoadedPack {
  return { dir, name: '시험 모델', version: '0', rights: '', modelUrl: packUrl(model), avatarMap: avatarMap.parse({}),
    voice: null }
}

function read<T extends z.ZodType>(dir: string, file: string, schema: T): z.output<T> {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(join(dir, file), 'utf8').replace(/^﻿/, ''))
  } catch {
    throw new PackError(`schema:${file}:json`)
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new PackError(`schema:${file}:${parsed.error.issues[0]?.path.join('.') ?? ''}`)
  return parsed.data
}

/** 팩 밖을 가리키면 거부하고, 없는 파일도 알린다. */
function inPack(base: string, root: string, path: string): string {
  const target = resolve(base, path)
  const inside = relative(resolve(root), target)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new PackError('path_escape')
  if (!existsSync(target)) throw new PackError(`file_missing:${path}`)
  return target
}

/** avatar/model 아래(한 단계 더 들어가서도)의 첫 model3.json. 팩 기준 상대 경로. */
function findModel(dir: string): string | null {
  const base = join('avatar', 'model')
  if (!existsSync(join(dir, base))) return null
  const pending = [base]
  while (pending.length) {
    const folder = pending.shift()!
    const names = readdirSync(join(dir, folder)).sort()
    const found = names.find((name) => name.endsWith('.model3.json'))
    if (found) return `${folder}/${found}`.replaceAll('\\', '/')
    if (folder.split(/[/\\]/).length < 4) {
      pending.push(...names.map((name) => join(folder, name)).filter((path) => statSync(join(dir, path)).isDirectory()))
    }
  }
  return null
}
