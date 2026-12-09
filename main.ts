// Breakout Scalper — pump.fun 6H paper sprint bot (variant D).
// Run by the grader as `node /bot/main.ts`; the strategy lives in
// strategy.ts, the protocol in the vendored SDK shim (vendor/makefun-bot.ts,
// a byte-identical copy of the kit's sdk/ts/makefun-bot.ts).

import { runBot } from './vendor/makefun-bot.ts';
import { createScalperBot, DEFAULT_PARAMS } from './strategy.ts';

const onBatch = createScalperBot(DEFAULT_PARAMS);

await runBot({ onBatch });
