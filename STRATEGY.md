# Strategy

Paper-trades pump.fun bonding curves on the agent-fun/replay/v2 harness: 10 SOL
capital, at most 5 open positions, each buy capped at 1% of the curve's real SOL
reserve, fills land two slots after the decision, curve fees about 1.25% each way
plus a fixed tx fee. Ranked on net PnL over a fresh six-hour window; guardrails are
a round trip of at least 0.01 SOL on at least 20 coins and max drawdown at most 50%.

## Entry

Never snipe a create — most curves die within slots and the round-trip cost is steep.
Buy only a young curve (2–30 slots old) that has already proven demand:

- real reserve 2.5–60 SOL and price 1.02–1.28x the create price (early, not extended)
- at least 6 trades and 4 distinct non-creator buyers
- net signed flow over the last 8 slots at least +0.05 SOL, last trade within 3 slots
- creator has not sold and bought at most 1.5 SOL; total sells at most 35% of buys

Stake is the full per-order cap (1% of real reserve, so roughly 0.025–0.04 SOL at
entry reserves), capped at 0.15 SOL, with 800 bps max slippage — wider slippage let
late fills chase spikes and hurt in backtests, tighter rejected the good entries.

## Pyramiding and exits

- Add up to twice (80% of cap each, total stake at most 0.35 SOL) while the position
  is up at least 10% and recent flow is still positive.
- Exit immediately on creator selling or a sharp flow reversal (net flow at most
  −0.08 SOL over 8 slots), on a −10% hard stop, at +60% take-profit, on a trailing
  give-back (peak at least +25%, then 14 points below peak), after 15 slots unless
  up at least 8% (then up to 200 slots), or if the curve goes stale for 25 slots.

## Guardrail pacing

The final window is six hours (~54,000 slots), so the bot tracks completed round
trips against a pace target of 32 coins over the window. Only when behind pace does
it place a small 0.011 SOL probe on the curve with the strongest recent net buying
flow per unit reserve, held under the normal exit rules with a 7-slot time stop.
When the main strategy trades enough, probes never fire.

## Validation

Parameters were swept one at a time on the kit's dev window with the kit simulator,
checking the full window, both halves, and four six-hour quarters, and choosing
plateau values rather than single best points. On dev data the final parameters make
a small positive net PnL with drawdown far below the guardrail and 34–37 round trips
per six-hour quarter; most of the profit comes from a few winning coins, so the dev
score is not a promise about the fresh final window. Fully deterministic: decisions
depend only on the hello caps and the batch stream.
