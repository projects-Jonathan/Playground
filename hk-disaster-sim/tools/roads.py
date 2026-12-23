"""Roads and road tunnels (Transport Department, Road Network 2nd generation).

  python -m pip install --no-deps --target data-raw/pylib pyogrio certifi
  python tools/roads.py        # downloads 17 MB, writes data-raw/roads.npz

The data are centre lines with a level: 0 on the ground, 1 and up on bridges, below 0 in tunnels.
Widths are not in it; they are estimated from the kind of road.
"""
import heapq, sys, urllib.request, warnings
from pathlib import Path
import numpy as np
from scipy import ndimage as nd

RAW = Path(__file__).resolve().parent.parent / "data-raw"
URL = "https://static.data.gov.hk/td/road-network-v2/RdNet_IRNP.gdb.zip"


def lines(wkb):
    """The parts of a WKB (multi)line string as arrays of x, y."""
    b, out = memoryview(wkb), []

    def one(o):
        kind, n = np.frombuffer(b, "<u4", 2, o + 1)
        dim = 2 + (kind // 1000 in (1, 2)) + 2 * (kind // 1000 == 3) + bool(kind & 0x80000000)
        o, kind = o + 9, kind % 1000 & 0xff
        if kind == 5:
            for _ in range(n):
                o = one(o)
            return o
        out.append(np.frombuffer(b, "<f8", n * dim, o).reshape(n, dim)[:, :2])
        return o + n * dim * 8
    one(0)
    return out


def thin(p, tol=0.3):
    """Leave out points that hardly bend the line."""
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    k = np.unique(np.r_[0, np.searchsorted(s, np.arange(1, s[-1], 1.0)), len(p) - 1])
    p = p[k]
    keep, todo = {0, len(p) - 1}, [(0, len(p) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        d, q = p[b] - p[a], p[a + 1:b] - p[a]
        l = np.hypot(*d)
        e = np.abs(q[:, 0] * d[1] - q[:, 1] * d[0]) / l if l > 0.01 else np.hypot(*q.T)
        m = int(e.argmax())
        if e[m] > tol:
            keep.add(a + 1 + m)
            todo += [(a, a + 1 + m), (a + 1 + m, b)]
    return p[sorted(keep)]


CELL, FINE, STEP = 5, 2.5, 4.0  # ground grid, deck grid, distance between samples along a road
GRADE, HEAD = 0.07, 6.0  # steepest ramp; height of a tunnel entrance


class Network:
    """The roads in and around one block of the map, as samples every few metres that know their neighbours."""

    def __init__(self, west, south, east, north):
        d = np.load(RAW / "roads.npz")
        p, first = d["p"], d["first"]
        lo, hi = np.minimum.reduceat(p, first[:-1]), np.maximum.reduceat(p, first[:-1])
        use = np.nonzero((lo[:, 0] < east) & (hi[:, 0] > west) & (lo[:, 1] < north) & (hi[:, 1] > south))[0]
        self.level, self.width = d["level"][use].astype(int), d["width"][use]
        pts, self.line, self.runs, n = [], [], [], 0
        for k, i in enumerate(use):
            q = p[first[i]:first[i + 1]]
            s = np.r_[0, np.cumsum(np.hypot(*np.diff(q, axis=0).T))]
            t = np.linspace(0, s[-1], max(2, int(s[-1] / STEP) + 1))
            pts.append(np.c_[np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])])
            self.runs.append((n, n + len(t))); self.line.append(np.full(len(t), k)); n += len(t)
        self.p = np.concatenate(pts) if pts else np.zeros((0, 2))
        self.line = np.concatenate(self.line) if pts else np.zeros(0, int)
        self.at = self.level[self.line] if pts else np.zeros(0, int)
        self.ends = {}
        for a, b in self.runs:
            for i in (a, b - 1):
                self.ends.setdefault((round(self.p[i, 0]), round(self.p[i, 1])), []).append(i)

    def near(self, i):
        """Neighbouring samples and their distance: along the line, and across a junction."""
        a, b = self.runs[self.line[i]]
        for j in (i - 1, i + 1):
            if a <= j < b:
                yield j, float(np.hypot(*(self.p[i] - self.p[j])))
        if i in (a, b - 1):
            for j in self.ends[round(self.p[i, 0]), round(self.p[i, 1])]:
                if j != i:
                    yield j, 0.0

    def spread(self, start, allowed, step):
        """Carry heights along the roads. step(sample, height, distance) -> new height or None to stop."""
        best, todo = dict(start), [(0.0, i, h) for i, h in start.items()]
        heapq.heapify(todo)
        done = set()
        while todo:
            d, i, h = heapq.heappop(todo)
            if i in done:
                continue
            done.add(i); best[i] = h
            for j, l in self.near(i):
                if j in done or not allowed[j]:
                    continue
                g = step(j, h, l)
                if g is not None:
                    heapq.heappush(todo, (d + l, j, g))
        return {i: best[i] for i in done}


def decks(sheets, load, west, north, shape):
    """Height (dm) of the highest bridge surface on a 2.5 m grid, and which model it belongs to."""
    rows, cols = shape[0] * 2, shape[1] * 2
    top, own, names = np.full((rows, cols), -999, np.int16), np.full((rows, cols), -1, np.int32), {}
    rng = np.random.default_rng(1)
    for sheet in sheets:
        for name, v, f in load(sheet):
            if name in names or v[:, 0].max() < west or v[:, 0].min() > west + shape[1] * CELL or v[:, 1].min() > north or v[:, 1].max() < north - shape[0] * CELL:
                continue
            names[name] = len(names)
            t = (v - [west, north, 0]).astype(np.float32)[f]
            c = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
            a = np.linalg.norm(c, axis=1) / 2
            m = (a > 0.05) & (np.abs(c[:, 2]) / 2 > 0.7 * a)
            t, a = t[m], a[m]
            i = np.repeat(np.arange(len(t)), np.minimum(np.ceil(a / 2).astype(int) + 1, 3000))
            r1, r2 = np.sqrt(rng.random(len(i), np.float32))[:, None], rng.random(len(i), np.float32)[:, None]
            q = t[i, 0] * (1 - r1) + t[i, 1] * r1 * (1 - r2) + t[i, 2] * r1 * r2
            r, c, h = (-q[:, 1] / FINE).astype(int), (q[:, 0] / FINE).astype(int), np.round(q[:, 2] * 10).astype(np.int16)
            m = (r >= 0) & (c >= 0) & (r < rows) & (c < cols)
            r, c, h = r[m], c[m], h[m]
            m = h > top[r, c]
            r, c, h = r[m], c[m], h[m]
            o = np.argsort(h)
            top[r[o], c[o]] = h[o]; own[r[o], c[o]] = names[name]
    return top, own, names


def lay(z, sea, west, north, sheets, load):
    """Shape the ground (in place) into ramps up to the bridges and down to the tunnels.
    Returns what to draw: roads on the ground [(width, points)], the bridge models that carry a road,
    and tunnel entrances [(x, y, height, direction out of the hill, width)]."""
    rows, cols = z.shape
    net = Network(west, north - rows * CELL, west + cols * CELL, north)
    n = len(net.p)
    if not n:
        return [], set(), []
    top, own, names = decks(sheets, load, west, north, z.shape)
    fr, fc = ((north - net.p[:, 1]) / FINE).astype(int), ((net.p[:, 0] - west) / FINE).astype(int)
    inside = (fr >= 0) & (fc >= 0) & (fr < rows * 2) & (fc < cols * 2)
    fr, fc = fr.clip(0, rows * 2 - 1), fc.clip(0, cols * 2 - 1)
    g, wet = z[fr // 2, fc // 2].astype(float), sea[fr // 2, fc // 2]
    d = np.where(top[fr, fc] > -900, top[fr, fc] / 10, np.nan)
    d[~inside] = np.nan
    has = ~np.isnan(d)
    lift = np.where(has, d - g, 0)
    # on a bridge: marked so in the data, or a deck right on the road (a road below a bridge has 4.5 m or more)
    on = has & (lift > -0.3) & ((net.at > 0) | ((net.at == 0) & ((lift < 3.5) | wet)))
    ground = inside & (net.at >= 0) & ~wet

    # up: from the end of every deck, down along the roads until the ground is met
    start = {}
    for i in np.nonzero(on)[0].tolist():
        if lift[i] > 0.3 and any(ground[j] and not on[j] for j, _ in net.near(i)):
            start[i] = float(d[i])

    def down(j, h, l):
        if on[j]:
            return None
        if has[j] and abs(d[j] - h) < 0.7 + 0.12 * l:
            carried.add(j)
            return float(d[j])
        h -= GRADE * l
        return h if h > g[j] + 0.15 else None
    carried = set()
    up = net.spread(start, ground, down)
    on[list(carried)] = True

    # down: to the entrance of every tunnel, so that there is room for it under the ground
    dips, doors = {}, []
    for k, (a, b) in enumerate(net.runs):
        if net.level[k] >= 0:
            continue
        for i, s in ((a, 1), (b - 1, -1)):
            out = [j for j in net.ends[round(net.p[i, 0]), round(net.p[i, 1])] if net.at[j] >= 0]
            if not out or not inside[i]:
                continue
            q = i + s * np.arange(0, min(b - a, 8))
            h = float(d[i]) if on[out].any() and has[i] and lift[i] > 1 else up.get(out[0])
            if h is None:
                h = max(min(g[i], max(g[q].max() - HEAD, g[i] - HEAD)), 1.6)
                if h < g[i] - 0.15:
                    dips.update({j: h for j in out})
            e = net.p[i] - net.p[q[min(len(q) - 1, 3)]]
            doors.append((net.p[i, 0], net.p[i, 1], h, float(np.arctan2(e[1], e[0])), float(net.width[k])))
    low = net.spread(dips, ground & ~on, lambda j, h, l: h + GRADE * l if h + GRADE * l < g[j] - 0.15 else None)

    # shape the ground: road level across the road, then steep sides
    for heights, sign in ((up, 1), (low, -1)):
        new = np.full(z.shape, -1e4 if sign > 0 else 1e4, np.float32)
        for i, h in heights.items():
            if sign > 0 and (h - g[i] > 9 or (i in start and h - g[i] > 9)):
                continue  # too high for a bank of earth
            half, (x, y) = net.width[net.line[i]] / 2 + 1.5, net.p[i]
            c0, r0, m = (x - west) / CELL - 0.5, (north - y) / CELL - 0.5, int((half + 6) / CELL) + 1
            r, c = np.mgrid[max(0, int(r0) - m):min(rows, int(r0) + m + 2), max(0, int(c0) - m):min(cols, int(c0) + m + 2)]
            away = np.maximum(0, np.hypot(r - r0, c - c0) * CELL - half)
            h = h - 0.25 if i in start else h  # just below the deck
            v = np.where(away < 6, h - sign * away * 1.5, -1e4 * sign)
            new[r, c] = np.maximum(new[r, c], v) if sign > 0 else np.minimum(new[r, c], v)
        z[:] = np.where(sea, z, np.maximum(z, new) if sign > 0 else np.minimum(z, new))

    # what to draw on the ground: everything that is not on a deck or in a tunnel
    paint, show = [], ground & ~on
    grow = show.copy()
    grow[1:] |= show[:-1] & (net.line[1:] == net.line[:-1])  # one step onto the deck, to leave no gap
    grow[:-1] |= show[1:] & (net.line[1:] == net.line[:-1])
    for k, (a, b) in enumerate(net.runs):
        if net.level[k] < 0:
            continue
        lab, m = nd.label(grow[a:b])
        for o in nd.find_objects(lab):
            if o[0].stop - o[0].start > 1:
                paint.append((float(net.width[k]), thin(net.p[a + o[0].start:a + o[0].stop])))
    used, count = np.unique(own[fr[on], fc[on]], return_counts=True)
    ids = {v: k for k, v in names.items()}
    road = {ids[u] for u, c in zip(used.tolist(), count) if u >= 0 and c > 2}
    stats = dict(decks=len(start), banks=len(up), dips=len(dips), doors=len(doors), high=sum(h - g[i] > 9 for i, h in up.items()))
    lay.stats = stats
    return paint, road, doors


def tunnels(doors, height):
    """The way of the tunnels, with an estimated depth: [(width, [(x, y, z)])]. height(points) = ground or sea bed."""
    net = Network(8e5, 8e5, 8.7e5, 8.5e5)
    deep = net.at < 0
    known = {}
    for x, y, h, _, _ in doors:
        for i in net.ends.get((round(x), round(y)), []):
            if deep[i]:
                known[i] = h
    top = np.zeros(len(net.p))
    top[deep] = height(net.p[deep]) - 12  # well below the surface
    # the two nearest ways out give the height; no deeper than the ground asks for, no steeper than 5%
    exits = {}
    for i, h in known.items():
        dist, todo, same = {i: 0.0}, [(0.0, i)], {(round(net.p[i, 0]), round(net.p[i, 1]))}
        while todo:
            d, k = heapq.heappop(todo)
            if d > dist[k]:
                continue
            for j, l in net.near(k):
                if deep[j] and d + l < dist.get(j, 1e9):
                    dist[j] = d + l; heapq.heappush(todo, (d + l, j))
        for k, d in dist.items():
            exits.setdefault(k, []).append((d, h))
    z = top.copy()
    for k, l in exits.items():
        l = [(max(d, 0.1), h) for d, h in l]
        w = np.array([1 / d ** 2 for d, _ in l]); hs = np.array([h for _, h in l])
        z[k] = min((w * hs).sum() / w.sum(), max(top[k], max(h - 0.05 * d for d, h in l)))
    out = []
    for k, (a, b) in enumerate(net.runs):
        if net.level[k] < 0:
            q = np.r_[np.arange(a, b - 1, 4), b - 1]
            f = nd.uniform_filter1d(z[a:b], 9, mode="nearest")
            f[0], f[-1] = z[a], z[b - 1]
            out.append((float(net.width[k]), np.c_[net.p[q], f[q - a]]))
    return out


def main():
    warnings.filterwarnings("ignore")
    f = RAW / "roads" / "RdNet_IRNP.gdb.zip"
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        print("downloading roads (17 MB)", flush=True)
        f.write_bytes(urllib.request.urlopen(urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"}), timeout=120).read())
    sys.path.insert(0, str(RAW / "pylib"))
    from pyogrio import raw
    m, _, _, c = raw.read(str(f), layer="SPEED_LIMIT", read_geometry=False)
    c = dict(zip(m["fields"], c))
    fast = {}
    for r, s in zip(c["ROAD_ROUTE_ID"], c["SPEED_LIMIT"]):
        v = int("".join(q for q in str(s) if q.isdigit()) or 0)
        fast[int(r)] = max(fast.get(int(r), 0), v)
    m, _, geo, c = raw.read(str(f), layer="CENTERLINE")
    c = dict(zip(m["fields"], c))
    pts, first, level, width, name = [], [0], [], [], []
    for k, g in enumerate(geo):
        v = fast.get(int(c["ROUTE_ID"][k]), 50)
        # one line for each carriageway; roads for both directions are a little wider
        w = 11.0 if v >= 80 else 10.0 if v >= 70 else 7.5 if c["TRAVEL_DIRECTION"][k] == 1 else 6.5
        for p in lines(g):
            if len(p) < 2:
                continue
            p = thin(p)
            pts.append(p); first.append(first[-1] + len(p)); level.append(int(c["ELEVATION"][k])); width.append(w)
            name.append(str(c["STREET_ENAME"][k] or ""))
    np.savez_compressed(RAW / "roads.npz", p=np.concatenate(pts), first=np.array(first), level=np.array(level, np.int8),
                        width=np.array(width, np.float32), name=np.array(name))
    print(len(level), "lines,", first[-1], "points")


if __name__ == "__main__":
    main()
