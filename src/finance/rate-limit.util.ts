/**
 * A tiny sliding-window limiter for expensive or abusable lookups (like bank-account
 * resolution). In-memory, so it limits per server instance only; use a shared store
 * (Redis) when running several instances.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}

  /** true if this call is allowed (and counts it). */
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
