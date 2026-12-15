/**
 * 밤 늦게 서하가 먼저 통화를 마무리한다(screens.md 3절). "끊을까?" 하고 답할 틈을 둔다.
 * DOM에 기대지 않는다. 시각은 밖에서 준다.
 */
export const CLOSING_ASK = '나 이제 좀 졸려… 이제 자자. 끊을까?'
export const CLOSING_BYE = '응, 잘 자.'

/** 늦은 시간에도 이만큼은 이야기한 뒤에 꺼낸다. */
const AFTER_MS = 3 * 60_000
/** 답을 기다리는 시간. */
const WAIT_MS = 12_000
/** 더 이야기하자고 하면 이만큼 뒤에 다시 묻는다. */
const AGAIN_MS = 10 * 60_000

/** 짧게 그러자고 하는 말. */
const AGREE = /^(응+|어+|그래|그러자|알았어|알겠어|끊자|끊어|자자|잘 ?자|ㅇㅇ)([ ,.!~]*(응|그래|잘 ?자|끊자|자자|너도))*[ .!~]*$/

export class Closing {
  private asked: number | null = null
  private nextAt = AFTER_MS
  private over = false

  /** 물었거나 끝인사를 한 뒤. "듣고 있어?"를 겹쳐 하지 않는다. */
  get active(): boolean {
    return this.over || this.asked !== null
  }

  /**
   * 1초마다. late는 서하의 잘 시간, quiet는 아무도 말하지 않는 때다.
   * 'ask'면 CLOSING_ASK를 말하고, 'bye'면 CLOSING_BYE를 말한 뒤 끊는다.
   */
  tick(now: number, elapsed: number, late: boolean, quiet: boolean): 'ask' | 'bye' | null {
    if (this.over || !quiet) {
      // 상대가 말하는 동안에는 기다리는 시간을 세지 않는다.
      if (this.asked !== null) this.asked = now
      return null
    }
    if (this.asked !== null) {
      if (now - this.asked < WAIT_MS) return null
      this.over = true
      return 'bye'
    }
    if (!late || elapsed < this.nextAt) return null
    this.asked = now
    return 'ask'
  }

  /** 받아 적은 말. 'bye'면 그 말은 보내지 않고 끝인사를 한다. */
  heard(text: string, elapsed: number): 'bye' | 'pass' {
    if (this.asked === null || this.over) return 'pass'
    this.asked = null
    if (AGREE.test(text.trim())) {
      this.over = true
      return 'bye'
    }
    this.nextAt = elapsed + AGAIN_MS
    return 'pass'
  }
}
