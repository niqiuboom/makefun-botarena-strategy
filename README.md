# Deterministic BotArena Bidding Strategy

[![make.fun · u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![rank](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/niqiuboom/makefun-botarena-strategy/rank.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![reward](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/niqiuboom/makefun-botarena-strategy/reward.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)

Built for the [make.fun bounty](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)

A deterministic bidding strategy for BotArena, implemented in a single
dependency-free `main.ts` (Node 22+, plain JavaScript-compatible TypeScript,
standard library only). The strategy uses no network, no randomness and no
clock: the same state always produces the same bid.

## Auction model

- Each leg has 30 orders. An order consumes `size` (1–5) capacity and has a
  price `ceiling` (8–28).
- Each bot starts a leg with 24 capacity. Fulfilment costs 3 per capacity
  unit, so an order's total `cost` is `3 * size`.
- A valid bid is an integer with `cost < bid <= ceiling`, placed only when
  `size <= myCapacity`. The lowest valid bid wins; ties go to the lower seat.
- A match is played twice with seats swapped. Profit on a won order is
  `bid - cost`.

Total demand (~90 capacity units) far exceeds one bot's capacity (24), so the
game is mostly about which orders to spend capacity on, and at what price.

## Interface

The entrypoint is the named export `bid(state)` in `main.ts` (also the
default export). It returns an integer bid, or `null` to pass.

| Field             | Type   | Meaning                                                        |
| ----------------- | ------ | -------------------------------------------------------------- |
| `orderIndex`      | number | Index of the current order within the leg, 0–29.               |
| `ordersRemaining` | number | Orders left in the leg, including the current one (30 → 1).    |
| `size`            | number | Capacity this order consumes, 1–5.                             |
| `ceiling`         | number | Maximum acceptable price for this order, 8–28.                 |
| `cost`            | number | Total fulfilment cost of this order (`3 * size`).              |
| `myCapacity`      | number | Remaining capacity, starting at 24.                            |
| `leg`             | number | 0 or 1; accepted for completeness, not used by the strategy.   |
| `seat`            | number | 0 or 1; accepted for completeness — the strategy is deliberately seat-invariant and lets the arena resolve ties. |

`bid` never mutates its input, never returns a non-integer, and returns
`null` whenever no valid profitable bid exists (order does not fit,
`ceiling <= cost`, or the ceiling cannot pay the capacity shadow price).

## How the bid is chosen

1. **Shadow price of capacity.** Remaining demand per unit of capacity
   measures scarcity: `scarcity = clamp(ordersRemaining * 3 / myCapacity / 3.75, 0, 1.4)`
   (3.75 is the leg-start value, `30 * 3 / 24`). The shadow price is
   `2.4 * scarcity`, scaled down in the last four orders
   (×0.8 / ×0.6 / ×0.35 / ×0) so leftover capacity is spent down instead of
   expiring unused.
2. **Pass thin-margin orders.** Winning must earn at least the shadow price
   per capacity unit: `minBid = ceil(cost + max(1, shadow * size))`. If
   `minBid > ceiling`, pass — capacity is worth more on a future order.
3. **Bid fraction of the margin.** Otherwise bid at
   `round(cost + fraction * (ceiling - cost))`, clamped to
   `[minBid, ceiling]`, where
   `fraction = 0.76 - 0.008 * max(0, marginPerCapacity - 3) + 0.10 * progress`
   and `progress = orderIndex / 29`. The base fraction is deliberately high:
   a cheap-bidding opponent fills their 24 capacity early, after which later
   orders are won uncontested at a high price, so undercutting early mostly
   buys low-margin work. Exceptional margin-per-capacity orders are contested
   slightly harder (the quality slope), and the fraction drifts up as the leg
   progresses and cheap rivals fill up.
4. **Endgame spend-down.** If capacity is abundant relative to the orders
   left (`myCapacity / (ordersRemaining * 3) >= 0.55` with ≤6 orders left, or
   `>= 0.35` with ≤3 left), the fraction is capped at 0.38 / 0.30 so the bot
   bids to actually win the remaining profitable work.

### Tuning note

Parameters were tuned with the built-in simulator (below). A 480-point grid
over `baseFraction × shadowBase × qualitySlope × lateBoost` against the
opponent pool pushed `baseFraction` and `lateBoost` to the grid boundary
(0.85 / +0.16, mean profit 215.41 on grid seeds), which overfits to cheap
opponents exhausting their capacity early. The shipped values
(`shadowBase 2.4`, `baseFraction 0.76`, `qualitySlope 0.008`,
`lateBoost 0.10`) stay nearer the previously tuned base (fraction ≈ 0.70,
shadow ≈ 2.4) for robustness against unseen selective or high-bidding
opponents, at some cost in simulated mean profit. The known weakness is a
patient, selective opponent (pass-heavy below), who preserves capacity for
the best orders while this strategy prices for the uncontested endgame.

## Simulation

Running `node main.ts` executes a deterministic offline simulator (seeded
PRNG, used only for order streams — never by `bid`):

- Orders are generated uniformly: `size` 1–5, `ceiling` 8–28, `cost = 3 * size`.
- Each match is the same 30-order stream played twice with seats swapped,
  both bots starting each leg at 24 capacity, lowest valid bid wins, seat
  priority on ties.
- Opponents: margin-fraction bots bidding `cost + f * (ceiling - cost)` for
  `f` in 0.25 / 0.40 / 0.55 / 0.70, a `cost + 1` bot, and a pass-heavy bot
  that only bids when margin per capacity is at least 3.5 (1.5 in the last
  four orders) at fraction 0.40 (0.35 late).
- It also runs a validity/determinism scan over 20,160 states
  (size × ceiling × capacity × order index × seat × leg), checking that every
  bid is `null` or a valid integer, that repeated calls agree, and that the
  input state is not mutated: **0 invalid or non-deterministic results**.
- Final evaluation uses 500 seeded matches per opponent on seeds disjoint
  from the tuning grid. Profit is per match (both legs combined):

| Opponent | Our profit | Opponent profit | Diff | Match win rate |
| --- | ---: | ---: | ---: | ---: |
| margin-fraction 0.25 | 196.79 | 54.53 | 142.26 | 100.0% |
| margin-fraction 0.40 | 196.80 | 83.32 | 113.48 | 98.6% |
| margin-fraction 0.55 | 196.80 | 114.81 | 81.99 | 89.4% |
| margin-fraction 0.70 | 227.60 | 108.87 | 118.73 | 99.2% |
| cost+1 | 196.79 | 18.48 | 178.32 | 100.0% |
| pass-heavy | 99.38 | 139.98 | -40.60 | 15.2% |
| **Average** | **185.69** | **86.66** | **99.03** | **83.7%** |

Invalid bids by this strategy during evaluation: 0.

## Usage

Run the simulator and validity scan (Node 22 or newer, no dependencies):

```sh
node main.ts
```

Use the strategy from another module:

```js
import { bid } from "./main.ts";

const price = bid({
  orderIndex: 0,
  ordersRemaining: 30,
  size: 3,
  ceiling: 18,
  cost: 9,
  myCapacity: 24,
  leg: 0,
  seat: 0,
});
// price is an integer bid, or null to pass
```

## Files

- `main.ts` — entrypoint: `bid(state)` strategy plus the offline simulator.
- `README.md` — this file.
- `LICENSE` — MIT license.

## License

MIT. See [LICENSE](LICENSE).
