"""Deterministic BotArena bidding strategy.

Game (as specified): 30 orders, each needs 1-5 capacity with a price
ceiling of 8-28. Each bot starts with 24 capacity. A valid bid is
strictly above cost (3 per capacity unit), at most the ceiling, and
requires enough remaining capacity. The lowest valid bid wins; equal
bids are settled by fixed seat priority. The same orders are played
twice with seats swapped.

How the bid is chosen
---------------------
Total demand (~30 orders x ~3 capacity = ~90) far exceeds one bot's
24 capacity, so capacity -- not orders -- is the scarce resource.
The strategy therefore prices capacity with a *shadow price* and
only spends it where the margin per capacity unit justifies it:

1. Scarcity: ``capacity_ratio = myCapacity / (ordersRemaining * 3)``
   estimates what fraction of the remaining demand we could still
   serve. Early on it is ~24/90 = 0.27; it falls as we win orders
   and rises as orders pass us by.
2. Shadow price: the scarcer capacity is relative to remaining
   orders, the higher the margin per capacity unit we demand
   (``min_mpc``). In the endgame, when capacity would otherwise be
   stranded, the threshold collapses toward zero (spend-down), so
   any positive margin is taken.
3. Margin-aware fraction: we bid ``cost + f * (ceiling - cost)``.
   Orders with a high maximum margin per capacity (typically small
   orders with a high ceiling) are worth securing, so ``f`` is
   *lower* there -- we bid aggressively and still keep a fat margin
   per capacity unit. Orders whose best possible margin per
   capacity is thin get a *high* ``f`` (we only win them if the
   opponent bids high or passes) or are passed outright when
   capacity is scarce.
4. Small orders are systematically favoured by this rule without
   any special case: a size-1 order can offer up to 25 margin per
   capacity unit, a size-5 order at most 2.6, so the per-capacity
   test naturally reserves capacity for the profitable orders.

The function is a pure function of the state dict: no randomness,
no clock, no I/O, no network. Same state in, same bid out, in both
legs and from either seat (seat is intentionally ignored -- bidding
one unit lower to break ties would surrender margin on every order
to win the rare exact tie).

Tuning note (from the built-in simulator): a first version bidding
~40% of the maximum margin won orders cheaply, exhausted its
capacity early, and left the opponent unopposed for the rest of the
leg -- it lost heavily to every margin-fraction reference bot.
Because capacity is scarce for *both* bots and orders are plentiful,
discounting deeply is a mistake: losing a thin order costs little
(the opponent spends scarce capacity on it), while winning a fat
order at a high fraction pays several times more per capacity unit.
The constants below were therefore tuned by simulation toward a
high bid fraction (~0.7 of max margin, easing off only on the very
fattest orders) and a demanding base threshold of 2.4 margin per
capacity unit (before the spend-down easing below), which in
practice reserves capacity for size-1/2
orders and high-ceiling size-3 orders until the endgame spend-down.
"""

# --- Tunable constants (v2, tuned by simulation) ----------------------
AVG_SIZE = 3.0          # expected capacity per remaining order
BASE_MIN_MPC = 2.4      # margin/capacity demanded at opening scarcity
SCARCITY_POWER = 0.9    # how fast the threshold rises as capacity thins
BASE_FRACTION = 0.70    # bid fraction of max margin at mpc == min_mpc
FRACTION_SLOPE = 0.08   # fraction reduction per doubling of mpc headroom
MIN_FRACTION = 0.30
MAX_FRACTION = 0.85


def _clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def bid(state):
    """Return an int bid, or None to pass.

    state keys: orderIndex, ordersRemaining, size, ceiling, cost,
    myCapacity, leg, seat.
    """
    size = state["size"]
    ceiling = state["ceiling"]
    cost = state["cost"]
    capacity = state["myCapacity"]
    remaining = max(1, state["ordersRemaining"])

    # Hard validity rules.
    if size > capacity or ceiling <= cost:
        return None

    max_margin = ceiling - cost
    mpc_max = max_margin / size  # best margin per capacity unit

    # Scarcity of capacity relative to remaining demand. The opening
    # ratio 24 / (30 * 3) ~= 0.267 anchors the shadow price.
    capacity_ratio = capacity / (remaining * AVG_SIZE)
    opening_ratio = 24.0 / (30.0 * AVG_SIZE)
    scarcity = opening_ratio / max(capacity_ratio, 1e-9)

    # Endgame spend-down: if we could serve (almost) every remaining
    # order, stranded capacity is worthless, so accept anything.
    # spend_down goes 0 -> 1 as capacity covers the remaining demand.
    spend_down = _clamp(capacity_ratio / 0.9, 0.0, 1.0)
    min_mpc = BASE_MIN_MPC * (scarcity ** SCARCITY_POWER)
    min_mpc *= (1.0 - 0.92 * spend_down)
    # Last orders: never strand capacity on principle.
    if remaining <= 2:
        min_mpc = min(min_mpc, 0.05)

    if mpc_max < min_mpc:
        return None  # keep capacity for a better order

    # Margin-aware fraction: the more headroom above the shadow
    # price, the more aggressively (lower fraction) we bid to secure
    # the order; thin orders are bid high or not at all.
    import math
    headroom = math.log2(max(mpc_max / max(min_mpc, 1e-9), 1.0))
    fraction = BASE_FRACTION - FRACTION_SLOPE * headroom
    # When capacity is plentiful late, compete harder for what is left.
    fraction -= 0.10 * spend_down
    fraction = _clamp(fraction, MIN_FRACTION, MAX_FRACTION)

    value = int(cost + fraction * max_margin)
    # Enforce validity exactly: cost < bid <= ceiling.
    value = max(cost + 1, min(ceiling, value))
    # Final guard: the realised margin per capacity must still clear
    # a (slightly relaxed) shadow price, else pass.
    if (value - cost) / size < 0.7 * min_mpc and remaining > 2:
        return None
    return value


# --- Self-contained simulator (not used by bid) -----------------------
def _reference_bots():
    """Simple deterministic reference opponents."""
    def frac_bot(f):
        def _bot(state):
            if state["size"] > state["myCapacity"]:
                return None
            if state["ceiling"] <= state["cost"]:
                return None
            v = int(state["cost"] + f * (state["ceiling"] - state["cost"]))
            return max(state["cost"] + 1, min(state["ceiling"], v))
        return _bot

    def cost_plus_one(state):
        if state["size"] > state["myCapacity"]:
            return None
        if state["cost"] + 1 > state["ceiling"]:
            return None
        return state["cost"] + 1

    def pass_heavy(state):
        if state["size"] > state["myCapacity"]:
            return None
        if state["ceiling"] <= state["cost"]:
            return None
        if (state["ceiling"] - state["cost"]) / state["size"] < 3.0:
            return None
        v = int(state["cost"] + 0.5 * (state["ceiling"] - state["cost"]))
        return max(state["cost"] + 1, min(state["ceiling"], v))

    return {
        "frac-0.25": frac_bot(0.25),
        "frac-0.40": frac_bot(0.40),
        "frac-0.55": frac_bot(0.55),
        "frac-0.70": frac_bot(0.70),
        "cost+1": cost_plus_one,
        "pass-heavy": pass_heavy,
    }


def _play_leg(orders, me, opp, my_seat, leg):
    """Play one leg; seat 0 wins ties. Returns (my_profit, opp_profit)."""
    caps = [24, 24]  # indexed by seat
    bots = [None, None]
    bots[my_seat] = me
    bots[1 - my_seat] = opp
    profits = [0, 0]
    for i, (size, ceiling) in enumerate(orders):
        bids = []
        for seat in (0, 1):
            state = {
                "orderIndex": i,
                "ordersRemaining": len(orders) - i,
                "size": size,
                "ceiling": ceiling,
                "cost": 3 * size,
                "myCapacity": caps[seat],
                "leg": leg,
                "seat": seat,
            }
            b = bots[seat](state)
            # Validate exactly as the rules state.
            if b is not None and not (3 * size < b <= ceiling
                                      and size <= caps[seat]):
                b = None
            bids.append(b)
        valid = [(b, seat) for seat, b in enumerate(bids) if b is not None]
        if not valid:
            continue
        win_bid, win_seat = min(valid, key=lambda t: (t[0], t[1]))
        caps[win_seat] -= size
        profits[win_seat] += win_bid - 3 * size
    return profits[my_seat], profits[1 - my_seat]


def simulate(trials=2000, seed=20261227):
    import random
    rng = random.Random(seed)
    results = {}
    for name, opp in _reference_bots().items():
        wins = draws = 0
        my_total = opp_total = 0
        for _ in range(trials):
            orders = [(rng.randint(1, 5), rng.randint(8, 28))
                      for _ in range(30)]
            # Same orders twice, seats swapped.
            a = _play_leg(orders, bid, opp, my_seat=0, leg=0)
            b = _play_leg(orders, bid, opp, my_seat=1, leg=1)
            mine, theirs = a[0] + b[0], a[1] + b[1]
            my_total += mine
            opp_total += theirs
            if mine > theirs:
                wins += 1
            elif mine == theirs:
                draws += 1
        results[name] = {
            "win_rate": wins / trials,
            "draw_rate": draws / trials,
            "my_profit_per_match": my_total / trials,
            "opp_profit_per_match": opp_total / trials,
        }
    return results


if __name__ == "__main__":
    # Determinism self-check: identical state -> identical bid.
    probe = {"orderIndex": 0, "ordersRemaining": 30, "size": 1,
             "ceiling": 28, "cost": 3, "myCapacity": 24,
             "leg": 0, "seat": 0}
    assert bid(probe) == bid(dict(probe))
    assert bid({**probe, "size": 5, "ceiling": 10, "cost": 15}) is None
    print("determinism + validity checks: ok")
    print(f"{'opponent':<12} {'win%':>6} {'draw%':>6} "
          f"{'my profit':>10} {'opp profit':>11}")
    for name, r in simulate().items():
        print(f"{name:<12} {r['win_rate']*100:6.1f} "
              f"{r['draw_rate']*100:6.1f} "
              f"{r['my_profit_per_match']:10.2f} "
              f"{r['opp_profit_per_match']:11.2f}")
