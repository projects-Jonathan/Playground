"""Download the real 3D shape of every building (Lands Department, 3D Visualisation Map,
non-textured models) into data-raw/models/, one .npz per map sheet.

  python tools/fetch_models.py        # resumes where it stopped

The full zips are about 150 GB, mostly aerial photos. The server allows partial reads, so only the
list of contents and the BUILDING part of each zip are fetched: 1-2 GB for all 3,456 sheets.
"""
import http.client, io, json, struct, threading, time, urllib.parse, zipfile, zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np

OUT = Path(__file__).resolve().parent.parent / "data-raw" / "models"
TILES = OUT.parent.parent / "data" / "tiles"
INDEX = ("https://portal.csdi.gov.hk/server/rest/services/common/"
         "landsd_rcd_1742809441342_98380/FeatureServer/0/query")
CONNECTIONS, PIECE = 6, 1 << 20  # a dropped connection costs one piece at most


local = threading.local()


def fetch(url, span=None):
    """Whole reply, or bytes span[0] up to span[1]; span = -n: the last n bytes and the full size."""
    u = urllib.parse.urlsplit(url)
    head = {"User-Agent": "Mozilla/5.0"}
    if span is not None:
        head["Range"] = f"bytes={span}" if isinstance(span, int) else f"bytes={span[0]}-{span[1] - 1}"
    for attempt in range(6):
        try:
            c = getattr(local, "c", None)
            if c is None or c.host != u.netloc:  # one connection per thread, kept open
                c = local.c = http.client.HTTPSConnection(u.netloc, timeout=60)
            c.request("GET", f"{u.path}?{u.query}", headers=head)
            r = c.getresponse()
            if r.status == 404:
                r.read()
                raise FileNotFoundError(404)
            if r.status != (200 if span is None else 206):
                raise OSError(f"status {r.status}")  # also when a partial read is refused: never pull a whole zip
            body = r.read()
            if span is None:
                return body
            if isinstance(span, int):
                return body, int(r.headers["Content-Range"].split("/")[1])
            if len(body) != span[1] - span[0]:
                raise OSError("short read")
            return body
        except FileNotFoundError:
            raise
        except (OSError, http.client.HTTPException):
            if getattr(local, "c", None):
                local.c.close()
            local.c = None
            if attempt == 5:
                raise
            time.sleep(3 * 2 ** attempt)


class Tail(io.BytesIO):
    """The end of a remote file, placed at its true offset, enough for zipfile to list the contents."""
    def __init__(self, url, first=65600):
        end, self.size = fetch(url, -first)
        size = self.size
        k = end.rfind(b"PK\5\6")
        if k < 0:
            raise zipfile.BadZipFile("no directory")
        length, start = struct.unpack("<II", end[k + 12:k + 20])
        have = size - len(end)
        self.start = min(start, have)
        self.data = (fetch(url, (start, have)) if start < have else b"") + end
        self.pos = 0

    def seekable(self): return True
    def tell(self): return self.pos
    def seek(self, o, w=0):
        self.pos = o if w == 0 else self.pos + o if w == 1 else self.size + o
        return self.pos
    def read(self, n=-1):
        a = self.pos - self.start
        if a < 0:
            raise OSError("outside the part that was fetched")
        d = self.data[a:] if n is None or n < 0 else self.data[a:a + n]
        self.pos += len(d)
        return d


def walk(g, ids, m):
    """Every node with its position matrix."""
    for i in ids:
        q = g["nodes"][i]
        if "matrix" in q:
            here = m @ np.array(q["matrix"], float).reshape(4, 4).T
        else:
            x, y, z, w = q.get("rotation", (0, 0, 0, 1))
            r = np.eye(4)
            r[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * q.get("scale", (1, 1, 1))
            r[:3, 3] = q.get("translation", (0, 0, 0))
            here = m @ r
        yield q, here
        yield from walk(g, q.get("children", []), here)


def meshes(files):
    """name, vertices (E, N, height), triangles; vertices that coincide are joined."""
    for name in sorted(k for k in files if k.endswith(".gltf")):
        try:
            g, b = json.loads(files[name].decode("utf8")), files[name[:-5] + ".bin"]
        except (ValueError, KeyError) as e:  # damaged at the source, although the zip's checksum is right
            print("skipped", name, len(files[name]), "bytes, starts", files[name][:12], flush=True)
            continue
        V, F, n = [], [], 0
        for node, m in walk(g, g["scenes"][g.get("scene", 0)]["nodes"], np.eye(4)):
            for p in g["meshes"][node["mesh"]]["primitives"] if "mesh" in node else []:
                def get(i, kind, w):
                    a = g["accessors"][i]
                    v = g["bufferViews"][a["bufferView"]]
                    return np.frombuffer(b, kind, a["count"] * w, v.get("byteOffset", 0) + a.get("byteOffset", 0))
                if p.get("mode", 4) != 4:
                    continue
                v = get(p["attributes"]["POSITION"], "<f4", 3).reshape(-1, 3).astype(float)
                i = p.get("indices")
                f = (np.arange(len(v)) if i is None else
                     get(i, {5121: "u1", 5123: "<u2", 5125: "<u4"}[g["accessors"][i]["componentType"]], 1)).astype(np.int64)
                v = v @ m[:3, :3].T + m[:3, 3]
                V.append(v[:, [0, 2, 1]] * [1, -1, 1])  # glTF x, y up, -z -> east, north, height
                F.append(f.reshape(-1, 3) + n); n += len(v)
        if not V:
            continue
        off = np.floor(V[0].min(0))
        v, f = np.round((np.concatenate(V) - off) * 50).astype(np.int32), np.concatenate(F)  # 2 cm
        v, inv = np.unique(v, axis=0, return_inverse=True)
        f = inv.reshape(-1)[f]
        f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
        if len(f):
            yield name.split("/")[-1][:-5], off, v, f


def sheet(job):
    name, url = job
    out = OUT / f"{name}.npz"
    if out.exists():
        return 0
    z = zipfile.ZipFile(Tail(url))
    items = sorted(z.infolist(), key=lambda i: i.header_offset)
    ends = [i.header_offset for i in items[1:]] + [z.start_dir]
    want = [(i, e) for i, e in zip(items, ends) if i.filename.startswith("BUILDING/") and i.compress_size
            and i.filename.endswith((".gltf", ".bin"))]  # two sheets have gigabytes of photos in there
    spans = []
    for i, e in want:
        if spans and i.header_offset - spans[-1][1] < 100000 and e - spans[-1][0] < 16 << 20:
            spans[-1][1] = e
        else:
            spans.append([i.header_offset, e])
    data = [(a, b"".join(fetch(url, (k, min(b, k + PIECE))) for k in range(a, b, PIECE))) for a, b in spans]
    files = {}
    for i, e in want:
        a, d = next((a, d) for a, d in data if a <= i.header_offset < a + len(d))
        o = i.header_offset - a
        n, x = struct.unpack("<HH", d[o + 26:o + 30])
        raw = d[o + 30 + n + x:o + 30 + n + x + i.compress_size]
        body = zlib.decompress(raw, -15) if i.compress_type == 8 else raw
        if zlib.crc32(body) != i.CRC:
            raise OSError(f"{name}: damaged data")
        files[i.filename] = body
    ids, off, V, F, nv, nf = [], [], [], [], [], []
    for k, o, v, f in meshes(files):
        ids.append(k); off.append(o); V.append(v); F.append(f.astype(np.uint32)); nv.append(len(v)); nf.append(len(f))
    tmp = out.with_suffix(".part")
    with open(tmp, "wb") as h:
        np.savez_compressed(h, ids=np.array(ids, "U40"), off=np.array(off, float).reshape(-1, 3), nv=np.array(nv, int), nf=np.array(nf, int),
                            v=np.concatenate(V) if V else np.zeros((0, 3), np.int32), f=np.concatenate(F) if F else np.zeros((0, 3), np.uint32))
    tmp.replace(out)
    return sum(len(d) for _, d in data)


def safe(job):
    try:
        return sheet(job)
    except Exception as e:
        return f"{job[0]}: {type(e).__name__} {e}"


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    jobs, k = [], 0
    while True:
        q = dict(where="1=1", outFields="SHEETNO,Format_glTF", returnGeometry="true", outSR=2326, orderByFields="OBJECTID",
                 resultOffset=k, resultRecordCount=1000, f="json")
        part = json.loads(fetch(INDEX + "?" + urllib.parse.urlencode(q)))["features"]
        for f in part:
            r = np.array(f["geometry"]["rings"][0]).mean(0) // 1000
            tile = TILES / f"{r[0]:.0f}_{r[1]:.0f}.tile"
            jobs.append((-tile.stat().st_size if tile.exists() else 0, f["attributes"]["SHEETNO"], f["attributes"]["Format_glTF"]))
        k += len(part)
        if len(part) < 1000:
            break
    jobs = [j[1:] for j in sorted(jobs)]  # built-up areas first
    todo = [j for j in jobs if not (OUT / f"{j[0]}.npz").exists()]
    print(len(jobs), "sheets,", len(todo), "to fetch", flush=True)
    got, bad, t = 0, [], time.time()
    with ThreadPoolExecutor(CONNECTIONS) as pool:
        for n, r in enumerate(pool.map(safe, todo), 1):
            if isinstance(r, str):
                bad.append(r); print("!", r, flush=True)
            else:
                got += r
            if n % 100 == 0:
                print(f"{n}/{len(todo)}  {got / 1e6:.0f} MB  {time.time() - t:.0f} s", flush=True)
    print(f"done: {got / 1e6:.0f} MB, {len(bad)} sheets failed (run again to retry them)")
