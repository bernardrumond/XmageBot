import { Buffer } from 'node:buffer';

// Base limits documented for GPT-OSS 20B on Groq Free, applied per process.
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const framingTokens = 256;
const limits = { minuteRequests: 10, dayRequests: 100, minuteTokens: 8_000, dayTokens: 200_000 };
const totalTokens = entries => entries.reduce((total, entry) => total + entry.tokens, 0);

export class GroqFreeQuota {
  #clock;
  #entries = [];
  #blockedUntil = 0;

  constructor({ clock = () => performance.now() } = {}) {
    this.#clock = clock;
  }

  #windows(now) {
    this.#entries = this.#entries.filter(entry => entry.at > now - dayMs);
    const minute = this.#entries.filter(entry => entry.at > now - minuteMs);
    return { day: this.#entries, minute };
  }

  snapshot() {
    const now = this.#clock();
    const { day, minute } = this.#windows(now);
    return {
      dayRequests: day.length, minuteRequests: minute.length,
      dayTokens: totalTokens(day), minuteTokens: totalTokens(minute),
      confirmedInputTokens: day.reduce((total, entry) => total + (entry.usage?.inputTokens ?? 0), 0),
      confirmedOutputTokens: day.reduce((total, entry) => total + (entry.usage?.outputTokens ?? 0), 0),
      uncertainRequests: day.filter(entry => !entry.usage).length,
      retryAfterMs: Math.ceil(Math.max(0, this.#blockedUntil - now)),
    };
  }

  reserve(body) {
    const now = this.#clock();
    const { minute, day } = this.#windows(now);
    // Reserve a token per UTF-8 byte plus framing and the complete output cap.
    const tokens = Buffer.byteLength(JSON.stringify(body), 'utf8') + framingTokens + body.max_completion_tokens;
    if (now < this.#blockedUntil || minute.length >= limits.minuteRequests || day.length >= limits.dayRequests ||
        totalTokens(minute) + tokens > limits.minuteTokens || totalTokens(day) + tokens > limits.dayTokens) return null;
    const entry = { at: now, tokens };
    this.#entries.push(entry);
    return usage => {
      if (usage) {
        entry.tokens = usage.inputTokens + usage.outputTokens;
        entry.usage = usage;
      }
    };
  }

  pauseAfterRateLimit(retryAfterMs) {
    const now = this.#clock();
    this.#blockedUntil = Math.max(this.#blockedUntil, now + Math.max(1_000, retryAfterMs ?? minuteMs));
  }
}

export const sharedGroqFreeQuota = new GroqFreeQuota();
