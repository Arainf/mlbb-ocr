/** Rolling frame-rate and latency (median / p99) tracker over the last N frames. */
export class RollingFrameStats {
  private readonly maxSamples: number;
  private readonly durations: number[] = [];
  private readonly timestamps: number[] = [];

  constructor(maxSamples = 300) {
    this.maxSamples = maxSamples;
  }

  record(durationMs: number, nowMs: number): void {
    this.durations.push(durationMs);
    if (this.durations.length > this.maxSamples) {
      this.durations.shift();
    }
    this.timestamps.push(nowMs);
    // Keep roughly 2 seconds of timestamps for responsive FPS calculation.
    const cutoff = nowMs - 2000;
    while (this.timestamps.length > 2 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
  }

  get fps(): number {
    if (this.timestamps.length < 2) return 0;
    const spanMs = this.timestamps[this.timestamps.length - 1] - this.timestamps[0];
    if (spanMs <= 0) return 0;
    return ((this.timestamps.length - 1) * 1000) / spanMs;
  }

  get medianMs(): number {
    return percentile(this.durations, 0.5);
  }

  get p99Ms(): number {
    return percentile(this.durations, 0.99);
  }

  reset(): void {
    this.durations.length = 0;
    this.timestamps.length = 0;
  }
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}
