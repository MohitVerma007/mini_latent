export class InflightLimiter {
  private active = 0;

  constructor(readonly max: number) {
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new RangeError('max in-flight requests must be a positive integer');
    }
  }

  get current(): number {
    return this.active;
  }

  tryAcquire(): boolean {
    if (this.active >= this.max) return false;
    this.active++;
    return true;
  }

  release(): void {
    if (this.active === 0) throw new Error('No in-flight slot to release');
    this.active--;
  }
}
