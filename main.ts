// Deterministic BotArena bidding strategy.
//
// Entrypoint contract: export bid(state) -> integer bid | null (pass).
// The strategy itself uses no network, no randomness and no clock: the same
// state always produces the same bid. The seeded PRNG below is used only by
// the offline simulator that runs when this file is executed directly.
//
// Auction model (see README.md):
//   - 30 orders per leg; each order consumes `size` (1-5) capacity.
//   - Each bot starts a leg with 24 capacity; fulfilment costs 3 per unit,
//     so an order's total `cost` is 3 * size in the simulator.
//   - A valid bid is an integer with cost < bid <= ceiling, placed only when
//     size <= myCapacity. Lowest valid bid wins; ties go to the lower seat.
//   - The match is played twice with seats swapped; profit is bid - cost.

// Tuned parameters. The simulator grid below pushes baseFraction and
// lateBoost to its boundary (0.85 / +0.16) against this opponent pool, which
// overfits to cheap opponents exhausting their capacity early. These values
// deliberately stay nearer the previously tuned base (fraction ~0.70, shadow
// ~2.4) with a moderate late drift, trading a little simulated profit for
// robustness against unseen selective or high-bidding opponents.
const PARAMS = {
  shadowBase: 2.4, // base shadow price: min acceptable margin per capacity unit
  baseFraction: 0.76, // base bid position within the ceiling-cost margin
  qualitySlope: 0.008, // bid slightly more aggressively on exceptional orders
  lateBoost: 0.1, // fraction drift as the leg progresses (cheap rivals fill up)
};
const SIM = { finalSeeds: 500, gridSeeds: 100, gridFirstSeed: 1000, finalFirstSeed: 100000 };

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function bidWithParams(state, p) {
  if (!state || typeof state !== "object") return null;
  const size = state.size;
  const ceiling = state.ceiling;
  const cost = state.cost;
  const myCapacity = state.myCapacity;
  if (!Number.isFinite(size) || !Number.isFinite(ceiling)) return null;
  if (!Number.isFinite(cost) || !Number.isFinite(myCapacity)) return null;

  const ordersRemaining = Number.isFinite(state.ordersRemaining)
    ? state.ordersRemaining
    : Number.isFinite(state.orderIndex)
      ? 30 - state.orderIndex
      : 30;
  const orderIndex = Number.isFinite(state.orderIndex)
    ? state.orderIndex
    : 30 - ordersRemaining;

  // Hard validity rules: never bid above the ceiling, never bid at or below
  // cost, and never bid on an order that does not fit in remaining capacity.
  if (size <= 0 || size > myCapacity || ceiling <= cost) return null;

  const margin = ceiling - cost;
  const marginPerCapacity = margin / size;
  const remaining = Math.max(1, ordersRemaining);
  const capacity = Math.max(1, myCapacity);

  // Shadow price of capacity. Remaining demand (ordersRemaining * mean size 3)
  // per unit of capacity measures scarcity: at the start of a leg it is
  // 30*3/24 = 3.75. When many future orders compete for little capacity the
  // shadow price rises and thin-margin orders are passed over; in the endgame
  // it decays towards zero so leftover capacity is spent down instead of
  // expiring unused.
  const scarcity = clamp((remaining * 3) / capacity / 3.75, 0, 1.4);
  const endFactor =
    remaining <= 1 ? 0 : remaining === 2 ? 0.35 : remaining === 3 ? 0.6 : remaining === 4 ? 0.8 : 1;
  const shadow = p.shadowBase * scarcity * endFactor;

  // Minimum acceptable bid: winning must earn at least the shadow price per
  // capacity unit consumed. If even the ceiling cannot pay that, pass.
  const minBid = Math.ceil(cost + Math.max(1, shadow * size));
  if (minBid > ceiling) return null;

  // Bid position inside the margin. The base fraction is deliberately high:
  // capacity (24) is far below total demand (~90), so an opponent who bids
  // cheaply fills up early and later orders are won uncontested. Exceptional
  // margin-per-capacity orders are worth contesting harder, so the fraction
  // falls as order quality rises above the typical ~3 per capacity unit.
  const progress = clamp(orderIndex / 29, 0, 1);
  let fraction =
    p.baseFraction -
    p.qualitySlope * Math.max(0, marginPerCapacity - 3) +
    p.lateBoost * progress;

  // Endgame spend-down: if capacity is abundant relative to the orders left,
  // stop protecting it and bid to actually win the remaining profitable work.
  const abundance = myCapacity / (remaining * 3);
  if (remaining <= 6 && abundance >= 0.55) fraction = Math.min(fraction, 0.38);
  else if (remaining <= 3 && abundance >= 0.35) fraction = Math.min(fraction, 0.3);
  fraction = clamp(fraction, 0.12, 0.92);

  let result = Math.round(cost + fraction * margin);
  result = clamp(result, minBid, ceiling);
  result = Math.floor(result);
  if (result <= cost) result = Math.floor(cost) + 1;
  if (result > ceiling) return null;
  return result;
}

// Public entrypoint. `leg` and `seat` are accepted for interface completeness;
// the strategy is intentionally seat-invariant (the arena resolves ties), so
// both legs of a seat-swapped match are played identically.
export function bid(state) {
  return bidWithParams(state, PARAMS);
}

export default bid;

// ---------------------------------------------------------------------------
// Offline simulator (only runs when this file is executed directly).
// ---------------------------------------------------------------------------

// Deterministic PRNG for simulation order streams only; never used by bid().
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateOrders(seed) {
  const rng = mulberry32(seed);
  const orders = [];
  for (let i = 0; i < 30; i++) {
    const size = 1 + Math.floor(rng() * 5); // 1-5
    const ceiling = 8 + Math.floor(rng() * 21); // 8-28
    orders.push({ size, ceiling, cost: 3 * size });
  }
  return orders;
}

function fractionBot(f) {
  return (s) => {
    if (s.size > s.myCapacity || s.ceiling <= s.cost) return null;
    return clamp(Math.round(s.cost + f * (s.ceiling - s.cost)), s.cost + 1, s.ceiling);
  };
}

function costPlusOneBot(s) {
  if (s.size > s.myCapacity || s.ceiling <= s.cost) return null;
  return s.cost + 1;
}

function passHeavyBot(s) {
  if (s.size > s.myCapacity || s.ceiling <= s.cost) return null;
  const marginPerCapacity = (s.ceiling - s.cost) / s.size;
  const late = s.ordersRemaining <= 4;
  if (marginPerCapacity < (late ? 1.5 : 3.5)) return null;
  const f = late ? 0.35 : 0.4;
  return clamp(Math.round(s.cost + f * (s.ceiling - s.cost)), s.cost + 1, s.ceiling);
}

const OPPONENTS = [
  ["margin-fraction 0.25", fractionBot(0.25)],
  ["margin-fraction 0.40", fractionBot(0.4)],
  ["margin-fraction 0.55", fractionBot(0.55)],
  ["margin-fraction 0.70", fractionBot(0.7)],
  ["cost+1", costPlusOneBot],
  ["pass-heavy", passHeavyBot],
];

function isValidBid(value, order, capacity) {
  return (
    Number.isInteger(value) &&
    value > order.cost &&
    value <= order.ceiling &&
    order.size <= capacity
  );
}

// One match = the same 30-order stream played twice, seats swapped.
function playMatch(ourParams, opponentFn, orders) {
  let usTotal = 0;
  let oppTotal = 0;
  let invalidUs = 0;
  for (let leg = 0; leg < 2; leg++) {
    const ourSeat = leg === 0 ? 0 : 1;
    let ourCapacity = 24;
    let oppCapacity = 24;
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i];
      const ourState = {
        orderIndex: i,
        ordersRemaining: orders.length - i,
        size: order.size,
        ceiling: order.ceiling,
        cost: order.cost,
        myCapacity: ourCapacity,
        leg,
        seat: ourSeat,
      };
      const oppState = {
        orderIndex: i,
        ordersRemaining: orders.length - i,
        size: order.size,
        ceiling: order.ceiling,
        cost: order.cost,
        myCapacity: oppCapacity,
        leg,
        seat: 1 - ourSeat,
      };
      const rawUs = bidWithParams(ourState, ourParams);
      if (rawUs !== null && !isValidBid(rawUs, order, ourCapacity)) invalidUs++;
      const usBid = isValidBid(rawUs, order, ourCapacity) ? rawUs : null;
      const rawOpp = opponentFn(oppState);
      const oppBid = isValidBid(rawOpp, order, oppCapacity) ? rawOpp : null;

      let winner = null;
      if (usBid !== null && oppBid !== null) {
        if (usBid < oppBid) winner = "us";
        else if (oppBid < usBid) winner = "opp";
        else winner = ourSeat === 0 ? "us" : "opp"; // seat priority on ties
      } else if (usBid !== null) winner = "us";
      else if (oppBid !== null) winner = "opp";

      if (winner === "us") {
        ourCapacity -= order.size;
        usTotal += usBid - order.cost;
      } else if (winner === "opp") {
        oppCapacity -= order.size;
        oppTotal += oppBid - order.cost;
      }
    }
  }
  return { us: usTotal, opp: oppTotal, invalidUs };
}

function evaluate(params, orderSets) {
  const rows = [];
  let invalidUs = 0;
  for (const [name, fn] of OPPONENTS) {
    let us = 0;
    let opp = 0;
    let wins = 0;
    let draws = 0;
    for (const orders of orderSets) {
      const r = playMatch(params, fn, orders);
      us += r.us;
      opp += r.opp;
      invalidUs += r.invalidUs;
      if (r.us > r.opp) wins++;
      else if (r.us === r.opp) draws++;
    }
    const n = orderSets.length;
    rows.push({
      name,
      usAvg: us / n,
      oppAvg: opp / n,
      diffAvg: (us - opp) / n,
      winRate: wins / n,
      drawRate: draws / n,
    });
  }
  const meanUs = rows.reduce((a, r) => a + r.usAvg, 0) / rows.length;
  const meanDiff = rows.reduce((a, r) => a + r.diffAvg, 0) / rows.length;
  const worstUs = Math.min(...rows.map((r) => r.usAvg));
  return { rows, meanUs, meanDiff, worstUs, invalidUs };
}

function gridSearch(orderSets) {
  const results = [];
  for (const baseFraction of [0.45, 0.55, 0.62, 0.7, 0.78, 0.85]) {
    for (const shadowBase of [0, 1.2, 2.4, 3.6, 5.0]) {
      for (const qualitySlope of [0, 0.015, 0.03, 0.045]) {
        for (const lateBoost of [-0.08, 0, 0.08, 0.16]) {
          const params = { shadowBase, baseFraction, qualitySlope, lateBoost };
          const ev = evaluate(params, orderSets);
          results.push({ params, meanUs: ev.meanUs, meanDiff: ev.meanDiff, worstUs: ev.worstUs });
        }
      }
    }
  }
  results.sort((a, b) => b.meanUs - a.meanUs || b.meanDiff - a.meanDiff);
  return results;
}

function validityScan() {
  let checked = 0;
  let invalid = 0;
  for (let size = 1; size <= 5; size++) {
    for (let ceiling = 8; ceiling <= 28; ceiling++) {
      for (const myCapacity of [0, 1, 2, 3, 5, 8, 13, 24]) {
        for (const orderIndex of [0, 7, 14, 21, 26, 29]) {
          for (const seat of [0, 1]) {
            for (const leg of [0, 1]) {
              const state = {
                orderIndex,
                ordersRemaining: 30 - orderIndex,
                size,
                ceiling,
                cost: 3 * size,
                myCapacity,
                leg,
                seat,
              };
              const snapshot = JSON.stringify(state);
              const first = bid(state);
              const second = bid({ ...state });
              checked++;
              if (first !== second) invalid++; // determinism
              if (JSON.stringify(state) !== snapshot) invalid++; // no mutation
              if (first !== null && !isValidBid(first, { size, ceiling, cost: 3 * size }, myCapacity)) {
                invalid++;
              }
            }
          }
        }
      }
    }
  }
  return { checked, invalid };
}

function fmt(x) {
  return x.toFixed(2);
}

function main() {
  console.log("BotArena deterministic bidding strategy");
  console.log(
    `params shadowBase=${PARAMS.shadowBase} baseFraction=${PARAMS.baseFraction} ` +
      `qualitySlope=${PARAMS.qualitySlope} lateBoost=${PARAMS.lateBoost}`,
  );

  const scan = validityScan();
  console.log(`validity scan: ${scan.checked} states checked, ${scan.invalid} invalid/non-deterministic`);

  if (SIM.gridSeeds > 0) {
    const gridSets = [];
    for (let i = 0; i < SIM.gridSeeds; i++) gridSets.push(generateOrders(SIM.gridFirstSeed + i));
    const ranked = gridSearch(gridSets);
    console.log(
      `grid search: ${ranked.length} parameter sets x ${SIM.gridSeeds} seeded matches x ` +
        `${OPPONENTS.length} opponents (both seatings per match); top 8 by mean profit:`,
    );
    for (const r of ranked.slice(0, 8)) {
      console.log(
        `  baseFraction=${r.params.baseFraction} shadowBase=${r.params.shadowBase} ` +
          `qualitySlope=${r.params.qualitySlope} lateBoost=${r.params.lateBoost} ` +
          `meanProfit=${fmt(r.meanUs)} meanDiff=${fmt(r.meanDiff)} worstOpponent=${fmt(r.worstUs)}`,
      );
    }
  }

  const finalSets = [];
  for (let i = 0; i < SIM.finalSeeds; i++) finalSets.push(generateOrders(SIM.finalFirstSeed + i));
  const ev = evaluate(PARAMS, finalSets);
  console.log(
    `final evaluation: ${SIM.finalSeeds} seeded matches per opponent ` +
      `(each match = 2 legs, seats swapped), profit per match:`,
  );
  console.log("| Opponent | Our profit | Opponent profit | Diff | Match win rate |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const r of ev.rows) {
    console.log(
      `| ${r.name} | ${fmt(r.usAvg)} | ${fmt(r.oppAvg)} | ${fmt(r.diffAvg)} | ${(r.winRate * 100).toFixed(1)}% |`,
    );
  }
  console.log(
    `| **Average** | **${fmt(ev.meanUs)}** | **${fmt(ev.rows.reduce((a, r) => a + r.oppAvg, 0) / ev.rows.length)}** | **${fmt(ev.meanDiff)}** | **${(ev.rows.reduce((a, r) => a + r.winRate, 0) / ev.rows.length * 100).toFixed(1)}%** |`,
  );
  console.log(`invalid bids by our strategy during evaluation: ${ev.invalidUs}`);
}

import { pathToFileURL } from "node:url";

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
