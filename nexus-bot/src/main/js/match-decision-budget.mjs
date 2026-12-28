import { Buffer } from 'node:buffer';

// OpenAI Standard text rates checked on 2026-12-25. Rates are in nanodollars per token.
export const LUNA_DECISION_PRICING = Object.freeze({
  model: 'gpt-6-luna',
  checkedOn: '2026-12-25',
  serviceTier: 'default',
  cacheTtl: '30m',
  maxOutputTokens: 128_000,
  shortContextInputTokens: 272_000,
  short: Object.freeze({ input: 100n, cacheRead: 10n, cacheWrite: 125n, output: 500n }),
  long: Object.freeze({ input: 200n, cacheRead: 20n, cacheWrite: 250n, output: 750n }),
});

// The JSON covers local content and schema. Allow additional input for API framing.
const API_INPUT_TOKEN_MARGIN = 1_024;
const NANODOLLARS_PER_USD = 1_000_000_000n;

function dollars(value) {
  const whole = value / NANODOLLARS_PER_USD;
  const fraction = String(value % NANODOLLARS_PER_USD).padStart(9, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function cost(input, output, cached, written) {
  const rates = input > LUNA_DECISION_PRICING.shortContextInputTokens
    ? LUNA_DECISION_PRICING.long : LUNA_DECISION_PRICING.short;
  return BigInt(input - cached - written) * rates.input + BigInt(cached) * rates.cacheRead +
    BigInt(written) * rates.cacheWrite + BigInt(output) * rates.output;
}

export function hasDecisionPricing(model, maxOutputTokens) {
  return model === LUNA_DECISION_PRICING.model && Number.isSafeInteger(maxOutputTokens) &&
    maxOutputTokens >= 16 && maxOutputTokens <= LUNA_DECISION_PRICING.maxOutputTokens;
}

export class MatchDecisionBudget {
  #gameId;
  #limit;
  #spent = 0n;
  #reserved = 0n;
  #uncertain = 0n;
  #attempts = 0;
  #uncertainAttempts = 0;
  #estimateExceeded = false;

  constructor({ gameId, limitUsd } = {}) {
    const amount = typeof limitUsd === 'string' && /^(\d+)(?:\.(\d{1,9}))?$/.exec(limitUsd);
    if (typeof gameId !== 'string' || gameId.trim() === '' || !amount || amount[0] !== limitUsd) {
      throw new TypeError('Informe a partida e o teto em USD como valor decimal.');
    }
    this.#limit = BigInt(amount[1]) * NANODOLLARS_PER_USD + BigInt((amount[2] ?? '').padEnd(9, '0'));
    if (this.#limit === 0n) throw new RangeError('O teto da partida deve ser positivo.');
    this.#gameId = gameId;
  }

  get gameId() {
    return this.#gameId;
  }

  snapshot() {
    const balance = this.#limit - this.#spent - this.#reserved;
    return {
      gameId: this.#gameId,
      pricingCheckedOn: LUNA_DECISION_PRICING.checkedOn,
      limitUsd: dollars(this.#limit),
      spentUsd: dollars(this.#spent),
      uncertainUsd: dollars(this.#uncertain),
      reservedUsd: dollars(this.#reserved),
      remainingUsd: dollars(balance > 0n ? balance : 0n),
      attempts: this.#attempts,
      uncertainAttempts: this.#uncertainAttempts,
      estimateExceeded: this.#estimateExceeded,
    };
  }

  // Returns a one-use settlement function, or null when the next attempt cannot be reserved.
  reserve(body) {
    const outputBound = body?.max_output_tokens;
    if (!hasDecisionPricing(body?.model, outputBound) ||
        body.service_tier !== LUNA_DECISION_PRICING.serviceTier ||
        body.prompt_cache_options?.ttl !== LUNA_DECISION_PRICING.cacheTtl) {
      throw new TypeError('A configuração da chamada não tem tarifa válida.');
    }
    if (this.#estimateExceeded) return null;
    const inputEstimate = Buffer.byteLength(JSON.stringify(body), 'utf8') + API_INPUT_TOKEN_MARGIN;
    const reservation = cost(inputEstimate, outputBound, 0, inputEstimate);
    if (this.#spent + this.#reserved + reservation > this.#limit) return null;
    this.#reserved += reservation;
    this.#attempts++;

    let settled = false;
    return usage => {
      if (settled) return;
      settled = true;

      const input = usage?.inputTokens ?? inputEstimate;
      const output = usage?.outputTokens ?? outputBound;
      const cached = usage?.cachedInputTokens ?? 0;
      const written = usage?.cacheWriteInputTokens ?? input - cached;
      const validCache = cached <= input && written >= 0 && written <= input - cached;
      const validTotals = usage?.inputTokens != null && usage?.outputTokens != null &&
        (usage.totalTokens == null || usage.totalTokens === input + output) &&
        (usage.reasoningOutputTokens == null || usage.reasoningOutputTokens <= output);
      const calculated = validCache ? cost(input, output, cached, written) : cost(input, output, 0, input);
      const charge = (!validTotals || !validCache) && calculated < reservation ? reservation : calculated;

      this.#spent += charge;
      this.#reserved -= reservation;
      if (!validTotals || !validCache ||
          (input !== 0 && (usage.cachedInputTokens == null || usage.cacheWriteInputTokens == null))) {
        this.#uncertain += charge;
        this.#uncertainAttempts++;
      }
      if (input > inputEstimate || output > outputBound || charge > reservation) {
        this.#estimateExceeded = true;
      }
    };
  }
}
