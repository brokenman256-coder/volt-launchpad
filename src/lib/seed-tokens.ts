import type { Token } from "./types";
import { generateBotTokens } from "./bots/memecoin-bot";

/** Primary seed: bot-generated legitimate-looking memecoins with original art */
export function buildSeedTokens(count = 120): Token[] {
  return generateBotTokens(count);
}

const seedTokens = buildSeedTokens(120);
export default seedTokens;
