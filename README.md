# Pump.fun 6H Paper Sprint bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/dankurniaone/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/dankurniaone/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Paper replay only. This bot trades no real funds. The harness replays
recorded pump.fun curve events over a six hour window, fills orders two
slots after they are decided, and charges curve and transaction fees on
every fill. It starts with 10 SOL of paper capital and can hold at most
five positions at once.

## How it trades

Most new coins die quietly, so the bot never buys a coin just for existing.
It watches trade flow on each young curve and enters only when buyers are
clearly in charge: between 0.8 and 8 SOL of real reserve already in the
curve, 1.2 SOL or more of buy volume in the last 300 slots with sells
under 30% of that, at least seven different buying wallets, price up 8%
or more across the window, and the coin not already crashed from its
recent peak. Stake is 0.03 SOL, or the harness size cap of 1% of real
reserve when that is smaller. Coins whose cap is under 0.012 SOL are
skipped, since they cannot clear the 0.01 SOL round-trip guardrail.

Every position has its exits decided before entry, checked on every batch
against the realizable sell value, not the spot price:

- Take profit at +40%, sell everything.
- Trailing exit once up 20%: sell if value falls 15% from its peak.
- Stop loss at -18%.
- Momentum fade: recent sell volume beats buy volume while the position
  is not up, sell.
- Time stop: out by 1200 slots regardless, so a dead coin never squats
  in a slot.

Selling frees the slot for the next candidate, which is how the bot round
trips far more than the 20 distinct mints the guardrails ask for. A mint
that has been sold is never bought again. Late in the window it stops
opening new positions and flattens what is left on its own terms.

## Layout

`main.ts` is the whole strategy. `vendor/makefun-bot.ts` is the kit SDK
shim, copied unchanged. No network, no randomness, no dependencies beyond
Node itself.

On the kit dev window this build finished at -0.011 SOL over 25 round
trips with the guardrails met. Every variant tried while tuning it also
finished negative, including the equal-weight baseline, which never
sells and fails the 20-coin guardrail. The final parameters are simply
the smallest measured loss among the variants that cleared the
guardrails. The dev window is a sample, not a promise about the final
six hours.
