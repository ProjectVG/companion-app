/** 정보: 버전, AI 모델 안내, 데이터 폴더, 진단 내보내기, 라이선스. */
import { useState } from 'react'
import { useNames } from '../../shared/names'
import { ask } from './api'

export const aiNotice = (name: string, feed: boolean): string => `${name}의 말은 AI 모델이 만들어요. ${name}의 ${feed ? 'SNS와 사진은' : '사진은'} 이 앱 안에서만 보여요.`

export function InfoTab({ version, feed, onError }: { version: string; feed: boolean; onError: (message: string) => void }) {
  const [status, setStatus] = useState('')
  const { character } = useNames()
  return (
    <section aria-label="정보">
      <div className="row">
        <span>버전 {version}</span>
        <button type="button" onClick={() => void ask({ op: 'releases.open' }, onError)}>새 버전 확인</button>
      </div>
      <p>이 앱은 AI 모델로 {character}의 말을 만들어요. {aiNotice(character, feed)}</p>
      <div className="row">
        <button type="button" onClick={() => void ask({ op: 'folder.open' }, onError)}>데이터 폴더 열기</button>
        <button type="button" onClick={() => void ask({ op: 'diagnostics.export' }, onError)
          .then((result) => result?.data && setStatus('내보냈어요.'))}>진단 내보내기</button>
        <span role="status">{status}</span>
      </div>
      <p className="note">진단 파일에는 로그, 설정, 버전과 사용량 요약만 들어가요. 대화와 API 키는 넣지 않아요.</p>
      <h2>라이선스</h2>
      <p className="note">Electron, React, PixiJS, zod, koffi, TanStack Virtual (MIT) · Pretendard 글꼴 (OFL 1.1) · bge-m3, bge-reranker-v2-m3 (MIT, Apache-2.0)</p>
    </section>
  )
}
