// Paper replay bot for the pump.fun 6h sprint. No real funds move here: the
// harness replays recorded curve events (hello, then one batch per slot) and
// fills our orders against the bonding curve two slots later, with fees.
//
// Idea, in plain terms: most new coins die quietly, so we never buy a coin
// just for existing. We watch the trade flow on each young curve and only
// enter when buyers are clearly in charge right now: real SOL reserve has
// reached a sane size, recent buy volume dwarfs sell volume, several
// different wallets are buying, and the price is actually rising. Every
// position then has measured exits decided before entry: take profit,
// stop loss, a trailing exit once a run is under way, a momentum fade exit,
// and a time stop so a dead coin never squats in one of the five slots.
// Selling frees the slot for the next candidate, which is how the bot can
// round trip well over twenty distinct mints in six hours. A mint we have
// sold is never bought again; chasing our own exit is how small wins turn
// into one big loss.
//
// Sizing respects the harness cap: one order may spend at most 1% of the
// mint's real reserve, so stake is the smaller of our target and that cap,
// and coins whose cap is too small to matter are skipped outright.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;

// Entry gates. Run one took 44 round trips at a 34% win rate and paid
// 0.081 SOL in fees: too many ordinary coins. Run two demanded hotter,
// faster coins, 26 trips, still lost. Run three tried buying pullbacks and
// found only 5 trades, which fails the 20-coin guardrail outright. The
// equal-weight baseline, for scale, makes just 5 fills all window because
// it never sells and its five slots stay blocked, net -0.019 SOL. So slot
// recycling is real, and the missing piece was the exit shape: capping
// winners at +35% to +50% while a third of trades win throws away the
// right tail. A coin that runs from a few SOL of reserve toward graduation
// can multiply several times over; one of those has to pay for a string of
// small stopped losses, or the maths never works. Entry is back to strong
// one-sided flow, exits below now let a winner run.
const MIN_REAL_RESERVE = 2_000_000_000n; // 2 SOL already in the curve
const MAX_REAL_RESERVE = 60_000_000_000n; // past this the easy move is gone
const MIN_CAP = 20_000_000n; // cap under 0.02 SOL is not worth the fees
const TARGET_STAKE = 50_000_000n; // 0.05 SOL when the cap allows it
const MAX_AGE_SLOTS = 2000; // young curves only
const FLOW_WINDOW = 300; // slots of trade flow we judge momentum on
const PEAK_WINDOW = 1500; // slots we look back to spot an already-crashed coin
const MIN_BUY_VOL = 1_200_000_000n; // 1.2 SOL of buys inside the window
const MIN_RECENT_BUY_VOL = 400_000_000n; // and still buying in the last 100 slots
const MAX_SELL_SHARE = 0.3; // sells at most 30% of buy volume
const MIN_BUYERS = 7; // distinct buying wallets inside the window
const MIN_PRICE_RISE = 1.08; // price up at least 8% across the window
const MIN_PULLBACK_RATIO = 0.6; // under 60% of recent peak: already crashed, skip
const BUY_SLIPPAGE_BPS = 800;

// Exit rules, as fractions of entry price. Letting winners run uncapped
// (run four) collapsed the win rate to 14%: most +40% coins came back.
// Banking at +35% (run three shape) threw the tail away. The compromise
// banks +60%, trails from +30% with a 20% give-back, and keeps losses
// small and fast, because a stalled coin also blocks a slot the next
// candidate needs. Stake was cut to 0.05 at the same time: every variant
// lost roughly 7% per trade on dev, so position size, not cleverness, is
// what sets how much a bad window costs, while 0.05 still leaves a runner
// worth having.
const TAKE_PROFIT = 1.6; // sell everything at +60%
const STOP_LOSS = 0.8; // sell everything at -20%
const TRAIL_ARM = 1.3; // trailing exit arms once up 30%
const TRAIL_DROP = 0.8; // then sell if price falls 20% from its peak
const SOFT_TIME_SLOTS = 800; // held this long without +5%: out
const SOFT_TIME_MIN_GAIN = 1.05;
const HARD_TIME_SLOTS = 2500; // held this long at all: out
const FADE_WINDOW = 200; // recent slots for the momentum fade check
const FADE_SELL_RATIO = 1.2; // sells 1.2x buys while we are not well up

// The final window runs six hours, roughly 54,000 slots. We do not know the
// exact end slot, so count from the first batch: stop opening late, then
// flatten on our own terms instead of leaving it all to the harness close.
const EXPECTED_SLOTS = 54_000;
const NO_NEW_AFTER = 0.88; // share of the window after which we stop buying
const FLATTEN_AFTER = 0.96; // share after which we sell whatever is left

interface FlowTrade {
  slot: number;
  isBuy: boolean;
  quote: bigint;
  user: string;
  price: number;
}

interface MintWatch {
  firstSlot: number;
  trades: FlowTrade[];
}

interface HeldInfo {
  entrySlot: number;
  peakRatio: number;
}

const watch = new Map<string, MintWatch>();
const held = new Map<string, HeldInfo>();
const everBought = new Set<string>();
let firstSlot: number | null = null;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  // Scale by 1e12 first so the float keeps useful precision.
  return Number((virtualQuote * 1_000_000_000_000n) / virtualToken) / 1e12;
}

function flowStats(w: MintWatch, nowSlot: number, window: number) {
  let buyVol = 0n;
  let sellVol = 0n;
  let recentBuyVol = 0n;
  const buyers = new Set<string>();
  let oldestPrice = 0;
  let newestPrice = 0;
  let peakPrice = 0;
  for (const t of w.trades) {
    if (t.slot >= nowSlot - PEAK_WINDOW && t.price > peakPrice) peakPrice = t.price;
    if (t.slot < nowSlot - window) continue;
    if (oldestPrice === 0) oldestPrice = t.price;
    newestPrice = t.price;
    if (t.isBuy) {
      buyVol += t.quote;
      buyers.add(t.user);
      if (t.slot >= nowSlot - 100) recentBuyVol += t.quote;
    } else {
      sellVol += t.quote;
    }
  }
  return { buyVol, sellVol, recentBuyVol, buyers: buyers.size, oldestPrice, newestPrice, peakPrice };
}

await runBot({
  onHello(state) {
    // Nothing to set up: caps, fees and capital all arrive in hello and the
    // strategy reads them from state as each batch comes in.
    void state;
  },

  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const elapsed = slot - firstSlot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Fold this batch's events into the flow tracker.
    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!watch.has(e.mint)) watch.set(e.mint, { firstSlot: e.slot, trades: [] });
      } else if (e.event === 'TradeEvent') {
        let w = watch.get(e.mint);
        if (!w) {
          w = { firstSlot: e.slot, trades: [] };
          watch.set(e.mint, w);
        }
        w.trades.push({
          slot: e.slot,
          isBuy: e.is_buy,
          quote: BigInt(e.quote_amount),
          user: e.user,
          price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        });
        // Keep only what the windows can still ask about.
        while (w.trades.length > 0 && w.trades[0].slot < slot - PEAK_WINDOW - 50) w.trades.shift();
        touched.add(e.mint);
      }
    }

    // Note fills so entry timing and the no-rebuy rule stay honest even if
    // an order was rejected or failed.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        everBought.add(f.mint);
        if (!held.has(f.mint)) held.set(f.mint, { entrySlot: f.slot, peakRatio: 1 });
      }
      if (f.side === 'sell' && f.status === 'filled' && !state.positions.has(f.mint)) {
        held.delete(f.mint);
      }
    }

    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // Exits first: freeing a slot matters more than opening a new position,
    // and a stop that waits behind a buy is not a stop.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const info = held.get(mint) ?? { entrySlot: slot, peakRatio: 1 };
      held.set(mint, info);

      // Mark value of the holding against what it cost, fees included.
      // Selling the whole stack into the curve gives roughly
      // tokens * virtual_quote / (virtual_token + tokens), before fees;
      // use that realizable figure, not the spot price, for exit calls.
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (vq === 0n || vt === 0n || pos.cost_lamports === 0n) continue;
      const realizable = (pos.token_amount * vq) / (vt + pos.token_amount);
      const ratio = Number(realizable) / Number(pos.cost_lamports);
      if (ratio > info.peakRatio) info.peakRatio = ratio;
      const age = slot - info.entrySlot;

      let reason: string | null = null;
      let slippage = 2500;
      if (elapsed > EXPECTED_SLOTS * FLATTEN_AFTER) {
        reason = 'flatten';
        slippage = 10_000;
      } else if (ratio >= TAKE_PROFIT) {
        reason = 'take-profit';
        slippage = 1500;
      } else if (ratio <= STOP_LOSS) {
        reason = 'stop-loss';
        slippage = 6000;
      } else if (info.peakRatio >= TRAIL_ARM && ratio <= info.peakRatio * TRAIL_DROP) {
        reason = 'trailing';
        slippage = 4000;
      } else if (age >= HARD_TIME_SLOTS) {
        reason = 'hard-time';
        slippage = 6000;
      } else if (age >= SOFT_TIME_SLOTS && ratio < SOFT_TIME_MIN_GAIN) {
        reason = 'soft-time';
        slippage = 4000;
      } else if (age >= 80 && ratio < 1.05) {
        const w = watch.get(mint);
        if (w) {
          const s = flowStats(w, slot, FADE_WINDOW);
          if (s.sellVol > 200_000_000n && Number(s.sellVol) > Number(s.buyVol) * FADE_SELL_RATIO) {
            reason = 'fade';
            slippage = 5000;
          }
        }
      }
      if (reason !== null) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: slippage,
        });
      }
    }

    // Entries: only mints that traded in this very batch, so the flow we
    // judged is the flow that is still happening.
    if (elapsed <= EXPECTED_SLOTS * NO_NEW_AFTER) {
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      // A sell sent this batch does not free its slot until it fills, so
      // committedPositionCount is the honest count to plan against.
      let freeCash = state.freeCashLamports();
      const txFee = state.txFeeLamports();
      // Keep a cash cushion: with 10 SOL paper capital and small stakes the
      // cushion is about discipline, not survival. Never spend the last SOL.
      const cashFloor = SOL;

      interface Candidate {
        mint: string;
        amount: bigint;
        score: number;
      }
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        if (everBought.has(mint) || state.positions.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        const w = watch.get(mint);
        if (!curve || !w || curve.complete) continue;
        const born = curve.created_slot ?? w.firstSlot;
        if (slot - born > MAX_AGE_SLOTS) continue;
        const real = curve.real_quote_reserves;
        if (real < MIN_REAL_RESERVE || real > MAX_REAL_RESERVE) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_CAP) continue;
        const s = flowStats(w, slot, FLOW_WINDOW);
        if (s.buyVol < MIN_BUY_VOL) continue;
        if (s.recentBuyVol < MIN_RECENT_BUY_VOL) continue;
        if (Number(s.sellVol) > Number(s.buyVol) * MAX_SELL_SHARE) continue;
        if (s.buyers < MIN_BUYERS) continue;
        if (s.oldestPrice <= 0 || s.newestPrice < s.oldestPrice * MIN_PRICE_RISE) continue;
        // Skip a coin that already crashed from its recent peak: fresh
        // buys into a wreck are usually exit liquidity, not a new leg.
        if (s.peakPrice <= 0) continue;
        if (s.newestPrice / s.peakPrice < MIN_PULLBACK_RATIO) continue;

        let amount = TARGET_STAKE < cap ? TARGET_STAKE : cap;
        amount = (amount * 98n) / 100n; // stay a hair under the cap
        if (amount < MIN_CAP) continue;
        // Rank by net flow relative to curve size: strong buying into a
        // still-small curve is the setup we want, not churn on a big one.
        const net = Number(s.buyVol - s.sellVol) / 1e9;
        const score = net / Math.sqrt(Number(real) / 1e9);
        candidates.push({ mint, amount, score });
      }
      candidates.sort((a, b) => b.score - a.score);

      // At most two fresh entries per batch. Batches arrive every slot, so
      // patience costs little and stops one frantic slot filling the book.
      let opened = 0;
      for (const c of candidates) {
        if (orders.length >= maxOrders || slotsFree <= 0 || opened >= 2) break;
        if (freeCash - c.amount - txFee < cashFloor) break;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: c.amount,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        everBought.add(c.mint);
        freeCash -= c.amount + txFee;
        slotsFree -= 1;
        opened += 1;
      }
    }

    return orders;
  },
});
