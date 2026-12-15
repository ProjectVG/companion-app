/** 임계 감쇠 스프링. response는 목표의 약 90%에 닿는 시간(초). 순간이동이 없다. */
export class Spring {
  private velocity = 0

  constructor(public value = 0, private readonly response = 0.25) {}

  step(target: number, dt: number): number {
    const omega = 3.9 / this.response
    const offset = this.value - target
    const decay = Math.exp(-omega * dt)
    const temp = (this.velocity + omega * offset) * dt
    this.velocity = (this.velocity - omega * temp) * decay
    this.value = target + (offset + temp) * decay
    return this.value
  }
}
