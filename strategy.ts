// Flow-confirmed momentum bot for the pump.fun paper replay (agent-fun/replay/v2).
//
// Idea, in one paragraph: most new bonding curves die within slots, and the round-trip
// cost here is steep (about 1.25% curve fees each way plus a fixed tx fee, and orders
// fill two slots after the decision). So the bot never snipes a create. It waits until a
// young curve has already shown broad, net-positive buying from several distinct wallets
// with the creator still holding, then buys close to the per-order size cap (1% of the
// real SOL reserve) so a real move pays for the fees. Winners are pyramided once or
// twice while flow stays positive and are exited on a trailing give-back rather than a
// small fixed take-profit; losers are cut on a hard stop, on creator selling, or on a
// sharp flow reversal. A pacing governor adds tiny fast round trips only if the count
// of completed coins is falling behind the pace the guardrails need over a six-hour
// window (at least 20 coins with a >= 0.01 SOL round trip), so the guardrail is met
// with margin even in a quiet final window.
//
// Fully deterministic: no clock, no randomness, no network, no environment reads.
// Decisions depend only on the hello caps and the batch stream (slot, events, marks,
// fills, account) handed to onBatch.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // entry filters
  minAgeSlots: number;
  maxAgeSlots: number;
  minReserveSol: number;
  maxReserveSol: number;
  minRunup: number; // price / create price, 1 = unchanged
  maxRunup: number;
  minTrades: number;
  minBuyers: number;
  flowWindowSlots: number;
  minFlowSol: number; // net signed SOL flow inside the window
  maxSellFrac: number; // sold SOL / bought SOL since create
  maxCreatorBuySol: number;
  maxIdleSlots: number; // last trade must be this fresh
  // sizing
  stakeFracOfCap: number; // share of the per-order cap (1% of real reserve)
  maxStakeSol: number;
  minStakeSol: number;
  buySlippageBps: number;
  // pyramiding
  maxAdds: number;
  addTriggerPnl: number; // add only while the position is up at least this
  addGapSlots: number;
  addFracOfCap: number;
  maxTotalStakeSol: number;
  // exits
  takeProfitPnl: number;
  stopLossPnl: number; // negative
  trailArmPnl: number;
  trailGiveback: number; // exit when pnl falls this far below its peak
  maxHoldSlots: number;
  extendHoldSlots: number; // hard cap while pnl >= extendPnl
  extendPnl: number;
  reversalFlowSol: number; // net flow below this (negative) inside flowWindowSlots exits
  staleSlots: number; // no trades for this long while held exits
  // guardrail pacing probes
  horizonSlots: number; // assumed final-window length (6h of slots)
  targetTrips: number;
  probeStakeSol: number;
  probeGapSlots: number;
  probeHoldSlots: number; // probes use normal exits but this shorter time stop
  maxEntriesPerBatch: number;
  reentryCooldownSlots: number; // a curve may be re-entered this long after first entry
}

export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 2,
  maxAgeSlots: 30,
  minReserveSol: 2.5,
  maxReserveSol: 60,
  minRunup: 1.02,
  maxRunup: 1.28,
  minTrades: 6,
  minBuyers: 4,
  flowWindowSlots: 8,
  minFlowSol: 0.05,
  maxSellFrac: 0.35,
  maxCreatorBuySol: 1.5,
  maxIdleSlots: 3,
  stakeFracOfCap: 1.0,
  maxStakeSol: 0.15,
  minStakeSol: 0.012,
  buySlippageBps: 800,
  maxAdds: 2,
  addTriggerPnl: 0.10,
  addGapSlots: 4,
  addFracOfCap: 0.8,
  maxTotalStakeSol: 0.35,
  takeProfitPnl: 0.6,
  stopLossPnl: -0.1,
  trailArmPnl: 0.25,
  trailGiveback: 0.14,
  maxHoldSlots: 15,
  extendHoldSlots: 200,
  extendPnl: 0.08,
  reversalFlowSol: -0.08,
  staleSlots: 25,
  horizonSlots: 54000,
  targetTrips: 32,
  probeStakeSol: 0.011,
  probeGapSlots: 250,
  probeHoldSlots: 7,
  maxEntriesPerBatch: 5,
  reentryCooldownSlots: 1000000000,
};

const LAMPORTS = 1_000_000_000;
const sol = (lamports: bigint): number => Number(lamports) / LAMPORTS;
const lamportsOf = (amountSol: number): bigint => BigInt(Math.floor(amountSol * LAMPORTS));

interface RecentTrade {
  slot: number;
  signedSol: number; // + buy, - sell
}

interface Coin {
  mint: string;
  creator: string;
  createdSlot: number | null;
  createPrice: number;
  price: number;
  reserveSol: number;
  trades: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  creatorBuySol: number;
  creatorSold: boolean;
  lastTradeSlot: number;
  recent: RecentTrade[];
  complete: boolean;
}

interface Held {
  entrySlot: number;
  peakPnl: number;
  adds: number;
  lastAddSlot: number;
  stakeSol: number;
  probe: boolean;
  buyFilledSol: number;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const entered = new Map<string, number>(); // mint -> slot of its latest entry
  const completedTrips = new Set<string>();
  const bigBuyMints = new Set<string>(); // filled buy >= 0.01 SOL
  let firstSlot: number | null = null;
  let lastProbeSlot = -1_000_000;

  function coinFor(mint: string): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        creator: '',
        createdSlot: null,
        createPrice: 0,
        price: 0,
        reserveSol: 0,
        trades: 0,
        buyers: new Set(),
        buySol: 0,
        sellSol: 0,
        creatorBuySol: 0,
        creatorSold: false,
        lastTradeSlot: -1,
        recent: [],
        complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function flowIn(c: Coin, slot: number, window: number): number {
    let sum = 0;
    for (const t of c.recent) if (t.slot > slot - window) sum += t.signedSol;
    return sum;
  }

  function ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinFor(e.mint);
        c.creator = e.creator;
        c.createdSlot = e.slot;
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const vt = Number(BigInt(e.virtual_token_reserves));
        c.createPrice = vt > 0 ? vq / vt : 0;
        c.price = c.createPrice;
        c.reserveSol = 0;
        c.lastTradeSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const c = coinFor(e.mint);
        if (c.creator === '') c.creator = e.creator;
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const vt = Number(BigInt(e.virtual_token_reserves));
        if (vt > 0) c.price = vq / vt;
        if (c.createPrice === 0) c.createPrice = c.price;
        c.reserveSol = sol(BigInt(e.real_quote_reserves));
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const amount = sol(BigInt(e.quote_amount));
        if (e.is_buy) {
          c.buySol += amount;
          if (e.user !== c.creator) c.buyers.add(e.user);
          else c.creatorBuySol += amount;
          c.recent.push({ slot: e.slot, signedSol: amount });
        } else {
          c.sellSol += amount;
          if (e.user === c.creator) c.creatorSold = true;
          c.recent.push({ slot: e.slot, signedSol: -amount });
        }
        while (c.recent.length > 0 && c.recent[0].slot < e.slot - 96) c.recent.shift();
      } else {
        coinFor(e.mint).complete = true;
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && sol(BigInt(f.quote_lamports)) >= 0.01) bigBuyMints.add(f.mint);
      if (f.side === 'sell' && bigBuyMints.has(f.mint)) completedTrips.add(f.mint);
    }
  }

  // Estimated net SOL from selling the whole position at the latest known reserves,
  // after the fallback curve fees and one tx fee. Used only as a pnl ratio signal.
  function sellValueSol(state: BotState, mint: string, tokens: bigint): number {
    const curve = state.curves.get(mint);
    if (curve === undefined || tokens === 0n) return 0;
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const t = Number(tokens);
    if (vt <= 0) return 0;
    const gross = (t * vq) / (vt + t) / LAMPORTS;
    const feeBps = state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback;
    const txFee = sol(state.txFeeLamports());
    return Math.max(0, gross * (1 - feeBps / 10_000) - txFee);
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot === null) firstSlot = slot;
      ingest(batch);

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell') pendingSell.add(p.order.mint);
        else pendingBuy.add(p.order.mint);
      }
      const soldNow = new Set<string>();

      // --- exits first: freeing a slot matters more than a new entry ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= orderCap) break;
        if (pendingSell.has(mint)) continue;
        const meta = held.get(mint) ?? {
          entrySlot: slot,
          peakPnl: 0,
          adds: 0,
          lastAddSlot: slot,
          stakeSol: sol(pos.cost_lamports),
          probe: false,
          buyFilledSol: sol(pos.cost_lamports),
        };
        held.set(mint, meta);
        const cost = sol(pos.cost_lamports);
        const value = sellValueSol(state, mint, pos.token_amount);
        const pnl = cost > 0 ? value / cost - 1 : 0;
        if (pnl > meta.peakPnl) meta.peakPnl = pnl;
        const c = coins.get(mint);
        const age = slot - meta.entrySlot;
        let exit = false;
        let urgent = false;
        if (meta.probe && age >= params.probeHoldSlots) exit = true;
        else if (c !== undefined && c.creatorSold) { exit = true; urgent = true; }
        else if (pnl <= params.stopLossPnl) { exit = true; urgent = true; }
        else if (pnl >= params.takeProfitPnl) exit = true;
        else if (meta.peakPnl >= params.trailArmPnl && pnl <= meta.peakPnl - params.trailGiveback) exit = true;
        else if (c !== undefined && age >= 3 && flowIn(c, slot, params.flowWindowSlots) <= params.reversalFlowSol) {
          exit = true; urgent = true;
        } else if (age >= params.extendHoldSlots) exit = true;
        else if (age >= params.maxHoldSlots && pnl < params.extendPnl) exit = true;
        else if (c !== undefined && slot - c.lastTradeSlot >= params.staleSlots && age >= params.staleSlots) exit = true;
        if (exit) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: urgent ? 10_000 : 3_000,
          });
          soldNow.add(mint);
          held.delete(mint);
        }
      }

      // --- pyramid into winners whose flow is still positive ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= orderCap) break;
        if (soldNow.has(mint) || pendingSell.has(mint) || pendingBuy.has(mint)) continue;
        const meta = held.get(mint);
        const c = coins.get(mint);
        if (meta === undefined || c === undefined || meta.probe) continue;
        if (meta.adds >= params.maxAdds) continue;
        if (slot - meta.lastAddSlot < params.addGapSlots) continue;
        if (meta.stakeSol >= params.maxTotalStakeSol) continue;
        const cost = sol(pos.cost_lamports);
        const pnl = cost > 0 ? sellValueSol(state, mint, pos.token_amount) / cost - 1 : 0;
        if (pnl < params.addTriggerPnl) continue;
        if (flowIn(c, slot, params.flowWindowSlots) <= 0) continue;
        const capSol = sol(state.maxBuyLamports(mint));
        const stake = Math.min(
          params.maxTotalStakeSol - meta.stakeSol,
          capSol * params.addFracOfCap,
          params.maxStakeSol,
        );
        if (stake < params.minStakeSol) continue;
        if (lamportsOf(stake) > state.freeCashLamports()) continue;
        orders.push({ side: 'buy', mint, quote_lamports: lamportsOf(stake), max_slippage_bps: params.buySlippageBps });
        meta.adds += 1;
        meta.lastAddSlot = slot;
        meta.stakeSol += stake;
      }

      // --- fresh entries, best flow first (mint name breaks ties deterministically) ---
      const openCount = state.committedPositionCount() - soldNow.size;
      const freeSlots = state.hello.caps.max_open_positions - openCount;
      if (freeSlots > 0 && orders.length < orderCap) {
        const candidates: { c: Coin; score: number; stake: number }[] = [];
        for (const c of coins.values()) {
          if (c.complete || pendingBuy.has(c.mint)) continue;
          if (slot - (entered.get(c.mint) ?? -Infinity) < params.reentryCooldownSlots) continue;
          if (state.positions.has(c.mint)) continue;
          if (c.createdSlot === null) continue;
          const age = slot - c.createdSlot;
          if (age < params.minAgeSlots || age > params.maxAgeSlots) continue;
          if (slot - c.lastTradeSlot > params.maxIdleSlots) continue;
          if (c.reserveSol < params.minReserveSol || c.reserveSol > params.maxReserveSol) continue;
          if (c.createPrice <= 0 || c.price <= 0) continue;
          const runup = c.price / c.createPrice;
          if (runup < params.minRunup || runup > params.maxRunup) continue;
          if (c.trades < params.minTrades || c.buyers.size < params.minBuyers) continue;
          if (c.creatorSold || c.creatorBuySol > params.maxCreatorBuySol) continue;
          if (c.buySol <= 0 || c.sellSol / c.buySol > params.maxSellFrac) continue;
          const flow = flowIn(c, slot, params.flowWindowSlots);
          if (flow < params.minFlowSol) continue;
          const capSol = sol(state.maxBuyLamports(c.mint));
          const stake = Math.min(capSol * params.stakeFracOfCap, params.maxStakeSol);
          if (stake < params.minStakeSol) continue;
          // Score: recent net flow scaled by how broad the buying is, per unit reserve.
          const score = (flow * (1 + Math.min(c.buyers.size, 12) / 6)) / Math.max(c.reserveSol, 1);
          candidates.push({ c, score, stake });
        }
        candidates.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));
        let taken = 0;
        for (const { c, stake } of candidates) {
          if (taken >= Math.min(freeSlots, params.maxEntriesPerBatch) || orders.length >= orderCap) break;
          if (lamportsOf(stake) > state.freeCashLamports()) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: lamportsOf(stake), max_slippage_bps: params.buySlippageBps });
          entered.set(c.mint, slot);
          held.set(c.mint, {
            entrySlot: slot,
            peakPnl: 0,
            adds: 0,
            lastAddSlot: slot,
            stakeSol: stake,
            probe: false,
            buyFilledSol: 0,
          });
          taken += 1;
        }
      }

      // --- guardrail pacing probe: only when behind the six-hour pace ---
      const elapsed = slot - firstSlot;
      const paceTarget = Math.min(
        params.targetTrips,
        Math.floor((elapsed / params.horizonSlots) * params.targetTrips),
      );
      const accounted = completedTrips.size + state.committedPositionCount();
      if (
        accounted < paceTarget &&
        slot - lastProbeSlot >= params.probeGapSlots &&
        orders.length < orderCap &&
        state.committedPositionCount() - soldNow.size < state.hello.caps.max_open_positions
      ) {
        let best: Coin | null = null;
        let bestScore = -Infinity;
        for (const c of coins.values()) {
          if (entered.has(c.mint) || c.complete || pendingBuy.has(c.mint)) continue;
          if (state.positions.has(c.mint) || completedTrips.has(c.mint)) continue;
          if (c.reserveSol < 1.2 || c.reserveSol > 80 || slot - c.lastTradeSlot > 2) continue;
          if (c.creatorSold) continue;
          if (sol(state.maxBuyLamports(c.mint)) < params.probeStakeSol) continue;
          // A probe still has to pay round-trip fees, so pick the strongest recent
          // net buying flow (per unit reserve) instead of the biggest old curve.
          const score = flowIn(c, slot, params.flowWindowSlots) / Math.max(c.reserveSol, 1);
          if (score <= 0) continue;
          if (score > bestScore || (score === bestScore && best !== null && c.mint < best.mint)) {
            best = c;
            bestScore = score;
          }
        }
        if (best !== null && lamportsOf(params.probeStakeSol) <= state.freeCashLamports()) {
          orders.push({
            side: 'buy',
            mint: best.mint,
            quote_lamports: lamportsOf(params.probeStakeSol),
            max_slippage_bps: 3_000,
          });
          entered.set(best.mint, slot);
          held.set(best.mint, {
            entrySlot: slot,
            peakPnl: 0,
            adds: 0,
            lastAddSlot: slot,
            stakeSol: params.probeStakeSol,
            probe: true,
            buyFilledSol: 0,
          });
          lastProbeSlot = slot;
        }
      }

      // Prune dead curves so the map stays small over a long window.
      if (coins.size > 4000) {
        for (const [mint, c] of coins) {
          if (!state.positions.has(mint) && slot - c.lastTradeSlot > 3000) coins.delete(mint);
        }
      }

      return orders;
    },
  };
}
