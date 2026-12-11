// Unit tests for the strategy's decision logic, driving BotState by hand.
// Run: node --test tests/strategy.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotState, type Batch, type Hello } from '../vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';

const MINT = '7xKzTG6ZpQvR2nW8yB4cD9eF3gH5jK6mN8pQ2rS4tU6v';
const CREATOR = '9aB3cD5eF7gH9jK2mN4pQ6rS8tU1vW3xY5zA7bC9dE2f';

function hello(): Hello {
  return {
    type: 'hello',
    protocol: 'agent-fun/replay/v2',
    seed: '42',
    universe: {
      program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      quote: 'SOL',
      mayhem: 'excluded',
      exclude_cashback: true,
      sample: { hash: 'sha256', modulus: 16, residue: 0 },
    },
    capital: { lamports: '10000000000' },
    caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
    latency_slots: 2,
    fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
  };
}

function createEvent(slot: number): any {
  return {
    event: 'CreateEvent', slot, signature: 'sig', block_time: null, chain_seq: 0,
    name: 'T', symbol: 'T', uri: '', mint: MINT, bonding_curve: CREATOR, user: CREATOR, creator: CREATOR,
    timestamp: '0', virtual_token_reserves: '1073000000000000', virtual_sol_reserves: '30000000000',
    real_token_reserves: '793100000000000', token_total_supply: '1000000000000000',
    token_program: CREATOR, is_mayhem_mode: false, is_cashback_enabled: false,
    quote_mint: '11111111111111111111111111111111', virtual_quote_reserves: '30000000000',
    creator_fee_bps: '30', is_holder_reward: false, depth: 0,
  };
}

// A buy that lifts the real reserve to `reserveSol` (virtual quote = 30 + reserve).
function tradeEvent(slot: number, user: string, solAmount: number, reserveSol: number, isBuy = true): any {
  const vq = BigInt(Math.round((30 + reserveSol) * 1e9));
  // keep price ratio = ((30+reserve)/30)^2 by shrinking virtual tokens accordingly
  const vt = BigInt(Math.round(1073000000000000 * 30 / (30 + reserveSol)));
  return {
    event: 'TradeEvent', slot, signature: 'sig', block_time: null, chain_seq: slot,
    mint: MINT, sol_amount: String(Math.round(solAmount * 1e9)), token_amount: '1000000',
    is_buy: isBuy, user, timestamp: '0',
    virtual_sol_reserves: vq.toString(), virtual_token_reserves: vt.toString(),
    real_sol_reserves: String(Math.round(reserveSol * 1e9)), real_token_reserves: '700000000000000',
    fee_recipient: CREATOR, fee_basis_points: '95', fee: '0', creator: CREATOR,
    creator_fee_basis_points: '30', creator_fee: '0', track_volume: false,
    total_unclaimed_tokens: '0', total_claimed_tokens: '0', current_sol_volume: '0',
    last_update_timestamp: '0', ix_name: 'buy', mayhem_mode: false,
    cashback_fee_basis_points: '0', cashback: '0', buyback_fee_basis_points: '0', buyback_fee: '0',
    shareholders: [], quote_mint: '11111111111111111111111111111111',
    quote_amount: String(Math.round(solAmount * 1e9)),
    virtual_quote_reserves: vq.toString(), real_quote_reserves: String(Math.round(reserveSol * 1e9)),
    holder_rewards_bps: '0', holder_rewards: '0', creator_fee_unclaimed: '0',
  };
}

function batch(seq: number, slot: number, events: any[], positions: any[] = []): Batch {
  return {
    type: 'batch', seq, slot, events, marks: [], fills: [],
    account: { cash_lamports: '10000000000', positions },
  };
}

const buyers = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'].map((s) => s.padEnd(40, 'x').replace(/[^1-9A-HJ-NP-Za-km-z]/g, 'A'));

function driveToEntry() {
  const state = new BotState(hello());
  const bot = createStrategy(DEFAULT_PARAMS);
  const feed = (b: Batch) => { state.applyBatch(b); return bot.onBatch(state, b); };
  feed(batch(0, 100, [createEvent(100)]));
  // six distinct buyers lift the reserve to 3.2 SOL over slots 101..103
  let orders: any = [];
  orders = feed(batch(1, 101, [tradeEvent(101, buyers[0], 0.8, 0.8), tradeEvent(101, buyers[1], 0.8, 1.6)]));
  orders = feed(batch(2, 102, [tradeEvent(102, buyers[2], 0.8, 2.4), tradeEvent(102, buyers[3], 0.4, 2.8)]));
  orders = feed(batch(3, 103, [tradeEvent(103, buyers[4], 0.2, 3.0), tradeEvent(103, buyers[5], 0.2, 3.2)]));
  return { state, bot, feed, orders };
}

test('no buy before the momentum filter is met', () => {
  const state = new BotState(hello());
  const bot = createStrategy(DEFAULT_PARAMS);
  const b0 = batch(0, 100, [createEvent(100)]);
  state.applyBatch(b0);
  assert.deepEqual(bot.onBatch(state, b0), []);
  const b1 = batch(1, 101, [tradeEvent(101, buyers[0], 0.5, 0.5)]);
  state.applyBatch(b1);
  assert.deepEqual(bot.onBatch(state, b1), []);
});

test('buys once broad net buying lifts the curve into the band', () => {
  const { orders } = driveToEntry();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'buy');
  assert.equal(orders[0].mint, MINT);
  // stake is the per-order cap: 1% of the 3.2 SOL real reserve
  assert.equal(orders[0].quote_lamports, 32_000_000n);
});

test('creator selling forces an exit of a held position', () => {
  const { feed } = driveToEntry();
  const pos = [{ mint: MINT, token_amount: '1000000000', cost_lamports: '32000000' }];
  const orders: any = feed(batch(4, 104, [tradeEvent(104, CREATOR, 0.1, 3.1, false)], pos));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'sell');
  assert.equal(orders[0].max_slippage_bps, 10_000);
});

test('deterministic: identical batch stream gives identical orders', () => {
  const a = driveToEntry().orders;
  const b = driveToEntry().orders;
  assert.deepEqual(
    a.map((o: any) => ({ ...o, quote_lamports: String(o.quote_lamports) })),
    b.map((o: any) => ({ ...o, quote_lamports: String(o.quote_lamports) })),
  );
});

test('never returns more orders than the hello batch cap', () => {
  const { state, bot } = driveToEntry();
  const b = batch(9, 200, []);
  state.applyBatch(b);
  const orders: any = bot.onBatch(state, b);
  assert.ok(orders.length <= state.hello.caps.max_orders_per_batch);
});
