"""Download the ground surface and the bridges (Lands Department, 3D Visualisation Map) into
data-raw/ground/, one .npz per map sheet. The 5 m terrain model has bridges as raised ground
and is older than the airport's third runway.

  python tools/fetch_ground.py list   # what each sheet holds -> data-raw/ground.json, about 30 MB of traffic
  python tools/fetch_ground.py        # resumes where it stopped
"""
import json, struct, sys, time, urllib.parse, zipfile, zlib
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import fetch_models as m

OUT, LIST = m.OUT.parent / "ground", m.OUT.parent / "ground.json"
PARTS = ("INFRASTRUCTURE", "TERRAIN")


def sheets():
    k = 0
    while True:
        q = dict(where="1=1", outFields="SHEETNO,Format_glTF", returnGeometry="true", outSR=2326, orderByFields="OBJECTID",
                 resultOffset=k, resultRecordCount=1000, f="json")
        part = json.loads(m.fetch(m.INDEX + "?" + urllib.parse.urlencode(q)))["features"]
        for f in part:
            r = np.array(f["geometry"]["rings"][0])
            yield f["attributes"]["SHEETNO"], f["attributes"]["Format_glTF"], [*r.min(0).round().tolist(), *r.max(0).round().tolist()]
        k += len(part)
        if len(part) < 1000:
            return


def contents(job):
    name, url, box = job
    try:
        z = zipfile.ZipFile(m.Tail(url, 8192))
    except Exception as e:
        return name, f"{type(e).__name__} {e}"
    items = sorted(z.infolist(), key=lambda i: i.header_offset)
    ends = [i.header_offset for i in items[1:]] + [z.start_dir]
    return name, dict(url=url, box=box, files=[(i.filename, i.header_offset, e, i.compress_size, i.compress_type, i.CRC)
                      for i, e in zip(items, ends) if i.filename.startswith(PARTS) and i.compress_size and i.filename.endswith((".bin", ".gltf"))])


def make_list():
    have = json.loads(LIST.read_text()) if LIST.exists() else {}
    todo = [j for j in sheets() if j[0] not in have]
    print(len(todo), "to list", flush=True)
    t = time.time()
    with ThreadPoolExecutor(m.CONNECTIONS) as pool:
        for n, (name, r) in enumerate(pool.map(contents, todo), 1):
            if isinstance(r, str):
                print("!", name, r, flush=True)
            else:
                have[name] = r
            if n % 200 == 0:
                LIST.write_text(json.dumps(have)); print(n, f"{time.time() - t:.0f} s", flush=True)
    LIST.write_text(json.dumps(have))


def pull(url, files):
    """The named files of a remote zip, joined into few reads."""
    spans = []
    for _, a, e, *_ in files:
        if spans and a - spans[-1][1] < 100000 and e - spans[-1][0] < 16 << 20:
            spans[-1][1] = e
        else:
            spans.append([a, e])
    data = [(a, b"".join(m.fetch(url, (k, min(b, k + m.PIECE))) for k in range(a, b, m.PIECE))) for a, b in spans]
    out = {}
    for name, at, _, size, kind, crc in files:
        a, d = next((a, d) for a, d in data if a <= at < a + len(d))
        o = at - a
        n, x = struct.unpack("<HH", d[o + 26:o + 30])
        raw = d[o + 30 + n + x:o + 30 + n + x + size]
        out[name] = zlib.decompress(raw, -15) if kind == 8 else raw
        if zlib.crc32(out[name]) != crc:
            raise OSError("damaged data")
    return out


def raster(tri, west, north, w, h):
    """Height of a triangulated surface at the centres of 5 m cells; nan where there is none."""
    z = np.full((h, w), np.nan)
    q = (tri[:, :, :2] - [west, north]) * [0.2, -0.2] - 0.5  # in cells
    lo, hi = np.ceil(q.min(1) - 1e-6).astype(int), np.floor(q.max(1) + 1e-6).astype(int)
    lo, hi = np.maximum(lo, 0), np.minimum(hi, [w - 1, h - 1])
    ok = (hi >= lo).all(1)
    q, zt, lo, hi = q[ok], tri[ok, :, 2], lo[ok], hi[ok]
    n = (hi - lo + 1).prod(1)
    for some in np.array_split(np.arange(len(n)), max(1, int(n.sum() // 2000000))):
        i = np.repeat(some, n[some])
        k = np.arange(len(i)) - np.repeat(np.cumsum(n[some]) - n[some], n[some])
        wide = (hi - lo + 1)[i, 0]
        x, y = lo[i, 0] + k % wide, lo[i, 1] + k // wide
        a, b, c = q[i, 0], q[i, 1] - q[i, 0], q[i, 2] - q[i, 0]
        det = b[:, 0] * c[:, 1] - b[:, 1] * c[:, 0]
        px, py = x - a[:, 0], y - a[:, 1]
        with np.errstate(divide="ignore", invalid="ignore"):
            u, v = (px * c[:, 1] - py * c[:, 0]) / det, (b[:, 0] * py - b[:, 1] * px) / det
            s = (u >= -1e-6) & (v >= -1e-6) & (u + v <= 1 + 1e-6)
        val = zt[i, 0] + u * (zt[i, 1] - zt[i, 0]) + v * (zt[i, 2] - zt[i, 0])
        z[y[s], x[s]] = val[s]
    return z


def get(job):
    name, d, ground = job
    out = OUT / f"{name}.npz"
    try:
        files = pull(d["url"], [f for f in d["files"] if ground or f[0].startswith("INFRA")])
        ids, off, V, F, tri = [], [], [], [], []
        for k, o, v, f in m.meshes(files):
            if k[0] == "T":
                tri.append((v / 50 + o)[f])
            else:
                ids.append(k); off.append(o); V.append(v); F.append(f.astype(np.uint32))
        x0, y0, x1, y1 = [round(c / 50) * 50 for c in d["box"]]
        z = raster(np.concatenate(tri), x0, y1, (x1 - x0) // 5, (y1 - y0) // 5) if tri else np.zeros((0, 0))
        tmp = out.with_suffix(".part")
        with open(tmp, "wb") as h:
            np.savez_compressed(h, west=x0, north=y1, z=z.astype("<f4"), ids=np.array(ids, "U40"), off=np.array(off, float).reshape(-1, 3),
                                nv=np.array([len(v) for v in V], int), nf=np.array([len(f) for f in F], int),
                                v=np.concatenate(V) if V else np.zeros((0, 3), np.int32), f=np.concatenate(F) if F else np.zeros((0, 3), np.uint32))
        tmp.replace(out)
        return sum(f[3] for f in d["files"] if ground or f[0].startswith("INFRA"))
    except Exception as e:
        return f"{name}: {type(e).__name__} {e}"


def wanted():
    """Sheets with a bridge, or with land that the 5 m terrain model does not have."""
    land = np.load(m.OUT.parent / "hk_land.npy", mmap_mode="r")
    new = land & np.load(m.OUT.parent / "hk_sea.npy", mmap_mode="r")
    deck = ~land & (np.load(m.OUT.parent / "hk_dtm.npy", mmap_mode="r") > 12)  # high above what is now sea: a bridge
    for name, d in json.loads(LIST.read_text()).items():
        x0, y0, x1, y1 = d["box"]
        infra = sum(f[3] for f in d["files"] if f[0].startswith("INFRA"))
        at = np.s_[max(0, int((848000 - y1) // 5)):max(0, int((848000 - y0) // 5)), max(0, int((x0 - 800000) // 5)):max(0, int((x1 - 800000) // 5))]
        c, coast = new[at], (~land[at]).sum() > 100
        bridge = deck[at].sum() > 15
        if infra or bridge or c.sum() > 150:
            yield name, d, infra > 100000 or coast or bridge or c.sum() > 150  # small footbridges on land do no harm


if __name__ == "__main__":
    if sys.argv[1:] == ["list"]:
        make_list(); sys.exit()
    OUT.mkdir(exist_ok=True)
    jobs = list(wanted())
    def have(name, ground):
        f = OUT / f"{name}.npz"
        return f.exists() and (not ground or np.load(f)["z"].size > 0)
    todo = [j for j in jobs if not have(j[0], j[2])]
    size = lambda js: sum(f[3] for _, d, g in js for f in d["files"] if g or f[0].startswith("INFRA")) / 1e6
    print(f"{len(jobs)} sheets, {size(jobs):.0f} MB; to fetch {len(todo)}, {size(todo):.0f} MB", flush=True)
    if sys.argv[1:] == ["size"]:
        sys.exit()
    todo.sort(key=lambda j: not (j[1]["box"][0] < 830000 and 815000 < j[1]["box"][1] < 827000))  # airport and big bridges first
    got, t = 0, time.time()
    with ThreadPoolExecutor(m.CONNECTIONS) as pool:
        for n, r in enumerate(pool.map(get, todo), 1):
            if isinstance(r, str):
                print("!", r, flush=True)
            else:
                got += r
            if n % 25 == 0:
                print(f"{n}/{len(todo)}  {got / 1e6:.0f} MB  {time.time() - t:.0f} s", flush=True)
    print("done", flush=True)
