import { describe, expect, it } from 'vitest'
import { DEFAULT_FEATURES, readFeatures } from '../../src/shared/features'
import { engineLaunch } from '../../src/main/supervisor/engine'

const paths = { python: 'py', source: 's', dataDir: 'd' }
const args = (features?: typeof DEFAULT_FEATURES) => engineLaunch(paths, { kind: 'echo' }, '1', null, features).args

describe('기능 플래그', () => {
  it('기본은 대화만 켠다', () => {
    expect(DEFAULT_FEATURES).toEqual({ feed: false, visit: false, together: false, video: false })
    expect(readFeatures(undefined)).toEqual(DEFAULT_FEATURES)
    expect(readFeatures(' ')).toEqual(DEFAULT_FEATURES)
  })

  it('이름을 적은 것만 켠다. all은 모두, 모르는 이름은 무시한다', () => {
    expect(readFeatures('feed, visit')).toEqual({ feed: true, visit: true, together: false, video: false })
    expect(readFeatures('all')).toEqual({ feed: true, visit: true, together: true, video: true })
    expect(readFeatures('fed')).toEqual({ feed: false, visit: false, together: false, video: false })
  })

  it('감춘 피드와 영상은 엔진에도 끄라고 알린다', () => {
    expect(args().slice(-3)).toEqual(['--disable', 'feed', 'video'])
    expect(args(readFeatures('feed')).slice(-2)).toEqual(['--disable', 'video'])
    expect(args(readFeatures('all'))).not.toContain('--disable')
  })
})
