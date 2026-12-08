// Pump.fun 6H Paper Bot Sprint — two-leg paper bot.
//
// Leg A ("doublers", the profit engine): the dev window's own numbers show
// the coins that already doubled by their 10th trade keep going — a median
// +51% further peak, 43% reach another 2x, and the median price 20 trades
// later is still above the entry. So leg A only buys a young coin (8-20
// trades) already >= 2x its FIRST TRADE's price, still rising, buy-heavy,
// never past 3.5x. Exits are wide on purpose, because a doubler pulls back
// hard before it runs again: +150% take-profit, a trailing stop armed at
// +15% that sells at 90% of the peak price, a -50% stop-loss, or a
// 10000-slot max hold. No pyramid: adds lift the average cost toward the
// peak and turn winners into losers.
//
// Leg B ("breadth", the guardrail leg): the entry needs a round trip of at
// least 0.01 SOL on each of at least 20 coins, and a 6-hour final window can
// hold as few as a handful of doublers. So leg B buys tiny 0.01 SOL tickets
// on ordinary momentum coins (5-40 trades, up 25% on 5 trades ago,
// buy-heavy, never near 2x — doublers are reserved for leg A) and exits
// very tight (-3% stop, +10% take-profit, trailing at 97% of the peak once
// +3% up, 200-slot max hold), so each ticket can lose only a fraction of a
// cent. Leg B only uses 2 of the 5 position slots, so it never starves leg A.
//
// Every decision is a pure function of the hello / batch / orders / slot
// stream, so the two grading runs agree byte for byte: no clock, no
// environment, no randomness (the seed is never needed — the rules are
// deterministic on their own).

import { runBot, LAMPORTS_PER_SOL } from "./vendor/makefun-bot.ts";
import type { Batch, BotState } from "./vendor/makefun-bot.ts";

const SOL = LAMPORTS_PER_SOL;

// Leg A: confirmed doublers.
const A_BUY_TARGET = 500_000_000n; // 0.50 SOL wanted per entry
const A_BUY_MIN = 20_000_000n; // 0.02 SOL
const A_MIN_TRADES = 8;
const A_MAX_TRADES = 20;
const A_MOM_BPS = 10500; // still rising: >= 1.05x the price 5 trades ago
const A_MIN_RUN_BPS = 20000; // must already have doubled from first trade
const A_MAX_RUN_BPS = 35000; // never chase past 3.5x from first trade
const A_MIN_BUYS = 3; // at least 3 of the last 5 trades were buys
const A_TP_BPS = 25000; // take profit at +150% on cost
const A_TRAIL_ARM_BPS = 11500; // trailing arms once the mark is +15% on cost
const A_TRAIL_BPS = 9000; // sell once the mark price gives back to 90% of peak
const A_SL_BPS = 5000; // stop loss at -50% on cost
const A_MAX_HOLD_SLOTS = 10000; // ~67 minutes

// Leg B: tiny breadth tickets.
const B_BUY_TARGET = 10_000_000n; // 0.01 SOL: the guardrail's minimum ticket
const B_BUY_MIN = 10_000_000n;
const B_MAX_SLOTS = 2; // leg B never holds more than 2 of the 5 positions
const B_MIN_TRADES = 5;
const B_MAX_TRADES = 40;
const B_MOM_BPS = 12500; // >= 1.25x the price 5 trades ago
const B_MAX_RUN_BPS = 15000; // never near 2x: doublers belong to leg A
const B_MIN_BUYS = 4; // at least 4 of the last 5 trades were buys
const B_TP_BPS = 11000; // take profit at +10% on cost
const B_TRAIL_ARM_BPS = 10300; // trailing arms once the mark is +3% on cost
const B_TRAIL_BPS = 9700; // sell once the mark price gives back to 97% of peak
const B_SL_BPS = 9700; // stop loss at -3% on cost
const B_MAX_HOLD_SLOTS = 200; // ~80 seconds

const BUY_SLIPPAGE_BPS = 500;
const SELL_SLIPPAGE_BPS = 2000; // wide so exits always execute, even on a rug

interface Coin {
  mint: string;
  firstNum: bigint; // price at the FIRST TRADE (never the create price)
  firstDen: bigint;
  firstSeen: boolean;
  prices: Array<{ num: bigint; den: bigint }>; // last few trade prices
  sides: boolean[]; // buy/sell of the last 5 trades, oldest first
  trades: number;
  complete: boolean;
  doneA: boolean; // fully exited once as a leg A trade: never re-enter as A
  doneB: boolean; // fully exited once as a leg B trade: never re-enter as B
  leg: "A" | "B" | null; // which leg opened the current position, if any
  peakNum: bigint; // highest mark price (quote/token) seen while holding
  peakDen: bigint;
  armed: boolean; // trailing stop armed (mark reached its arm level once)
  firstBuySlot: number;
}

const coins = new Map<string, Coin>();

// a/b >= c/d  <=>  a*d >= c*b  (all positive bigints, no floats anywhere)
function ratioAtLeast(aNum: bigint, aDen: bigint, bNum: bigint, bDen: bigint, bps: number): boolean {
  return aNum * bDen * 10000n >= bNum * aDen * BigInt(bps);
}

// Mark value of a holding in bps of its cost: tokens * price / cost * 10000.
function valueBps(tokens: bigint, quote: bigint, tokenRes: bigint, cost: bigint): number {
  if (cost <= 0n || tokenRes <= 0n) return 0;
  return Number((tokens * quote * 10000n) / (tokenRes * cost));
}

function getCoin(mint: string): Coin {
  let coin = coins.get(mint);
  if (coin === undefined) {
    coin = {
      mint,
      firstNum: 0n,
      firstDen: 1n,
      firstSeen: false,
      prices: [],
      sides: [],
      trades: 0,
      complete: false,
      doneA: false,
      doneB: false,
      leg: null,
      peakNum: 0n,
      peakDen: 1n,
      armed: false,
      firstBuySlot: -1,
    };
    coins.set(mint, coin);
  }
  return coin;
}

function trackTrade(mint: string, isBuy: boolean, quote: bigint, tokenRes: bigint): Coin {
  const coin = getCoin(mint);
  if (!coin.firstSeen) {
    // The first trade's price is the run's base: the create price sits
    // below it and would make every coin look like a doubler too early.
    coin.firstNum = quote;
    coin.firstDen = tokenRes;
    coin.firstSeen = true;
  }
  coin.prices.push({ num: quote, den: tokenRes });
  if (coin.prices.length > 6) coin.prices.shift();
  coin.sides.push(isBuy);
  if (coin.sides.length > 5) coin.sides.shift();
  coin.trades += 1;
  return coin;
}

await runBot({
  onBatch(state: BotState, batch: Batch) {
    const orders: Array<{ side: "buy"; mint: string; quote_lamports: bigint; max_slippage_bps: number } | { side: "sell"; mint: string; token_amount: bigint; max_slippage_bps: number }> = [];
    const slot = batch.slot;
    const txFee = state.txFeeLamports();

    // Fold this batch's events into the per-coin tape.
    const touched = new Set<string>();
    for (const event of batch.events) {
      if (event.event === "CreateEvent") {
        getCoin(event.mint);
        touched.add(event.mint);
      } else if (event.event === "TradeEvent") {
        trackTrade(
          event.mint,
          event.is_buy,
          BigInt(event.virtual_quote_reserves),
          BigInt(event.virtual_token_reserves),
        );
        touched.add(event.mint);
      } else {
        const coin = coins.get(event.mint);
        if (coin !== undefined) coin.complete = true;
        touched.add(event.mint);
      }
    }

    // A sell already in flight: never send a second sell for the same tokens
    // (the harness would reject it for insufficient tokens).
    const pendingSellMints = new Set<string>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === "sell") pendingSellMints.add(pending.order.mint);
    }

    // --- Exits first, with the params of the leg that opened the position.
    // Trailing rides the mark PRICE (not value/cost): a pyramid add would
    // move value/cost, but the price peak is untouched by adds.
    for (const [mint, position] of state.positions) {
      if (pendingSellMints.has(mint)) continue;
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (coin === undefined || curve === undefined || curve.complete) continue;
      if (curve.virtual_token_reserves <= 0n) continue;
      if (coin.firstBuySlot < 0) coin.firstBuySlot = slot; // first seen held
      const isA = coin.leg === "A";
      const tpBps = isA ? A_TP_BPS : B_TP_BPS;
      const armBps = isA ? A_TRAIL_ARM_BPS : B_TRAIL_ARM_BPS;
      const trailBps = isA ? A_TRAIL_BPS : B_TRAIL_BPS;
      const slBps = isA ? A_SL_BPS : B_SL_BPS;
      const maxHold = isA ? A_MAX_HOLD_SLOTS : B_MAX_HOLD_SLOTS;
      const bps = valueBps(
        position.token_amount,
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
        position.cost_lamports,
      );
      const markNum = curve.virtual_quote_reserves;
      const markDen = curve.virtual_token_reserves;
      if (coin.peakNum === 0n || markNum * coin.peakDen > coin.peakNum * markDen) {
        coin.peakNum = markNum;
        coin.peakDen = markDen;
      }
      if (bps >= armBps) coin.armed = true;
      const heldSlots = coin.firstBuySlot >= 0 ? slot - coin.firstBuySlot : 0;
      const takeProfit = bps >= tpBps;
      // Trailing: armed, and the mark price fell to trail% of its peak price.
      const trailing =
        coin.armed && markNum * coin.peakDen * 10000n < coin.peakNum * markDen * BigInt(trailBps);
      const stopped = bps <= slBps;
      const stale = heldSlots >= maxHold;
      if (takeProfit || trailing || stopped || stale) {
        orders.push({
          side: "sell",
          mint,
          token_amount: position.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        coin.peakNum = 0n;
        coin.peakDen = 1n;
        coin.armed = false;
        coin.firstBuySlot = -1; // reset so a later re-entry times its own hold
        if (isA) coin.doneA = true;
        else coin.doneB = true;
        coin.leg = null;
      }
    }

    const pendingBuyMints = new Set<string>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === "buy") pendingBuyMints.add(pending.order.mint);
    }
    const sellingMints = new Set<string>();
    for (const order of orders) if (order.side === "sell") sellingMints.add(order.mint);

    // Cash left for new buys in this reply, after the orders decided above.
    const affordAfter = (): bigint => {
      let afford = state.freeCashLamports() - txFee;
      for (const order of orders) {
        if (order.side === "buy") afford -= order.quote_lamports + txFee;
      }
      return afford;
    };

    // --- Leg A entries: confirmed doublers, checked first. ---
    if (state.committedPositionCount() < state.hello.caps.max_open_positions) {
      for (const mint of touched) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (state.committedPositionCount() + orders.filter((o) => o.side === "buy").length >= state.hello.caps.max_open_positions) break;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (coin === undefined || curve === undefined || curve.complete) continue;
        if (!coin.firstSeen) continue;
        if (coin.trades < A_MIN_TRADES || coin.trades > A_MAX_TRADES) continue;
        if (coin.doneA) continue;
        if (state.positions.has(mint) || pendingBuyMints.has(mint)) continue;
        if (coin.prices.length < 2) continue;
        const now = coin.prices[coin.prices.length - 1];
        // prices[] holds the last 6 trades, so [0] is 5 trades ago (or the
        // first trade seen when the coin is younger than that).
        const back = coin.prices[0];
        // Still rising: price now >= 1.05x the price 5 trades ago.
        if (!ratioAtLeast(now.num, now.den, back.num, back.den, A_MOM_BPS)) continue;
        // A confirmed doubler: already >= 2x its first trade's price ...
        if (!ratioAtLeast(now.num, now.den, coin.firstNum, coin.firstDen, A_MIN_RUN_BPS)) continue;
        // ... but never chase past 3.5x from the first trade.
        if (ratioAtLeast(now.num, now.den, coin.firstNum, coin.firstDen, A_MAX_RUN_BPS)) continue;
        // Buy pressure: at least 3 of the last 5 trades were buys.
        let buys = 0;
        for (const side of coin.sides) if (side) buys += 1;
        if (buys < A_MIN_BUYS) continue;
        const cap = state.maxBuyLamports(mint);
        let size = A_BUY_TARGET < cap ? A_BUY_TARGET : cap;
        const afford = affordAfter();
        if (size > afford) size = afford;
        if (size < A_BUY_MIN) continue;
        orders.push({ side: "buy", mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
        pendingBuyMints.add(mint);
        coin.leg = "A";
      }
    }

    // --- Leg B entries: tiny breadth tickets, only when slots are spare. ---
    if (state.committedPositionCount() < B_MAX_SLOTS) {
      for (const mint of touched) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (state.committedPositionCount() + orders.filter((o) => o.side === "buy").length >= B_MAX_SLOTS) break;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (coin === undefined || curve === undefined || curve.complete) continue;
        if (!coin.firstSeen) continue;
        if (coin.trades < B_MIN_TRADES || coin.trades > B_MAX_TRADES) continue;
        if (coin.doneB) continue;
        if (state.positions.has(mint) || pendingBuyMints.has(mint)) continue;
        if (coin.prices.length < 2) continue;
        const now = coin.prices[coin.prices.length - 1];
        const back = coin.prices[0];
        // Momentum: price now >= 1.25x the price 5 trades ago.
        if (!ratioAtLeast(now.num, now.den, back.num, back.den, B_MOM_BPS)) continue;
        // Never near 2x: doublers belong to leg A.
        if (ratioAtLeast(now.num, now.den, coin.firstNum, coin.firstDen, B_MAX_RUN_BPS)) continue;
        // Buy pressure: at least 4 of the last 5 trades were buys.
        let buys = 0;
        for (const side of coin.sides) if (side) buys += 1;
        if (buys < B_MIN_BUYS) continue;
        const cap = state.maxBuyLamports(mint);
        let size = B_BUY_TARGET < cap ? B_BUY_TARGET : cap;
        const afford = affordAfter();
        if (size > afford) size = afford;
        if (size < B_BUY_MIN) continue;
        orders.push({ side: "buy", mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
        pendingBuyMints.add(mint);
        coin.leg = "B";
      }
    }

    return orders;
  },
});
