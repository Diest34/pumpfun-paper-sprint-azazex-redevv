# pumpfun-paper-sprint-azazex-redevv

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Diest34/pumpfun-paper-sprint-azazex-redevv/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Diest34/pumpfun-paper-sprint-azazex-redevv/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Flow-confirmed momentum bot for the pump.fun paper-trading replay: it waits for a young
bonding curve to show broad net buying from several distinct wallets with the creator
still holding, buys near the per-order size cap, pyramids into winners while flow stays
positive, and exits fast on creator selling, flow reversal, a hard stop, or a trailing
give-back. A pacing governor keeps the round-trip count ahead of the guardrail pace for
a six-hour window. Fully deterministic — no clock, randomness, or network.

## Run it

```sh
node main.ts
```

The grader speaks agent-fun/replay/v2 over stdin/stdout: a `hello` line, then one
`batch` per slot (events, marks, fills, account), and the bot answers each batch with
its `orders` for that slot. Strategy parameters live in `strategy.ts`
(`DEFAULT_PARAMS`); the wire shim is vendored at `vendor/makefun-bot.ts`.

Tests: `node --test tests/strategy.test.ts`

---

<sub>Entered on [make.fun](https://make.fun/?ref=y12bs3e6&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) — referral code `y12bs3e6`.</sub>
