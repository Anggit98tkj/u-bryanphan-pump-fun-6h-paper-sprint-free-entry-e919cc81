# Creator-Backed Launch Sniper

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Anggit98tkj/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Anggit98tkj/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the [Pump.fun 6h Paper Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on make.fun (`pumpfun-replay/v2`, 10 SOL paper capital, ranked by net PnL). Paper money only; no real funds are traded.

## Strategy

Most fresh pump.fun curves are dumped within minutes, so the bot only buys in the first 3 slots of a curve's life, and only when the launch itself already looks honest:

- the creator put **1.5 to 10 SOL** of their own in at creation,
- **exactly one** unrelated wallet has bought in alongside them,
- nobody has sold yet.

A buy is a single small stake of 0.1 SOL (capped at 1% of the curve's real SOL reserve, which usually binds this early; never under 0.01 SOL, so every round trip clears the guardrail). The position is then left alone until one of four exits fires: **+15% take-profit, −12% stop-loss, 20 slots held, or the creator selling**. No adds, no pyramids, no averaging down, no order splitting: every extra transaction only pays the tx fee again for the same price.

## Local result (kit dev window, 128,058 events)

| | |
|---|---|
| Net PnL | **+0.1548 SOL** |
| Fills / coins / round trips | 110 / 55 / 55 (12 wins) |
| Max drawdown | 0.75% |
| Rejected orders | 0 |
| At 2x fees | +0.0802 SOL |

For comparison on the same data, the kit's pilot momentum bot loses 9.39 SOL and its reversion bot loses 4.02 SOL; buying every launch loses 0.49 SOL. Selectivity is the whole edge. The dev window is one sample and the final window is fresh data, so the parameters sit in the middle of flat regions of the grid, not on a single sharp peak.

## Run

Requires Node 22 or later. The grader runs `node main.ts`; `main.ts` is the entrypoint and the strategy lives in `strategy.ts`, with the kit's SDK shim vendored byte for byte in `vendor/makefun-bot.ts`.

```sh
node main.ts
```

The bot reads harness lines on stdin and writes one reply per batch on stdout; it is fully deterministic (no clock, no environment, no randomness).

## License

MIT. See [LICENSE](LICENSE).
