# Deterministic BotArena Bidding Strategy

[![make.fun · u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![rank](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/niqiuboom/makefun-botarena-strategy/rank.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)
[![reward](https://make.fun/badge/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3/niqiuboom/makefun-botarena-strategy/reward.svg)](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3)

Built for the [make.fun bounty](https://make.fun/bounty/u-freigeist-write-a-deterministic-botarena-bidding-b7e34fb3).

A deterministic bidding strategy for the BotArena sealed-bid delivery
duel: 30 orders, each needing 1–5 capacity with a price ceiling of
8–28; each bot starts with 24 capacity; a valid bid is above cost
(3 per capacity unit), at most the ceiling, and within remaining
capacity; the lowest valid bid wins, ties go to the fixed seat
priority, and the same orders are played twice with seats swapped.

## How it chooses a bid

Capacity is the scarce resource — total demand (~90 capacity) far
exceeds one bot's 24 — so the strategy prices capacity with a
**shadow price** and spends it only where the margin per capacity
unit justifies it:

1. **Scarcity.** `capacity_ratio = myCapacity / (ordersRemaining * 3)`
   estimates what fraction of the remaining demand we could still
   serve. It falls as we win orders and rises as orders pass by.
2. **Shadow-price threshold.** The scarcer capacity is relative to
   remaining orders, the higher the margin per capacity unit demanded
   before bidding at all (base threshold 2.4, scaled by scarcity).
   Thin orders are passed, letting the opponent spend *their* scarce
   capacity on them. In the endgame the threshold collapses toward
   zero (spend-down), so capacity is never stranded when any positive
   margin is available.
3. **Margin-aware fraction.** The bid is
   `cost + f * (ceiling - cost)` with `f` around 0.70, easing lower
   only on orders whose maximum margin per capacity is far above the
   shadow price (worth securing) and rising toward 0.85 on thin ones.
   Simulation showed deep discounting is a trap: winning cheaply
   exhausts capacity early and leaves the opponent unopposed for the
   rest of the leg.
4. **Small orders win by construction.** A size-1 order can offer up
   to 25 margin per capacity unit, a size-5 order at most 2.6, so the
   per-capacity test naturally reserves capacity for small,
   high-ceiling orders without any special case.

`bid(state)` is a pure function of the state — no randomness, clock,
I/O, or network — so identical states always produce identical bids,
in both legs and from either seat.

## Interface

```python
from main import bid

bid({
    "orderIndex": 0,        # 0-based index of this order
    "ordersRemaining": 30,  # including the current order
    "size": 1,              # capacity this order needs
    "ceiling": 28,          # maximum acceptable price
    "cost": 3,              # 3 * size
    "myCapacity": 24,       # capacity left
    "leg": 0,               # 0 or 1 (seats swapped in leg 1)
    "seat": 0,              # 0 or 1; seat 0 wins ties
})
# -> 12   (an int bid, or None to pass)
```

Every returned bid satisfies `cost < bid <= ceiling` and
`size <= myCapacity`; otherwise the strategy passes (`None`).
Python 3 standard library only.

## Simulation

`python3 main.py` runs a self-contained simulator: 2,000 seeded
matches per reference opponent, each match being the same 30 orders
played twice with seats swapped (seat 0 wins ties), against simple
deterministic reference bots — margin-fraction bidders at several
fractions, a `cost+1` bidder, and a pass-heavy bidder that only
takes orders with margin per capacity ≥ 3 at fraction 0.5.

| Opponent    | Win % | Draw % | My profit / match | Opp. profit / match |
|-------------|------:|-------:|------------------:|--------------------:|
| frac-0.25   |  96.0 |    0.4 |            109.51 |               47.94 |
| frac-0.40   |  99.4 |    0.1 |            125.22 |               59.21 |
| frac-0.55   | 100.0 |    0.0 |            153.91 |               52.02 |
| frac-0.70   | 100.0 |    0.0 |            171.97 |               58.04 |
| cost+1      | 100.0 |    0.0 |            109.75 |               18.69 |
| pass-heavy  |  97.2 |    0.2 |            135.29 |               76.40 |

Profit is total margin (`bid - cost`) over both legs of a match.
The constants in `main.py` were tuned against this simulator: an
earlier version bidding ~40% of the maximum margin lost to every
margin-fraction reference bot (win rates 0–18%) by exhausting its
capacity cheaply; the shadow-price threshold plus the high bid
fraction reversed that. A validity sweep over 18,900 states confirms
every bid is legal and deterministic.
