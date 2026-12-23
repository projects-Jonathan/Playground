"""Turn the raw data into 1 km map tiles covering all of Hong Kong -> data/.

  python tools/build_tiles.py [1]    # 1: one block at a time, for a computer short of memory

tiles/<E>_<N>.tile  gzip of: uint32 json length, json (padded to 4 bytes) with b = buildings, r = roads on the
                    ground (width, then points, delta coded, dm),
                    200 x 200 int16 ground height in dm (row 0 north, sea = -80, but the land carries on
                    50 m into the sea, for the drawing to cut it off along the coastline),
                    200 x 200 uint8 flags: bit0 sea, bit1 blocked by a building,
                    400 x 400 uint8 distance to the coastline, if the json has "c" (see coast.py),
                    the same for lakes and streams on the ground, if it has "w" (128 and up = water),
                    then the shapes of the tile's bridges (type 3), if any (see simplify.mjs)
shapes/<E>_<N>.shape  the real shapes of the buildings with "m" in that tile (see simplify.mjs)
                    <E>_<N> is the tile's south-west corner in km, HK1980 Grid
overview.bin        gzip of: 800 x 600 int16 heights in dm on an 80 m grid (sea = -80), then
                    every solid building and long bridge as a box, biggest first, one field after the other (uint16): east, south
                    (m), base + 100 m, height, width, depth (dm), angle (1/10000 rad)
roads.bin           gzip of: uint32 json length, json with the tunnels and their entrances, then 3200 x 2400 x 2 uint8:
                    share of road and share of land in each 20 m square, then 3200 x 2400 uint8: share of lakes and streams
index.json          tiles that exist, counts, and a version number for the addresses of the files
"""
import gzip, json, math, pickle, shutil, sys, tempfile, time
from multiprocessing import Pool
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
import coast, roads, shapes, water

ROOT = Path(__file__).resolve().parent.parent
RAW, OUT = ROOT / "data-raw", ROOT / "data"
W0, N0, CELL, SS = 800000, 848000, 5, 4  # north-west corner of the grid, cell size, raster supersampling
SEABED, T, BLOCK, PAD = -8.0, 200, 10, 100  # cells per tile, tiles per work block, margin in cells


def load_page(p):
    res = []
    for f in json.loads(p.read_text(encoding="utf8"))["features"]:
        if not f["geometry"]:
            continue
        a, g = f["properties"], f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for poly in polys:
            rings = [np.array(r, np.float64)[:, :2] for r in poly]
            r = rings[0]
            x, y = r[:, 0] - r[0, 0], r[:, 1] - r[0, 1]
            cr = x[:-1] * y[1:] - x[1:] * y[:-1]
            area = cr.sum() / 2
            if abs(area) < 15:
                continue
            c = (float(((x[:-1] + x[1:]) * cr).sum() / (6 * area) + r[0, 0]),
                 float(((y[:-1] + y[1:]) * cr).sum() / (6 * area) + r[0, 1]))
            res.append(dict(k=a["BuildingBlockType"], n=a["BuildingNameEN"] or "", b=a["BaseHeight"],
                            t=a["TopHeight"], s=a["Storeys"], r=rings, c=c))
    return res


def find_parents(blds):
    """A tower whose centre is inside a podium, and whose base is well up it, stands on it."""
    grid = {}
    for b in blds:
        if b["k"] != "Podium" or b["t"] is None or b["b"] is None:
            continue
        r = b["r"][0]
        (x0, y0), (x1, y1) = r.min(0) // 100, r.max(0) // 100
        for gx in range(int(x0), int(x1) + 1):
            for gy in range(int(y0), int(y1) + 1):
                grid.setdefault((gx, gy), []).append(b)
    for b in blds:
        if b["k"] != "Tower" or b["b"] is None:
            continue
        x, y = b["c"]
        for p in grid.get((int(x // 100), int(y // 100)), []):
            if b["b"] < (p["t"] + p["b"]) / 2:
                continue
            r = p["r"][0]
            x0, y0, x1, y1 = r[:-1, 0], r[:-1, 1], r[1:, 0], r[1:, 1]
            m = (y0 > y) != (y1 > y)
            if (x < x0[m] + (y - y0[m]) * (x1[m] - x0[m]) / (y1[m] - y0[m])).sum() % 2:
                b["p"] = p
                break


def newer_ground(west, north, shape):
    """The ground of the 3D map on the 5 m grid, where it was fetched (nan elsewhere)."""
    z = np.full(shape, np.nan, np.float32)
    for f in (RAW / "ground").glob("*.npz"):
        d = np.load(f)
        g = d["z"]
        i, j = round((north - float(d["north"])) / CELL), round((float(d["west"]) - west) / CELL)
        i0, j0, i1, j1 = max(i, 0), max(j, 0), min(i + g.shape[0], shape[0]), min(j + g.shape[1], shape[1])
        if i0 < i1 and j0 < j1:
            z[i0:i1, j0:j1] = g[i0 - i:i1 - i, j0 - j:j1 - j]
    return z


def street_level(z, sea, blds, west, north, new, old_sea):
    """Bare-earth street level: DTM minus flyovers, tied to surveyed building bases."""
    gap = ~sea & (z <= 0.5)
    if sea.all():
        return np.full_like(z, SEABED)
    idx = nd.distance_transform_edt(gap | sea, return_distances=False, return_indices=True)
    z = z[tuple(idx)]
    # flyovers on flat ground: a morphological opening removes narrow raised strips
    op = nd.grey_opening(z, size=(11, 11))
    z = np.where((op < 12) & (z - op > 2), op, z)
    # the newer ground has no bridges in it; fade into the DTM over 100 m where it ends
    have = ~np.isnan(new)
    if have.any():
        i, j = np.ogrid[:z.shape[0], :z.shape[1]]
        y, x = north - (i + 0.5) * CELL, west + (j + 0.5) * CELL
        port = old_sea & (x > 806000) & (x < 812000) & (y > 818800) & (y < 822500)
        new = np.where(port, np.clip(new, 5, 7), new)  # surveyed while the third runway was being built: no spoil heaps
        # (nothing fades across land that only the newer ground knows)
        w = np.clip(nd.distance_transform_edt(have | sea) / 20, 0, 1)
        w = np.where(old_sea, 1, w)
        z = np.where(have, np.where(have, new, 0) * w + z * (1 - w), z)
    # DTM is in whole metres; remove the stair-steps, more strongly on hillsides
    hill = np.clip((z - 8) / 17, 0, 1)
    fine = nd.gaussian_filter(z, 0.5)
    # (steep slopes hide the steps by themselves: keep their ridges and gullies)
    gy, gx = np.gradient(nd.gaussian_filter(z, 2.5), CELL)
    steep = np.clip((np.hypot(gx, gy) - 0.10) / 0.22, 0, 1)
    z = nd.gaussian_filter(z, 1.0) * (1 - hill * (1 - steep)) + nd.gaussian_filter(z, 3.0) * hill * (1 - steep)
    if have.any():  # the newer ground has no steps, but real cuttings and banks
        k = nd.gaussian_filter(nd.binary_erosion(have, iterations=3).astype(np.float32), 2.0)
        z = fine * k + z * (1 - k)
    num, den = np.zeros_like(z), np.zeros_like(z)
    for b in blds:
        if b["b"] is None or "p" in b:
            continue
        i, j = int((north - b["c"][1]) / CELL), int((b["c"][0] - west) / CELL)
        if 0 <= i < z.shape[0] and 0 <= j < z.shape[1] and abs(b["b"] - z[i, j]) < 12:
            num[i, j] += b["b"] - z[i, j]
            den[i, j] += 1
    z += nd.gaussian_filter(num, 6.0) / (nd.gaussian_filter(den, 6.0) + 0.0004)
    z = np.maximum(z, 1.6)
    z[sea] = SEABED
    return z


def oriented_box(r):
    """Smallest rectangle around a footprint, along one of its own edges."""
    e = np.diff(r, axis=0)
    long = np.hypot(e[:, 0], e[:, 1]) > 0.5
    e = e[long] if long.any() else e  # round towers are drawn with tiny edges
    best = None
    for a in np.unique(np.round(np.arctan2(e[:, 1], e[:, 0]) % (math.pi / 2), 2)):
        c, s = math.cos(a), math.sin(a)
        u, v = r[:, 0] * c + r[:, 1] * s, -r[:, 0] * s + r[:, 1] * c
        w, d = np.ptp(u), np.ptp(v)
        if best is None or w * d < best[0]:
            mu, mv = (u.max() + u.min()) / 2, (v.max() + v.min()) / 2
            best = (w * d, mu * c - mv * s, mu * s + mv * c, w, d, a)
    return best


def block(args):
    tx, ty, blds, sheets, crossings = args  # block origin in tiles from the north-west corner
    dtm = np.load(RAW / "hk_dtm.npy", mmap_mode="r")
    seam = np.load(RAW / "hk_sea.npy", mmap_mode="r")
    NR, NC = dtm.shape
    r0, c0 = max(0, ty * T - PAD), max(0, tx * T - PAD)
    r1, c1 = min(NR, (ty + BLOCK) * T + PAD), min(NC, (tx + BLOCK) * T + PAD)
    old_sea = np.array(seam[r0:r1, c0:c1])
    sea = ~np.load(RAW / "hk_land.npy", mmap_mode="r")[r0:r1, c0:c1]
    west, north = W0 + c0 * CELL, N0 - r0 * CELL
    find_parents(blds)
    x0, y1, m = W0 + tx * 1000 - 300, N0 - ty * 1000 + 300, BLOCK * 1000 + 600
    blds = shapes.attach(blds, sheets, lambda c: x0 <= c[0] < x0 + m and y1 - m < c[1] <= y1)
    raw = np.array(dtm[r0:r1, c0:c1])
    raw[old_sea] = 0
    z = street_level(raw, sea, blds, west, north, newer_ground(west, north, sea.shape), old_sea)
    line = coast.Coast(west, north - z.shape[0] * CELL, west + z.shape[1] * CELL, north)
    for lvl, rings in line.water.flat:  # still water is level
        z[water.draw([rings], west, north, z.shape, CELL) & ~sea] = lvl
    paint, carries, doors = roads.lay(z, sea, west, north, crossings, shapes.load)
    info = roads.lay.stats if paint else {}
    lanes = {}
    for w, p in paint:  # every tile gets the roads that reach into it
        q = p[[0, -1]] if len(p) < 2 else p
        lo, hi = q.min(0) - w, q.max(0) + w
        for i in range(int((lo[0] - W0) // 1000), int((hi[0] - W0) // 1000) + 1):
            for j in range(int((N0 - hi[1]) // 1000), int((N0 - lo[1]) // 1000) + 1):
                lanes.setdefault((i, j), []).append((w, p))
    doors = [d for d in doors if 0 <= d[0] - W0 - tx * 1000 < BLOCK * 1000 and 0 < N0 - ty * 1000 - d[1] <= BLOCK * 1000]
    # bridges are filed by their centre, in this block only
    blds += shapes.bridges(crossings, lambda c: 0 <= c[0] - W0 - tx * 1000 < BLOCK * 1000 and 0 < N0 - ty * 1000 - c[1] <= BLOCK * 1000,
                           lambda x, y: np.maximum(z[((north - y) / CELL).astype(int).clip(0, z.shape[0] - 1), ((x - west) / CELL).astype(int).clip(0, z.shape[1] - 1)], 0))
    away, idx = nd.distance_transform_edt(sea, return_indices=True) if not sea.all() else (np.full(z.shape, 99.0), None)
    drawn = np.where(sea & (away <= 10), z[tuple(idx)], z) if idx is not None else z
    del away, idx
    k = SS / CELL
    home, draw = {}, {}
    for b in blds:
        x, y = b.get("p", b)["c"]  # a tower is filed with its podium
        home.setdefault((int((x - W0) // 1000), int((N0 - y) // 1000)), []).append(b)
        if b["k"] in ("Podium", "Tower") and "p" not in b:
            lo, hi = b["r"][0].min(0), b["r"][0].max(0)
            for i in range(int((lo[0] - W0) // 1000), int((hi[0] - W0) // 1000) + 1):
                for j in range(int((N0 - hi[1]) // 1000), int((N0 - lo[1]) // 1000) + 1):
                    draw.setdefault((i, j), []).append(b)
    tiles, tall, stats = [], [], [0, 0, 0, 0, 0, 0]
    real = []
    for j in range(ty, min(ty + BLOCK, NR // T)):
        for i in range(tx, min(tx + BLOCK, NC // T)):
            a, b0 = j * T - r0, i * T - c0
            g, s = drawn[a:a + T, b0:b0 + T], sea[a:a + T, b0:b0 + T]
            here = home.get((i, j), [])
            if s.all() and not here:
                continue
            X0, Y1 = W0 + i * 1000, N0 - j * 1000
            here.sort(key=lambda b: b["k"] != "Podium")
            index = {id(b): q for q, b in enumerate(here)}
            im = Image.new("L", (T * SS, T * SS))
            dr = ImageDraw.Draw(im)
            for b in draw.get((i, j), []):
                for q, ring in enumerate(b["r"]):
                    dr.polygon([((x - X0) * k, (Y1 - y) * k) for x, y in ring], fill=0 if q else 255)
            out, meshes, decks = [], [], []
            for b in here:
                solid, ring = b["k"] in ("Podium", "Tower"), b["r"][0]
                rr = ((north - ring[:, 1]) / CELL).astype(int).clip(0, z.shape[0] - 1)
                cc = ((ring[:, 0] - west) / CELL).astype(int).clip(0, z.shape[1] - 1)
                gz = z[rr, cc][~sea[rr, cc]]
                gnd = float(gz.min()) if len(gz) else 2.0
                parent = index.get(id(b["p"]), -1) if "p" in b else -1
                base = b["b"] if b["b"] is not None else gnd
                top, est = b["t"], b["t"] is None or b["t"] <= base + 1
                if est:
                    top = base + (b["s"] * 3.2 if b["s"] else 6 if solid else 3.5)
                if solid and parent < 0:
                    base = min(base, gnd)
                if b["k"] == "Bridge":
                    b["mesh"] = shapes.compact(*b["mesh"], X0, Y1)
                    if not b["mesh"]:
                        continue
                    decks.append(b["mesh"]); stats[5] += 1
                elif b["mesh"]:
                    v, tri = b["mesh"]
                    v, est = v.copy(), False
                    top, low = shapes.roof_height(v, tri), v[:, 2].min()
                    if parent < 0:
                        base = min(base, max(low, base - 15))
                        foot = v[:, 2] < low + 0.5
                        v[foot, 2] = min(base, low) - 3  # reach into the ground
                    if top < base + 2:
                        base = min(base, low); top = max(top, base + 2)
                    b["mesh"] = shapes.compact(v, tri, X0, Y1)
                    if b["mesh"]:
                        meshes.append(b["mesh"])
                        stats[4] += len(b["mesh"][1])
                coords = []
                for r in b["r"]:  # dm from the tile's north-west corner, delta coded
                    q = np.round(np.stack([r[:-1, 0] - X0, Y1 - r[:-1, 1]], 1) * 10).astype(int)
                    coords.append(np.diff(q, axis=0, prepend=[[0, 0]]).ravel().tolist())
                e = dict(t={"Podium": 0, "Tower": 1, "Bridge": 3}.get(b["k"], 2), b=round(base, 1), h=round(top - base, 1), r=coords)
                if parent >= 0: e["p"] = parent
                if est: e["e"] = 1
                if b["n"]: e["n"] = b["n"]
                if b["k"] == "Bridge":
                    if b["id"] in carries: e["d"] = 1
                    out.append(e)
                    _, x, y, w, d, ang = oriented_box(ring)
                    if min(w, d) < 60 < max(w, d):  # long and fairly straight: a thin deck in the far view
                        tall.append((x - W0, N0 - y, top - 3, 3, w, d, ang))
                    continue
                if b["mesh"]: e["m"] = 1
                out.append(e)
                stats[0] += 1; stats[1] += est; stats[2] = max(stats[2], top - base); stats[3] += bool(b["mesh"])
                if solid:
                    _, x, y, w, d, ang = oriented_box(ring)
                    tall.append((x - W0, N0 - y, base, top - base, w, d, ang))
            cov = np.asarray(im, np.float32).reshape(T, SS, T, SS).mean((1, 3)) / 255
            flags = s.astype(np.uint8) | (((cov > 0.5) & ~s).astype(np.uint8) << 1)
            ways = []
            for w, p in lanes.get((i, j), []):
                q = np.round((p - [X0, Y1]) * [10, -10]).astype(int)
                # only the stretch that comes near this tile
                a, c = np.minimum(q[:-1], q[1:]), np.maximum(q[:-1], q[1:])
                hit = np.nonzero(((a < 10150) & (c > -150)).all(1))[0]
                for run in np.split(hit, np.nonzero(np.diff(hit) > 1)[0] + 1) if len(hit) else []:
                    ways.append([round(w * 10), *np.diff(q[run[0]:run[-1] + 2], axis=0, prepend=[[0, 0]]).ravel().tolist()])
            out = dict(b=out, r=ways)
            edge = line.field(X0, Y1)
            if edge.any() and edge.min() < 255:
                out["c"] = 1
            lake = line.lakes(X0, Y1)
            if lake.any():
                out["w"] = 1
            js = json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode()
            js += b" " * (-len(js) % 4)
            body = (np.uint32(len(js)).tobytes() + js
                    + np.round(g * 10).clip(-32768, 32767).astype("<i2").tobytes() + flags.tobytes()
                    + (edge.tobytes() if "c" in out else b"") + (lake.tobytes() if "w" in out else b""))
            name = f"{800 + i}_{847 - j}"
            if decks:
                with tempfile.TemporaryDirectory() as d:
                    shapes.write([(800 + i, 847 - j, decks)], d, "raw")
                    body += (Path(d) / f"{name}.shape").read_bytes()
            (OUT / "tiles" / f"{name}.tile").write_bytes(gzip.compress(body, 6))
            tiles.append(name)
            if meshes:
                real.append((800 + i, 847 - j, meshes))
    shapes.write(real, OUT / "shapes")
    a, b0 = ty * T - r0, tx * T - c0  # 80 m overview, 16 x 16 cells each
    zz = z[a:a + BLOCK * T, b0:b0 + BLOCK * T]
    h, w = zz.shape[0] // 16 * 16, zz.shape[1] // 16 * 16
    ss = sea[a:a + h, b0:b0 + w].reshape(h // 16, 16, w // 16, 16).mean((1, 3))
    lz = np.where(sea[a:a + h, b0:b0 + w], 0, zz[:h, :w]).reshape(h // 16, 16, w // 16, 16).mean((1, 3)) / np.maximum(1 - ss, 1e-3)
    return tx, ty, tiles, [f"{e}_{n}" for e, n, _ in real], tall, stats, np.where(ss > 0.5, SEABED, lz).astype(np.float32), doors, info


def extent(tx, ty, m=500):
    """A block's west, south, east, north, with some overlap so that block edges match."""
    return W0 + tx * 1000 - m, N0 - (ty + BLOCK) * 1000 - m, W0 + (tx + BLOCK) * 1000 + m, N0 - ty * 1000 + m


def sort_page(args):
    """Split one page of footprints by block, onto the disk."""
    page, tmp = args
    blds, res = load_page(page), {}
    for ty in range(0, 48, BLOCK):
        for tx in range(0, 64, BLOCK):
            x0, y0, x1, y1 = extent(tx, ty)
            here = [b for b in blds if x0 <= b["c"][0] < x1 and y0 <= b["c"][1] < y1]
            if here:
                Path(tmp, f"{tx}_{ty}_{page.stem}.pkl").write_bytes(pickle.dumps(here))
    return len(blds)


def stored_block(args):
    tmp, tx, ty, sheets, crossings = args
    blds = [b for f in sorted(Path(tmp).glob(f"{tx}_{ty}_*.pkl")) for b in pickle.loads(f.read_bytes())]
    return block((tx, ty, blds, sheets, crossings))


if __name__ == "__main__":
    def listed(folder, margin):
        for f in sorted((RAW / folder).glob("*.npz")):
            o = np.load(f)["off"]
            if len(o):
                yield f, o.min(0) - margin, o.max(0) + margin
    sheets, crossings = list(listed("models", 400)), list(listed("ground", 1500))
    print(len(sheets), "sheets of 3D models", flush=True)
    for d in ("tiles", "shapes"):
        shutil.rmtree(OUT / d, ignore_errors=True)
        (OUT / d).mkdir(parents=True)
    jobs = []
    for ty in range(0, 48, BLOCK):
        for tx in range(0, 64, BLOCK):
            x0, y0, x1, y1 = extent(tx, ty)
            jobs.append((tx, ty, *([f for f, a, b in some if a[0] < x1 and b[0] > x0 and a[1] < y1 and b[1] > y0] for some in (sheets, crossings))))
    # memory is the limit: the buildings wait on disk, two blocks at a time, each in a fresh process
    with tempfile.TemporaryDirectory(dir=RAW) as tmp, Pool(int(sys.argv[1]) if len(sys.argv) > 1 else 2, maxtasksperchild=1) as pool:
        pages = [(p, tmp) for p in sorted((RAW / "buildings-hk").glob("page*.json"))]
        print(sum(pool.imap(sort_page, pages)), "buildings", flush=True)
        shaped = []
        ov = np.full((600, 800), SEABED, np.float32)
        tiles, tall, doors, st = [], [], [], [0, 0, 0, 0, 0, 0]
        # blocks are 2000 cells = 125 overview cells
        for tx, ty, tl, sh, tt, s, o, dd, info in pool.imap_unordered(stored_block, [(tmp, *j) for j in jobs], 1):
            y, x = ty * T // 16, tx * T // 16
            ov[y:y + o.shape[0], x:x + o.shape[1]] = o
            doors += dd
            tiles += tl; shaped += sh; tall += tt
            st = [st[0] + s[0], st[1] + s[1], max(st[2], s[2]), st[3] + s[3], st[4] + s[4], st[5] + s[5]]
            print(f"block {tx},{ty}: {s[0]} buildings, {s[3]} with a real shape {info}", flush=True)
    def bed(p):  # ground height at some points, from the finished tiles
        res = np.full(len(p), SEABED)
        km = np.floor(p / 1000).astype(int)
        for e, n in np.unique(km, axis=0).tolist():
            f, m = OUT / "tiles" / f"{e}_{n}.tile", (km == [e, n]).all(1)
            if f.exists():
                b = gzip.decompress(f.read_bytes())
                dm = np.frombuffer(b, "<i2", T * T, 4 + int(np.frombuffer(b, "<u4", 1)[0])).reshape(T, T)
                sea = np.frombuffer(b, np.uint8, T * T, 4 + int(np.frombuffer(b, "<u4", 1)[0]) + T * T * 2).reshape(T, T) & 1
                dm = np.where(sea, SEABED * 10, dm)
                res[m] = dm[((n * 1000 + 1000 - p[m, 1]) / CELL).astype(int).clip(0, T - 1), ((p[m, 0] - e * 1000) / CELL).astype(int).clip(0, T - 1)] / 10
        return res
    flat = lambda q: np.round((q - [W0, N0, 0]) * [10, -10, 10]).astype(int)
    tubes = [[round(w * 10), *flat(p).ravel().tolist()] for w, p in roads.tunnels(doors, bed)]
    gates = [[*flat(np.array(d[:3])).tolist(), round(d[3], 3), round(d[4] * 10)] for d in doors]
    net = roads.Network(W0, 8e5, 864000, N0)
    m = net.at >= 0  # share of each 20 m square that is road, for the view from far away
    cover = np.zeros((2400, 3200), np.float32)
    np.add.at(cover, (((N0 - net.p[m, 1]) / 20).astype(int).clip(0, 2399), ((net.p[m, 0] - W0) / 20).astype(int).clip(0, 3199)), net.width[net.line[m]] * roads.STEP / 400)
    shore = np.load(RAW / "hk_land.npy", mmap_mode="r")[:9600, :12800].reshape(2400, 4, 3200, 4).mean((1, 3))
    shore = (shore * 255).astype(np.uint8)
    use = np.load(RAW / "water_use.npz")["low"]
    lakes = np.concatenate([water.draw([r for (_, r), low in zip(water.load(), use) if not low], W0, N0 - y * 20, (600, 3200 * 4), 5).reshape(150, 4, 3200, 4).mean((1, 3)) for y in range(0, 2400, 150)])
    lakes = (lakes * 255).astype(np.uint8)
    js = json.dumps(dict(tubes=tubes, gates=gates), separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    (OUT / "roads.bin").write_bytes(gzip.compress(np.uint32(len(js)).tobytes() + js + np.stack([(cover.clip(0, 1) * 255).astype(np.uint8), shore], 2).tobytes() + lakes.tobytes(), 9))
    far = np.array(tall, float)
    size = np.maximum(far[:, 3], np.minimum(60, np.hypot(far[:, 4], far[:, 5]) / 30))  # as in tile.worker.js
    far = np.round((far[np.argsort(-size)] + [0, 0, 100, 0, 0, 0, 0]) * [1, 1, 10, 10, 10, 10, 10000]).clip(0, 65535).astype("<u2")
    (OUT / "overview.bin").write_bytes(gzip.compress(
        np.round(ov * 10).astype("<i2").tobytes() + far.T.tobytes(), 9))
    (OUT / "index.json").write_text(json.dumps(dict(tiles=tiles, shapes=shaped, buildings=st[0], estimated=st[1], shaped=st[3], tall=len(tall), bridges=st[5], v=int(time.time()))))
    mb = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(f"{len(tiles)} tiles, {mb:.0f} MB, {st[0]} buildings, {st[1]} heights estimated, tallest {st[2]:.0f} m, {len(tall)} in far view, "
          f"{st[3]} real shapes, {st[4]} triangles, {st[5]} bridges")
