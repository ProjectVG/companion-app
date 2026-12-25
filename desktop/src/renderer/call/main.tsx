import { mount } from '../shared/mount'
import { Call } from './Call'
import '../shared/fonts.css'
import '../shared/tokens.css'
import '../shared/ui/ui.css'
import './key.css'
import './call.css'

document.documentElement.dataset.theme = 'dark' // 테마와 상관없이 어둡다.
mount(<Call />)
