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
clearly in charge: at least 2 SOL of real reserve already in the curve,
1.2 SOL or more of buy volume in the last 300 slots with sells under 30%
of that, at least seven different buying wallets, price up 8% or more
across the window, and the coin not already crashed from its recent peak.
Stake is 0.05 SOL, or the harness size cap of 1% of real reserve when that
is smaller. Coins whose cap is under 0.02 SOL are skipped.

Every position has its exits decided before entry, checked on every batch
against the realizable sell value, not the spot price:

- Take profit at +60%, sell everything.
- Trailing exit once up 30%: sell if value falls 20% from its peak.
- Stop loss at -20%.
- Momentum fade: recent sell volume beats buy volume while the position
  is not up, sell.
- Time stops: out after 800 slots without a 5% gain, out after 2500 slots
  regardless, so a dead coin never squats in a slot.

Selling frees the slot for the next candidate, which is how the bot round
trips far more than the 20 distinct mints the guardrails ask for. A mint
that has been sold is never bought again. Late in the window it stops
opening new positions and flattens what is left on its own terms.

## Layout

`main.ts` is the whole strategy. `vendor/makefun-bot.ts` is the kit SDK
shim, copied unchanged. No network, no randomness, no dependencies beyond
Node itself.

On the kit dev window this build finished negative, as did the
equal-weight baseline and every variant tried while tuning it. The final
parameters were picked for a smaller, steadier loss with the guardrails
met and a runner still worth having, not for the best dev number.
