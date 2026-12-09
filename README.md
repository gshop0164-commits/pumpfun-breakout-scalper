# Breakout Scalper — Pump.fun 6H Paper Sprint

[![Pump.fun 6H Paper Sprint](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/gshop0164-commits/pumpfun-breakout-scalper/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/gshop0164-commits/pumpfun-breakout-scalper/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for the Pump.fun 6H Paper Sprint on
[make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e).
It trades 10 SOL of paper money on a live 6-hour replay of Pump.fun
bonding-curve events, speaking `agent-fun/replay/v2` over stdin/stdout.

## Strategy: buy the volume-backed breakout, scalp the move

- **Entry:** a curve becomes a buy when its price pushes to a fresh high
  over the last 120 slots while a surge of fresh buying arrives (net SOL
  over the last 15 slots at least 0.8 SOL with at least 4 buy trades).
- **Sizing:** one buy per signal, 0.1 SOL, at most twice per curve and 5
  positions at once.
- **Exits:** tight — the whole position is sold on the first
  of a 3% stop loss, an 8% trailing stop (live from entry), or a 300-slot
  maximum hold. No fixed take profit: the trailing stop banks the move.
  Sells go out with wide-open slippage so exits execute.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the scalper strategy (breakout high, surge, exits).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte-identical.

## License

MIT — see [LICENSE](LICENSE).
