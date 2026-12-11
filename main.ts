// Entrypoint for the pump.fun paper sprint entry. The grader runs `node /bot/main.ts`;
// this file only wires the strategy to the vendored agent-fun/replay/v2 shim, which
// owns the hello / batch / orders wire protocol over stdin and stdout. Each batch
// carries one slot of events, marks and fills; onBatch answers with that slot's orders.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
