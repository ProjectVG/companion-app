/**
 * 캐릭터 팩에서 앱이 읽는 부분(character-pack.md 3절). 규칙은 engine의 world/photos.py와 같고,
 * 두 시험이 같은 예제 팩을 넣는다.
 */
import { z } from 'zod'

const words = <T extends z.ZodTypeAny>(item: T) => z.array(item)

export const packSchema = z.object({ format: z.literal(1), character_id: z.string().min(1) })

export const photosSchema = z.array(z.object({
  id: z.string().min(1),
  /** photos/ 바로 아래의 파일 이름. */
  file: z.string().regex(/^[^/\\:]+$/).refine((name) => !name.includes('..')),
  tags: words(z.string().min(1)).min(1),
  season: words(z.enum(['spring', 'summer', 'autumn', 'winter', 'all'])).optional(),
  time: words(z.enum(['morning', 'noon', 'afternoon', 'evening', 'night', 'any'])).optional(),
  weather: words(z.enum(['clear', 'cloudy', 'rain', 'snow', 'any'])).optional(),
  desc: z.string().min(1).max(80),
})).refine((items) => new Set(items.map((item) => item.id)).size === items.length)
