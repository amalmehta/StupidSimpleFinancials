// Background syncing.
//
// The app promises intermittent nudges, then only fetches when someone clicks
// a button with the page open. A scheduler closes that gap: it wakes up, syncs
// SimpleFIN if it is connected, and goes back to sleep — respecting the
// fact that aggregators refresh on their own schedule, so hammering them
// achieves nothing.

import { log } from './logger.js';

const MIN_INTERVAL_MINUTES = 60; // more often than this gains nothing

export class Scheduler {
  /**
   * @param {object} opts
   * @param {() => Promise<object>} opts.run   performs one sync
   * @param {() => boolean} opts.enabled       is syncing configured and wanted?
   * @param {number} opts.intervalMinutes
   * @param {() => Promise<object>} [opts.after]  optional follow-on work once
   *   a sync has succeeded, such as telling you what it found. Its failure is recorded
   *   but never turns a successful sync into a failed one, because the
   *   transactions did arrive and the next tick must still be attempted.
   */
  constructor({ run, enabled, after = null, intervalMinutes = 360, now = () => Date.now() }) {
    this.run = run;
    this.enabled = enabled;
    this.after = after;
    this.intervalMinutes = Math.max(MIN_INTERVAL_MINUTES, intervalMinutes);
    this.now = now;
    this.timer = null;
    this.lastRun = null;
    this.lastResult = null;
    this.running = false;
  }

  start() {
    this.stop();
    // Check often; act rarely. A laptop that was asleep for a day should sync
    // shortly after waking rather than at some arbitrary point hours later.
    this.timer = setInterval(() => this.tick(), 5 * 60_000);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  due() {
    if (!this.enabled()) return false;
    if (this.running) return false;
    // Explicitly null, not falsy: a lastRun of 0 is a real timestamp.
    if (this.lastRun === null) return true;
    return this.now() - this.lastRun >= this.intervalMinutes * 60_000;
  }

  async tick() {
    if (!this.due()) return null;
    this.running = true;
    const started = this.now();
    try {
      const result = await this.run();
      let followOn = null;
      if (this.after) {
        try {
          followOn = await this.after(result);
        } catch (err) {
          followOn = { ok: false, error: err.message };
        }
      }
      this.lastRun = this.now();
      this.lastResult = {
        ok: true,
        at: new Date(this.lastRun).toISOString(),
        ...result,
        ...(followOn ? { after: followOn } : {}),
      };
      log.info('scheduled sync finished', { added: result?.added ?? 0, ms: this.now() - started });
      return this.lastResult;
    } catch (err) {
      // A failed sync must not stop the next one from being attempted.
      this.lastRun = this.now();
      this.lastResult = { ok: false, at: new Date(this.lastRun).toISOString(), error: err.message };
      log.warn('scheduled sync failed', { error: err.message });
      return this.lastResult;
    } finally {
      this.running = false;
    }
  }

  status() {
    return {
      enabled: this.enabled(),
      intervalMinutes: this.intervalMinutes,
      lastRun: this.lastRun ? new Date(this.lastRun).toISOString() : null,
      lastResult: this.lastResult,
      running: this.running,
    };
  }
}
