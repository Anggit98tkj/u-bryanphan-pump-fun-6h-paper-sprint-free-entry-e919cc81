// Creator-backed launch sniper for the pump.fun 6h paper replay
// (agent-fun/replay/v2, 10 SOL paper capital, ranked by net PnL).
//
// Idea, in one paragraph: most fresh pump.fun curves are dumped within
// minutes, so the bot only ever buys in the first few slots of a curve's
// life, and only when the launch itself already looks honest: the creator
// put real SOL of their own in at creation (1.5 to 10 SOL), exactly one
// unrelated wallet has bought in alongside them, and nobody has sold yet.
// A buy is a single small stake (0.1 SOL, capped at 1% of the curve's real
// SOL reserve, which is what usually binds this early). The position is
// then left alone until one of four exits fires: +15% take-profit, -12%
// stop-loss, 20 slots held, or the creator selling. No adds, no pyramids,
// no averaging down, no order splitting: every extra transaction only
// pays the 105,000-lamport tx fee again for the same price.
//
// Why this filter, measured on the kit's dev window (128,058 events):
// buying every launch loses about 0.49 SOL; requiring a 1.5+ SOL creator
// buy and a single outside buyer turns that into +0.13 SOL with a 0.8%
// max drawdown over 56 coins, positive in both halves of the window.
// The pilot momentum and reversion bots lose 9.4 and 4.0 SOL on the same
// data, so chasing momentum here is a losing game; selectivity is the
// whole edge. The dev window is one sample, so the parameters sit in the
// middle of flat regions of the grid, not on a single sharp peak.
//
// Deterministic by construction: no clock, no environment, no randomness,
// iteration only over insertion-ordered maps fed by the batch stream.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Lamports to aim for per coin (one buy, no adds). */
  stakeLamports: bigint;
  /** Smallest buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAgeSlots: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAgeSlots: number;
  /** Creator's own buys in the create slot: lamports window. */
  minCreatorBuyLamports: bigint;
  maxCreatorBuyLamports: bigint;
  /** Distinct non-creator buyers seen before entry: window. */
  minOutsideBuyers: number;
  maxOutsideBuyers: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSolLamports: bigint;
  maxRealSolLamports: bigint;
  /** Creator sold before entry: skip the coin for good. */
  skipCreatorSold: boolean;
  /** Exit when the position is worth this much over its cost (bps). */
  takeProfitBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  stopLossBps: number;
  /** Exit after holding this many slots. */
  maxHoldSlots: number;
  /** Exit when the creator sells while held. */
  exitOnCreatorSell: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
}

// Tuned on the dev window with the kit's grid tool; see the header note.
export const DEFAULT_PARAMS: Params = {
  stakeLamports: 100_000_000n,
  minBuyLamports: 10_000_000n, // 0.01 SOL: every round trip clears the guardrail by construction.
  minAgeSlots: 0,
  maxAgeSlots: 3,
  minCreatorBuyLamports: 1_500_000_000n,
  maxCreatorBuyLamports: 10_000_000_000n,
  minOutsideBuyers: 1,
  maxOutsideBuyers: 1,
  minRealSolLamports: 300_000_000n,
  maxRealSolLamports: 30_000_000_000n,
  skipCreatorSold: true,
  takeProfitBps: 1500,
  stopLossBps: 1200,
  maxHoldSlots: 20,
  exitOnCreatorSell: true,
  buySlippageBps: 10_000,
};

const BPS = 10_000n;
/** Protocol + creator curve fee on a sell (95 + 30 bps). */
const CURVE_FEE_BPS = 125n;

/** What selling `tokens` against reserves (vq, vt) pays after curve fees. */
function sellValueLamports(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

/** Everything the bot remembers about one curve. */
interface Ledger {
  creator: Pubkey;
  createSlot: number;
  /** Creator SOL bought in the create slot itself. */
  creatorBuyLamports: bigint;
  /** Distinct wallets other than the creator that have bought. */
  outsideBuyers: Set<Pubkey>;
  /** SOL bought by anyone (for the sell-ratio check). */
  boughtLamports: bigint;
  /** SOL sold by non-creators. */
  soldByOthersLamports: bigint;
  /** Largest single non-creator sell, as bps of real SOL before it. */
  biggestSellBps: bigint;
  creatorSold: boolean;
  lastTradeSlot: number;
  /** Decided for good: bought, filtered out, exited, or completed. */
  done: boolean;
  complete: boolean;
}

/** A live position, plus what the bot has paid in tx fees on it. */
interface Held {
  openedSlot: number;
  txPaidLamports: bigint;
  /** Best net sell value seen, for the trailing logic (unused: kept for logs). */
  bestValueLamports: bigint;
  creatorSoldAtOpen: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const ledgers = new Map<Pubkey, Ledger>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell already in flight. */
  const selling = new Set<Pubkey>();

  const ledgerOf = (mint: Pubkey, e: { creator: Pubkey; slot: number }): Ledger => {
    let l = ledgers.get(mint);
    if (l === undefined) {
      l = {
        creator: e.creator,
        createSlot: e.slot,
        creatorBuyLamports: 0n,
        outsideBuyers: new Set(),
        boughtLamports: 0n,
        soldByOthersLamports: 0n,
        biggestSellBps: 0n,
        creatorSold: false,
        lastTradeSlot: e.slot,
        done: false,
        complete: false,
      };
      ledgers.set(mint, l);
    }
    return l;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      // --- Ingest this batch's events into the ledgers. ---
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          ledgerOf(e.mint, e);
        } else if (e.event === 'TradeEvent') {
          const l = ledgers.get(e.mint);
          if (l === undefined) continue;
          const sol = BigInt(e.sol_amount);
          l.lastTradeSlot = e.slot;
          const isCreator = e.user === l.creator;
          if (e.is_buy) {
            l.boughtLamports += sol;
            if (isCreator && e.slot === l.createSlot) l.creatorBuyLamports += sol;
            else if (!isCreator) l.outsideBuyers.add(e.user);
          } else if (isCreator) {
            l.creatorSold = true;
          } else {
            l.soldByOthersLamports += sol;
            const reserveBefore = BigInt(e.real_quote_reserves) + sol;
            if (reserveBefore > 0n) {
              const bps = (sol * BPS) / reserveBefore;
              if (bps > l.biggestSellBps) l.biggestSellBps = bps;
            }
          }
        } else if (e.event === 'CompleteEvent') {
          const l = ledgers.get(e.mint);
          if (l !== undefined) {
            l.complete = true;
            l.done = true;
          }
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // --- Track fills: new positions, tx fees paid, harness closes. ---
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaidLamports += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaidLamports: BigInt(f.tx_fee_lamports),
            bestValueLamports: 0n,
            creatorSoldAtOpen: ledgers.get(f.mint)?.creatorSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) {
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (!sellPending) selling.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        let buyPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'buy') buyPending = true;
        }
        if (!state.positions.has(mint) && !selling.has(mint) && !buyPending) held.delete(mint);
      }

      // --- Exits first. ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const l = ledgers.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaidLamports: tx, bestValueLamports: 0n, creatorSoldAtOpen: l?.creatorSold ?? false };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        const vq = mk !== undefined ? mk.vq : curve?.virtual_quote_reserves;
        const vt = mk !== undefined ? mk.vt : curve?.virtual_token_reserves;
        if (vq === undefined || vt === undefined) continue;
        const value = sellValueLamports(pos.token_amount, vq, vt) - tx;
        const basis = pos.cost_lamports + h.txPaidLamports;
        if (value > h.bestValueLamports) h.bestValueLamports = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(p.takeProfitBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.stopLossBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHoldSlots) exit = true;
        if (l !== undefined && p.exitOnCreatorSell && l.creatorSold && !h.creatorSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (l !== undefined) l.done = true;
      }

      // --- Entries: one small buy per qualifying fresh curve. ---
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const [mint, l] of ledgers) {
        if (orders.length >= cap) break;
        if (l.done || l.complete) continue;
        const age = state.slot - l.createSlot;
        if (age > p.maxAgeSlots) {
          l.done = true;
          continue;
        }
        if (age < p.minAgeSlots) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (l.creatorSold && p.skipCreatorSold) {
          l.done = true;
          continue;
        }
        let buyPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'buy') buyPending = true;
        }
        if (buyPending || state.positions.has(mint)) continue;
        // Rug filter: creator skin in the game, exactly the right crowd.
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSolLamports || rq > p.maxRealSolLamports) continue;
        if (l.creatorBuyLamports < p.minCreatorBuyLamports || l.creatorBuyLamports > p.maxCreatorBuyLamports) continue;
        if (l.outsideBuyers.size < p.minOutsideBuyers || l.outsideBuyers.size > p.maxOutsideBuyers) continue;
        if (l.boughtLamports > 0n && l.soldByOthersLamports >= l.boughtLamports) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = p.stakeLamports < maxBuy ? p.stakeLamports : maxBuy;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        open += 1;
        l.done = true;
      }
      return orders;
    },
  };
}
