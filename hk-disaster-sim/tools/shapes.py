"""Match the 3D building models to the footprint records, for build_tiles.py."""
import subprocess, tempfile
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.spatial import ConvexHull, QhullError

HERE = Path(__file__).resolve().parent


def load(path):
    z = np.load(path)
    off, nv, nf = z["off"], z["nv"], z["nf"]
    if not len(nv):
        return
    v, f = z["v"], z["f"]
    a = b = 0
    for k, i in enumerate(z["ids"]):
        yield str(i), v[a:a + nv[k]] / 50 + off[k], f[b:b + nf[k]].astype(np.int64)
        a += nv[k]; b += nf[k]


def centre(b):
    r = b["r"][0]
    return r.min(0), r.max(0)


def match(v, f, lo, hi, grid, new, parts, rng):
    """Which records does one model show? Adds (record, vertices, triangles) to parts."""
    near = {id(b): b for gx in range(int(lo[0] // 50), int(hi[0] // 50) + 1) for gy in range(int(lo[1] // 50), int(hi[1] // 50) + 1)
            for b in grid.get((gx, gy), []) if (b["lo"] < hi[:2]).all() and (b["hi"] > lo[:2]).all()}
    near = sorted(near.values(), key=lambda b: ("p" in b, b["t"] or 0))
    res = max(0.5, float((hi - lo)[:2].max()) / 240)
    w, h = (np.ceil((hi - lo)[:2] / res).astype(int) + 1).tolist()
    im = Image.new("I", (w, h))
    dr = ImageDraw.Draw(im)
    for k, b in enumerate(near):
        dr.polygon([((x - lo[0]) / res, (y - lo[1]) / res) for x, y in b["r"][0]], fill=k + 1)
    own = np.asarray(im)
    # where the model has a roof, seen from above
    t = v[f]
    up = np.abs(np.cross(t[:, 1, :2] - t[:, 0, :2], t[:, 2, :2] - t[:, 0, :2])) / 2
    c = np.minimum(np.ceil(up * 3 / res ** 2), 4000).astype(int)
    c[up < 1e-3] = 0
    i = np.repeat(np.arange(len(t)), c)
    if not len(i):
        return
    r1, r2 = np.sqrt(rng.random(len(i)))[:, None], rng.random(len(i))[:, None]
    p = (t[i, 0] * (1 - r1) + t[i, 1] * r1 * (1 - r2) + t[i, 2] * r1 * r2)[:, :2]
    q = ((p - lo[:2]) / res).astype(int)
    cells = np.unique(q[:, 1].clip(0, h - 1) * w + q[:, 0].clip(0, w - 1))
    cnt = np.bincount(own.ravel()[cells], minlength=len(near) + 1)
    cand = [k for k in range(1, len(near) + 1) if cnt[k] and (cnt[k] > 0.1 * len(cells) or cnt[k] * res ** 2 > 0.3 * near[k - 1]["area"])]
    if not cand:
        if cnt[1:].sum() > 0.3 * len(cells):
            return  # a small piece on top of something else
        try:
            pts = v[:, :2]
            ring = pts[ConvexHull(pts).vertices]
        except QhullError:
            return
        ring = np.vstack([ring, ring[:1]])
        area = len(cells) * res ** 2
        if area < 15:
            return
        b = dict(k="Tower", n="", b=float(lo[2]), t=float(hi[2]), s=None, r=[ring], c=tuple(((lo + hi) / 2)[:2]),
                 lo=ring.min(0), hi=ring.max(0), seen=area, area=area, mesh=[], new=True)
        new.append(b)
        parts.append((b, v, f))
        return
    for k in cand:
        near[k - 1]["seen"] += cnt[k] * res ** 2
    if len(cand) == 1:
        parts.append((near[cand[0] - 1], v, f))
        return
    # several records share this model (a podium and its towers): split the triangles
    good = np.isin(own, cand)
    idx = nd.distance_transform_edt(~good, return_distances=False, return_indices=True)
    own = own[tuple(idx)]
    m = t.mean(1)
    who = own[((m[:, 1] - lo[1]) / res).astype(int).clip(0, h - 1), ((m[:, 0] - lo[0]) / res).astype(int).clip(0, w - 1)].copy()
    at = {id(near[k - 1]): k for k in cand}
    for k in cand:
        b = near[k - 1]
        if "p" in b and id(b["p"]) in at and b["b"] is not None:
            who[(who == k) & (m[:, 2] < b["b"] - 0.5)] = at[id(b["p"])]
    for k in cand:
        s = f[who == k]
        if len(s):
            u, inv = np.unique(s, return_inverse=True)
            parts.append((near[k - 1], v[u], inv.reshape(-1, 3)))


def attach(blds, sheets, inside):
    """Give each record the simplified triangles of its own building: b["mesh"] = (vertices, triangles).
    A model with no record becomes a new record. Returns the records, new ones included.
    One sheet at a time: a dense square kilometre has millions of triangles."""
    grid, new = {}, []
    for b in blds:
        lo, hi = centre(b)
        b["lo"], b["hi"], b["seen"], b["mesh"] = lo, hi, 0.0, []
        r = b["r"][0]
        b["area"] = abs(float((r[:-1, 0] - r[0, 0]) @ (r[1:, 1] - r[0, 1]) - (r[1:, 0] - r[0, 0]) @ (r[:-1, 1] - r[0, 1]))) / 2
        for gx in range(int(lo[0] // 50), int(hi[0] // 50) + 1):
            for gy in range(int(lo[1] // 50), int(hi[1] // 50) + 1):
                grid.setdefault((gx, gy), []).append(b)
    for b in blds:  # the part of a podium that is not under its towers
        if "p" in b:
            b["p"]["area"] = max(b["p"]["area"] - b["area"], 0.2 * b["p"]["area"])
    rng = np.random.default_rng(1)
    done = set()
    for sheet in sheets:
        parts = []
        for name, v, f in load(sheet):
            lo, hi = v.min(0), v.max(0)
            if name in done or hi[2] - lo[2] < 1.5 or not inside((lo + hi) / 2):
                continue
            done.add(name)
            match(v, f, lo, hi, grid, new, parts, rng)
        for (b, _, _), mesh in zip(parts, simplify([p[1:] for p in parts])):
            b["mesh"].append(mesh)
    for b in blds + new:
        if b["mesh"] and b["seen"] < 0.4 * b["area"]:
            b["mesh"] = []  # covers too little of it: keep the plain block
        if b["mesh"]:
            n = np.cumsum([0] + [len(v) for v, _ in b["mesh"]])
            b["mesh"] = (np.concatenate([v for v, _ in b["mesh"]]), np.concatenate([f + n[k] for k, (_, f) in enumerate(b["mesh"])]))
    return blds + new


def bridges(sheets, inside, level):
    """Bridges, flyovers and footbridges as records of kind Bridge. level(x, y) = ground or sea height."""
    todo, done = [], set()
    for sheet in sheets:
        for name, v, f in load(sheet):
            if name in done or not inside((v.min(0) + v.max(0)) / 2):
                continue
            done.add(name)
            g = level(v[:, 0], v[:, 1])
            if np.percentile(v[:, 2] - g, 90) > 2 and np.ptp(v[:, :2], 0).max() > 4:  # not a subway or a kerb
                todo.append((v, f, float(g.min()), name))
    res = []
    for (v, f), (_, _, g, name) in zip(simplify([t[:2] for t in todo], 0.2), todo):
        try:
            ring = v[ConvexHull(v[:, :2]).vertices, :2]
        except QhullError:
            continue
        res.append(dict(k="Bridge", id=name, n="", b=g, t=max(roof_height(v, f), g + 2), s=None, r=[np.vstack([ring, ring[:1]])],
                        c=tuple(((v.min(0) + v.max(0)) / 2)[:2]), mesh=(v, f)))
    return res


def roof_height(v, f):
    """Height of the main roof: the level with 15% of the roof area above it (ignores masts)."""
    t = v[f]
    a = np.abs(np.cross(t[:, 1, :2] - t[:, 0, :2], t[:, 2, :2] - t[:, 0, :2]))
    z = t[:, :, 2].mean(1)
    o = np.argsort(-z)
    s = np.cumsum(a[o])
    return float(z[o][np.searchsorted(s, 0.15 * s[-1])]) if s[-1] > 0 else float(v[:, 2].max())


def node(mode, data, out, extra=""):
    with tempfile.TemporaryDirectory() as d:
        a = Path(d) / "in"
        with open(a, "wb") as h:
            for part in data:
                part.tofile(h)
        subprocess.run(["node", str(HERE / "simplify.mjs"), mode, str(a), str(out or Path(d) / "out"), str(extra)], check=True)
        return None if out else np.fromfile(Path(d) / "out", "<u4")


def simplify(meshes, error=0.1):
    """[(vertices, triangles)] -> the same with far fewer triangles, at most about `error` metres off."""
    if not meshes:
        return []
    org = [np.floor(v.min(0)) for v, _ in meshes]
    data = [np.array([len(meshes)], "<u4")]
    for (v, f), o in zip(meshes, org):
        data += [np.array([len(v), f.size], "<u4"), (v - o).astype("<f4"), f.astype("<u4")]
    raw, k, out = node("simplify", data, None, error), 0, []
    for o in org:
        nv, ni = int(raw[k]), int(raw[k + 1]); k += 2
        v = raw[k:k + nv * 3].view("<f4").reshape(-1, 3) + o; k += nv * 3
        out.append((v, raw[k:k + ni].reshape(-1, 3).astype(np.int64))); k += ni
    return out


def compact(v, f, x0, y1):
    """Whole decimetres from the tile's north-west corner; None if nothing is left."""
    q = np.round((v - [x0, y1, 0]) * [10, -10, 10]).astype(np.int64)
    q, inv = np.unique(q, axis=0, return_inverse=True)
    f = inv.reshape(-1)[f]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    return (q, f) if len(f) and np.abs(q).max() < 32768 else None


def write(tiles, out, extra=""):
    """[(east km, north km, [(vertices, triangles)])] -> out/<E>_<N>.shape"""
    data = [np.array([len(tiles)], "<u4")]
    for e, n, meshes in tiles:
        data.append(np.array([e, n, len(meshes)], "<u4"))
        for v, f in meshes:
            data += [np.array([len(v), f.size], "<u4"), v.astype("<i4"), f.astype("<u4")]
    if tiles:
        node("encode", data, out, extra)
