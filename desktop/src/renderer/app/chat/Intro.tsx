/** 대화 맨 위 안내(quality-bar M3): 캐릭터 프로필 카드. 말이 없으면 첫 인사 제안을 함께 둔다. */
import { Avatar } from '../../shared/ui/Avatar'
import { fillName, josa } from '../../../shared/names'
import { useNames } from '../../shared/names'

const longDate = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })

export function Intro({ profile, status, since, suggestions, onSuggest }: {
  profile: string | null
  status: string
  /** 가장 오래된 말의 시각. 없으면 아직 대화가 없다. */
  since: string | null
  suggestions: string[]
  onSuggest: (text: string) => void
}) {
  const { character } = useNames()
  return (
    <div className="intro" data-testid="intro">
      <Avatar src={profile} size={84} />
      <h2>{character}</h2>
      {status && <p className="status">{status}</p>}
      <p className="since">
        {since ? `${longDate.format(new Date(since))}부터 이야기하고 있어요` : `${josa(character, '과/와')} 나누는 첫 대화예요. 편하게 말을 걸어 보세요.`}
      </p>
      {!since && (
        <div className="suggest" role="group" aria-label="첫 인사 제안">
          {suggestions.map((text) => fillName(text, character)).map((text) => <button key={text} type="button" onClick={() => onSuggest(text)}>{text}</button>)}
        </div>
      )}
    </div>
  )
}
