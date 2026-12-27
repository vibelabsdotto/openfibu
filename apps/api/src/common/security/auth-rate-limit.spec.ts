import { AuthRateLimiter, PARALLEL_LOOKUPS } from './auth-rate-limit';

describe('login and lookup limits', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const times = (n: number, run: () => void) => {
    for (let i = 0; i < n; i++) run();
  };

  it('counts password attempts from their start, so guessing in parallel gains nothing', () => {
    const limiter = new AuthRateLimiter();
    times(10, () => limiter.reserve('auth:ip'));
    expect(() => limiter.reserve('auth:ip')).toThrow('rate_limited');
  });

  it('never clears failed attempts because another request succeeded', () => {
    const limiter = new AuthRateLimiter();
    times(9, () => limiter.reserve('auth:ip')(false));
    times(20, () => limiter.reserve('auth:ip')(true));
    limiter.reserve('auth:ip')(false);
    expect(() => limiter.reserve('auth:ip')).toThrow('rate_limited');
    jest.advanceTimersByTime(60_001);
    expect(() => limiter.reserve('auth:ip')).not.toThrow();
  });

  it('lets a signed-in person load many things at once', () => {
    const limiter = new AuthRateLimiter();
    const lookup = () =>
      limiter.reserve('session', { ipKey: 'ip', parallel: PARALLEL_LOOKUPS });
    const running = Array.from({ length: 50 }, lookup);
    running.forEach((done) => done(true));
    expect(limiter.size).toBe(0);
    times(10, () => lookup()(false));
    expect(lookup).toThrow('rate_limited');
  });

  it('stops many wrong tokens and too many lookups from one address', () => {
    const limiter = new AuthRateLimiter();
    const lookup = (key: string) =>
      limiter.reserve(key, { ipKey: 'ip', parallel: PARALLEL_LOOKUPS });
    for (let i = 0; i < 60; i++) lookup(`wrong-${i}`)(false);
    expect(() => lookup('another')).toThrow('rate_limited');

    const busy = new AuthRateLimiter();
    for (let i = 0; i < 60 + PARALLEL_LOOKUPS; i++)
      busy.reserve(`k${i}`, { ipKey: 'ip', parallel: PARALLEL_LOOKUPS });
    expect(() =>
      busy.reserve('one more', { ipKey: 'ip', parallel: PARALLEL_LOOKUPS }),
    ).toThrow('rate_limited');
  });

  it('refuses new clients at capacity and keeps the blocked ones', () => {
    const limiter = new AuthRateLimiter({ maxEntries: 2, maxFailures: 1 });
    limiter.reserve('a')(false);
    limiter.reserve('b')(false);
    expect(() => limiter.reserve('c')).toThrow('rate_limited');
    expect(() => limiter.reserve('a')).toThrow('rate_limited');
  });
});
