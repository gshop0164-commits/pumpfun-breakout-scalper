// Breakout Scalper — pump.fun 6H paper sprint bot (variant D).
//
// Strategy: buy the breakout, take the quick move, get out. A curve becomes
// a buy when its price pushes to a fresh high over the last 120 slots while
// a surge of fresh buying arrives (net SOL over the last 15 slots at least
// 0.8 SOL with at least 4 buy trades) — a breakout backed by volume, not a
// thin wick. One buy per signal, 0.1 SOL, at most twice per curve. The
// exits are a tight 3% stop loss, an 8% trailing stop live from entry, or
// a 300-slot maximum hold, with no fixed take profit — the trailing stop
// banks the move. The replay closes completed curves itself.
//
// The bot speaks agent-fun/replay/v2 through the vendored SDK shim: it reads
// one hello, then one batch per slot, and answers each batch with its
// orders. Everything is deterministic: no clock, no randomness, iteration
// only over insertion-ordered maps fed by the batch stream.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface ScalperParams {
  /** Rolling lookback for the breakout high, in slots. */
  highWindow: number;
  /** Volume-surge window in slots. */
  surgeWindow: number;
  /** Net buy SOL over the surge window. */
  minSurgeSol: number;
  /** Buy trades in the surge window. */
  minSurgeBuys: number;
  /** Price must be at least this share of the rolling high to count as a breakout. */
  breakoutNear: number;
  /** Price must also be up at least this much over the surge window start. */
  minRise: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Buy size (SOL) per signal. */
  stakeSol: number;
  /** Slippage on buys (bps); sells always go out wide open so exits execute. */
  buySlipBps: number;
  /** Exits. */
  takeProfit: number;
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most scalper positions open at once. */
  maxOpen: number;
}

export const DEFAULT_PARAMS: ScalperParams = {
  highWindow: 120,
  surgeWindow: 15,
  minSurgeSol: 0.8,
  minSurgeBuys: 4,
  breakoutNear: 0.99,
  minRise: 0.03,
  minRqSol: 2,
  maxRqSol: 80,
  minAge: 60,
  stakeSol: 0.1,
  buySlipBps: 500,
  takeProfit: 10,
  stopLoss: 0.03,
  trail: 0.08,
  trailArm: 0,
  maxHold: 300,
  cooldown: 300,
  maxEntries: 2,
  maxOpen: 5,
};

const SOL = 1e9;

interface PricePoint {
  slot: number;
  price: number;
}

interface Flow {
  slot: number;
  netSol: number;
  buys: number;
}

interface Curve {
  createdSlot: number;
  lastSlot: number;
  prices: PricePoint[];
  flows: Flow[];
  entries: number;
  lastExitSlot: number;
}

interface PositionNote {
  entrySlot: number;
  peakValueSol: number;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

function solOf(lamports: bigint): number {
  return Number(lamports) / SOL;
}

export function createScalperBot(params: ScalperParams) {
  const curves = new Map<string, Curve>();
  const notes = new Map<string, PositionNote>();

  function curveFor(mint: string, slot: number): Curve {
    let c = curves.get(mint);
    if (c === undefined) {
      c = {
        createdSlot: slot,
        lastSlot: slot,
        prices: [],
        flows: [],
        entries: 0,
        lastExitSlot: -1_000_000,
      };
      curves.set(mint, c);
    }
    return c;
  }

  function recordPrice(c: Curve, slot: number, price: number): void {
    if (price <= 0) return;
    const last = c.prices[c.prices.length - 1];
    if (last === undefined || last.slot < slot) c.prices.push({ slot, price });
    else last.price = price;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const orders: OrderInput[] = [];
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();

    // 1. Fold this batch into the tapes: marks first, then events in order.
    for (const m of batch.marks) {
      const c = curveFor(m.mint, slot);
      c.lastSlot = slot;
      recordPrice(c, slot, priceOf(BigInt(m.virtual_quote_reserves), BigInt(m.virtual_token_reserves)));
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = curveFor(e.mint, e.slot);
        c.createdSlot = e.slot;
        c.lastSlot = slot;
        recordPrice(c, e.slot, priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)));
      } else if (e.event === 'TradeEvent') {
        const c = curveFor(e.mint, e.slot);
        c.lastSlot = slot;
        recordPrice(c, e.slot, priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)));
        c.flows.push({
          slot: e.slot,
          netSol: e.is_buy ? solOf(BigInt(e.sol_amount)) : -solOf(BigInt(e.sol_amount)),
          buys: e.is_buy ? 1 : 0,
        });
      }
      const c = curves.get(e.mint);
      if (c !== undefined) {
        const from = slot - params.highWindow;
        while (c.prices.length > 0 && c.prices[0].slot < from) c.prices.shift();
        while (c.flows.length > 0 && c.flows[0].slot < slot - params.surgeWindow * 4) c.flows.shift();
      }
    }

    // 2. Exits: sell every held position that trips a rule, whole.
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      const value = Number(holding.token_amount) * price / SOL;
      const cost = solOf(holding.cost_lamports);
      if (cost <= 0) continue;
      let note = notes.get(mint);
      if (note === undefined) {
        note = { entrySlot: slot, peakValueSol: value };
        notes.set(mint, note);
      }
      if (value > note.peakValueSol) note.peakValueSol = value;
      const pnl = value / cost - 1;
      const held = slot - note.entrySlot;
      const stopHit = pnl <= -params.stopLoss;
      const trailHit =
        note.peakValueSol >= cost * (1 + params.trailArm) &&
        value <= note.peakValueSol * (1 - params.trail);
      const profitHit = pnl >= params.takeProfit;
      const timeHit = held >= params.maxHold;
      if (stopHit || trailHit || profitHit || timeHit) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (free < tx) break;
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 10_000,
        });
        free -= tx;
        const c = curves.get(mint);
        if (c !== undefined) c.lastExitSlot = slot;
        notes.delete(mint);
      }
    }

    // 3. Entries: a fresh high with a volume surge behind it.
    const openCount = state.committedPositionCount();
    let slotsLeft = params.maxOpen - openCount;
    if (slotsLeft > 0) {
      for (const [mint, c] of curves) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (slotsLeft <= 0) break;
        if (state.positions.has(mint)) continue;
        if (c.entries >= params.maxEntries) continue;
        if (slot - c.lastExitSlot < params.cooldown) continue;
        if (slot - c.createdSlot < params.minAge) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        let high = 0;
        let startPrice = 0;
        for (const p of c.prices) {
          if (startPrice === 0) startPrice = p.price;
          if (p.price > high) high = p.price;
        }
        if (high <= 0 || startPrice <= 0) continue;
        if (price < high * params.breakoutNear) continue;
        if (price / startPrice - 1 < params.minRise) continue;
        let surgeSol = 0;
        let surgeBuys = 0;
        const surgeFrom = slot - params.surgeWindow;
        for (const f of c.flows) {
          if (f.slot < surgeFrom) continue;
          surgeSol += f.netSol;
          surgeBuys += f.buys;
        }
        if (surgeSol < params.minSurgeSol) continue;
        if (surgeBuys < params.minSurgeBuys) continue;
        const rqSol = solOf(curve.real_quote_reserves);
        if (rqSol < params.minRqSol || rqSol > params.maxRqSol) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap <= 0n) continue;
        let amount = BigInt(Math.floor(params.stakeSol * SOL));
        if (amount > cap) amount = cap;
        if (amount <= 0n || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: params.buySlipBps });
        free -= amount + tx;
        slotsLeft -= 1;
        c.entries += 1;
        notes.set(mint, { entrySlot: slot, peakValueSol: solOf(amount) });
      }
    }

    // 4. Forget stale curves.
    if (slot % 5000 === 0) {
      for (const [mint, c] of curves) {
        if (slot - c.lastSlot > params.highWindow * 3 && !notes.has(mint)) curves.delete(mint);
      }
    }
    return orders;
  }

  return onBatch;
}
