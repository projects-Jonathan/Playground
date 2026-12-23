"""Rivers, channels, reservoirs and ponds (Lands Department, iB20000 Digital Topographic Map) -> data-raw/water.npz

  python -m pip install --no-deps --target data-raw/pylib pyogrio certifi
  python tools/water.py        # downloads 18 sheets, about 300 MB, one at a time, and keeps only the outlines of the water
"""
import sys, tempfile, time, urllib.request, warnings
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.spatial import ConvexHull

RAW = Path(__file__).resolve().parent.parent / "data-raw"
URL = "https://open.hkmapservice.gov.hk/OpenData/directDownload?productName=iB20000&sheetName=T{}&productFormat=FGDB"


def polygons(wkb):
    """The polygons of a WKB (multi)polygon, each a list of rings of x, y."""
    b, out = memoryview(wkb), []

    def one(o):
        code, n = np.frombuffer(b, "<u4", 2, o + 1).tolist()
        plain = code & 0x0FFFFFFF
        dim, kind = max(2 + bool(code & 0x80000000) + bool(code & 0x40000000), {0: 2, 1: 3, 2: 3, 3: 4}[plain // 1000]), plain % 1000
        if kind not in (3, 6):
            raise ValueError(f"geometry type {kind}")
        o += 9
        if kind == 6:
            for _ in range(n):
                o = one(o)
            return o
        rings = []
        for _ in range(n):
            m = int(np.frombuffer(b, "<u4", 1, o)[0])
            rings.append(np.frombuffer(b, "<f8", m * dim, o + 4).reshape(m, dim)[:, :2])
            o += 4 + m * dim * 8
        out.append(rings)
        return o
    one(0)
    return out


def load():
    """[(kind, rings)]: STO = river or channel (STO-0 = under a bridge), RES = reservoir, PON = pond"""
    d = np.load(RAW / "water.npz")
    rings = np.split(d["p"], d["first"][1:-1])
    return [(k, rings[a:b]) for k, a, b in zip(d["kind"].tolist(), d["poly"][:-1], d["poly"][1:])]


def draw(polys, west, north, size, cell):
    """Mask of size = (rows, columns) of what the polygons cover."""
    im = Image.new("L", size[::-1])
    dr = ImageDraw.Draw(im)
    for rings in sorted(polys, key=lambda r: -len(r)):  # those with islands first
        for k, r in enumerate(rings):
            q = np.round(np.stack([r[:, 0] - west, north - r[:, 1]], 1) / cell - 0.5).astype(int)
            if q[:, 0].max() < 0 or q[:, 1].max() < 0 or q[:, 0].min() >= size[1] or q[:, 1].min() >= size[0]:
                if k:
                    continue
                break
            if len(q) > 2:
                dr.polygon(q.clip(-20000, 40000).ravel().tolist(), fill=0 if k else 1)
    return np.asarray(im) > 0


def sort_out(land):
    """Which water is one with the sea, from the sea up the rivers -> data-raw/water_use.npz: low (bool), level (m, nan = as the ground)."""
    dtm, old = np.load(RAW / "hk_dtm.npy", mmap_mode="r"), np.load(RAW / "hk_sea.npy", mmap_mode="r")
    W, N, C = 800000, 848000, 5
    polys, spots = load(), []
    level = np.full(len(polys), np.nan)
    maybe = np.zeros(len(polys), bool)
    for i, (kind, rings) in enumerate(polys):
        lo, hi = rings[0].min(0), rings[0].max(0)
        r0, c0 = max(0, int((N - hi[1]) / C) - 1), max(0, int((lo[0] - W) / C) - 1)
        r1, c1 = min(land.shape[0], int((N - lo[1]) / C) + 2), min(land.shape[1], int((hi[0] - W) / C) + 2)
        m = draw([rings], W + c0 * C, N - r0 * C, (r1 - r0, c1 - c0), C) if r1 > r0 and c1 > c0 else np.zeros((0, 0), bool)
        spots.append((slice(r0, r1), slice(c0, c1), m))
        if not m.any():
            continue
        z, sea = dtm[r0:r1, c0:c1][m], old[r0:r1, c0:c1][m]
        maybe[i] = sea.mean() > 0.5 or (kind[:3] == "STO" and (kind == "STO-0" or np.percentile(z, 60) <= 3))
        if kind[:3] != "STO":
            level[i] = max(1.7, np.percentile(z, 30))
    both = ~land
    for i in np.nonzero(maybe)[0]:
        a, b, m = spots[i]
        both[a, b] |= m
    lab, n = nd.label(both, np.ones((3, 3)))
    size = sum(np.bincount(lab[r:r + 600][~land[r:r + 600]], minlength=n + 1) for r in range(0, len(land), 600))
    main = size > 40000  # 1 km2: the open sea
    main[0] = False
    # the two maps leave out up to 160 m at some river mouths, under the bridges there: join wide rivers to the sea
    links, G = [], 32  # cells
    big = {}
    for i in np.nonzero(maybe)[0]:
        a, b, m = spots[i]
        l = int(np.bincount(lab[a, b][m]).argmax())
        if polys[i][0][:3] == "STO" and m.any() and not main[l]:
            big.setdefault(l, []).append(i)
    for l, of in big.items():
        if sum(spots[i][2].sum() for i in of) < 800:  # 2 ha
            continue
        a = slice(max(0, min(spots[i][0].start for i in of) - 2 * G), max(spots[i][0].stop for i in of) + 2 * G)
        b = slice(max(0, min(spots[i][1].start for i in of) - 2 * G), max(spots[i][1].stop for i in of) + 2 * G)
        here, sea = lab[a, b] == l, main[lab[a, b]]
        if not sea.any():
            continue
        d, e = nd.distance_transform_edt(~here), nd.distance_transform_edt(~sea)
        if d[sea].min() > G:
            continue
        r = d[sea].min() / 2 + 3
        full = nd.distance_transform_edt(np.minimum(d, e) <= r) > r  # closing
        parts, n = nd.label(full & ~here & ~sea & (d + e < 2 * r + 12))
        for k in range(1, n + 1):
            p = np.argwhere(parts == k)
            q = nd.binary_dilation(parts == k, iterations=2)
            if len(p) < 6 or not (q & here).any() or not (q & sea).any():
                continue
            p = p + [a.start + 0.5, b.start + 0.5]
            hull = p[ConvexHull(p).vertices]
            links.append(np.stack([W + hull[:, 1] * C, N - hull[:, 0] * C], 1)[[*range(len(hull)), 0]])
            print(f"joined to the sea: {sum(spots[i][2].sum() for i in of) * 25 / 1e4:.0f} ha at {links[-1].mean(0).round()}, {2 * r * C:.0f} m")
            main[l] = True
    low = np.zeros(len(polys), bool)
    for i in np.nonzero(maybe)[0]:
        a, b, m = spots[i]
        low[i] = main[lab[a, b][m]].any() or (polys[i][0][:3] == "RES")
    np.savez_compressed(RAW / "water_use.npz", low=low, level=level, links=np.concatenate(links) if links else np.zeros((0, 2)), first=np.cumsum([0] + [len(q) for q in links]))
    for k in ("STO-1", "STO-0", "RES-1", "PON-1"):
        s = np.array([p[0] == k for p in polys])
        print(k, "with the sea:", (s & low).sum(), "on land:", (s & ~low).sum())
    for i in np.nonzero(low)[0]:
        a, b, m = spots[i]
        land[a, b] &= ~m
    for q in links:
        r0, c0 = int((N - q[:, 1].max()) / C) - 2, int((q[:, 0].min() - W) / C) - 2
        r1, c1 = int((N - q[:, 1].min()) / C) + 3, int((q[:, 0].max() - W) / C) + 3
        land[r0:r1, c0:c1] &= ~draw([[q]], W + c0 * C, N - r0 * C, (r1 - r0, c1 - c0), C)
    return land


class Water:
    """Rivers and lakes near one block of the map: with the sea (low), or drawn on the ground (high)."""

    def __init__(self, west, south, east, north):
        use = np.load(RAW / "water_use.npz")
        self.low, self.high, self.flat = [[q] for q in np.split(use["links"], use["first"][1:-1]) if len(q)], [], []
        for (kind, rings), low, level in zip(load(), use["low"], use["level"]):
            r = rings[0]
            if r[:, 0].max() > west and r[:, 0].min() < east and r[:, 1].max() > south and r[:, 1].min() < north:
                (self.low if low else self.high).append(rings)
                if not low and level == level:
                    self.flat.append((float(level), rings))


if __name__ == "__main__":
    warnings.filterwarnings("ignore")
    sys.path.insert(0, str(RAW / "pylib"))
    from pyogrio import raw
    keep = RAW / "water"
    keep.mkdir(exist_ok=True)
    for s in range(1, 19):
        f = keep / f"{s}.npz"
        if f.exists():
            continue
        with tempfile.TemporaryDirectory(dir=RAW) as tmp:
            z = Path(tmp) / f"{s}.zip"
            for tries in range(4):
                try:
                    urllib.request.urlretrieve(URL.format(s), z)
                    m, _, geo, c = raw.read(f"/vsizip/{z.as_posix()}/{s}/{s}.gdb", layer="HYDRPOLY", columns=["TYPE", "SYMBOLOGY"])
                    break
                except Exception as e:
                    if tries == 3:
                        raise
                    print(s, "again:", e, flush=True); time.sleep(10)
            c = dict(zip(m["fields"], c))
            p, first, poly, kind = [], [0], [0], []
            for g, t in zip(geo, c["SYMBOLOGY"]):
                if str(t)[:3] in ("STO", "RES", "PON"):
                    for rings in polygons(g):
                        for r in rings:
                            p.append(r); first.append(first[-1] + len(r))
                        poly.append(len(first) - 1); kind.append(str(t))
            np.savez_compressed(f, p=np.concatenate(p) if p else np.zeros((0, 2)), first=np.array(first), poly=np.array(poly), kind=np.array(kind, "U8"))
            print(f"sheet {s}: {z.stat().st_size / 1e6:.0f} MB, {len(kind)} outlines", flush=True)
    p, first, poly, kind = [], [0], [0], []
    for s in range(1, 19):
        d = np.load(keep / f"{s}.npz")
        if len(d["kind"]):
            p.append(d["p"]); kind += d["kind"].tolist()
            poly += (d["poly"][1:] + len(first) - 1).tolist(); first += (d["first"][1:] + first[-1]).tolist()
    np.savez_compressed(RAW / "water.npz", p=np.concatenate(p), first=np.array(first), poly=np.array(poly), kind=np.array(kind))
    print(len(kind), "outlines")
