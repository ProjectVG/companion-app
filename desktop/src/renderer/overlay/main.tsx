/** 같이 있기 창. R0는 시험 모델 로드와 alpha 클릭 통과만 확인한다(연출은 R3). */
import { createRoot } from 'react-dom/client'
import { Overlay } from './Overlay'
import '../shared/fonts.css'
import '../shared/tokens.css'
import './overlay.css'

// Live2D는 캔버스와 WebGL 자원을 직접 들고 있어 StrictMode의 이중 실행을 쓰지 않는다.
createRoot(document.getElementById('root')!).render(<Overlay />)
