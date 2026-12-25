/** 화면에 쓰는 두 이름. 창의 뿌리에서 상태 값을 넣고, 아래에서는 useNames()로 읽는다. */
import { createContext, useContext } from 'react'

export interface Names {
  /** 캐릭터 이름 */
  character: string
  /** 앱 이름 */
  app: string
  /** 사진이 없을 때의 색(shared/rooms toneOf). */
  tone?: number
}

export const NamesContext = createContext<Names>({ character: '', app: '' })
export const useNames = (): Names => useContext(NamesContext)
