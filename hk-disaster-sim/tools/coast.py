"""Land and sea on the 5 m grid from the current 1:5,000 map -> data-raw/hk_land.npy (True = land),
and the coastline itself -> data-raw/coast_lines.npz.

The 5 m terrain model shows bridges as land and is older than the airport's third runway. The coastline
is hk_terrestrial.geojson from github.com/aknopla/hk-terrestrial-geojson, which joins the land polygons of
the Lands Department's iB5000 Digital Topographic Map.
"""
import json, math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd

RAW = Path(__file__).resolve().parent.parent / "data-raw"
W0, N0, NX, NY, CELL, SS = 800000, 848000, 12800, 9600, 5, 2


def grid(lon, lat):
    """WGS 84 degrees -> Hong Kong 1980 Grid (Lands Department's published formulas, within about 1 m)."""
    p, l = np.radians(lat + 5.5 / 3600), np.radians(lon - 8.8 / 3600)
    p0, l0 = math.radians(22 + 18 / 60 + 43.68 / 3600), math.radians(114 + 10 / 60 + 42.80 / 3600)
    a, e2 = 6378388.0, 6.722670022e-3
    A0, A2, A4 = 1 - e2 / 4 - 3 * e2 ** 2 / 64, 3 / 8 * (e2 + e2 ** 2 / 4), 15 / 256 * e2 ** 2
    M = lambda q: a * (A0 * q - A2 * np.sin(2 * q) + A4 * np.sin(4 * q))
    nu = a / np.sqrt(1 - e2 * np.sin(p) ** 2)
    psi = (1 - e2 * np.sin(p) ** 2) / (1 - e2)
    d, t = l - l0, np.tan(p)
    N = 819069.80 + (M(p) - M(p0)) + nu * np.sin(p) * d ** 2 / 2 * np.cos(p)
    E = 836694.05 + nu * d * np.cos(p) + nu * d ** 3 / 6 * np.cos(p) ** 3 * (psi - t ** 2)
    return E, N


class Coast:
    """Exact coastline, one map tile at a time."""

    def __init__(self, west, south, east, north):
        d = np.load(RAW / "coast_lines.npz")
        rings = np.split(d["p"], d["first"][1:-1])
        self.rings = [r for r in rings if r[:, 0].max() > west and r[:, 0].min() < east and r[:, 1].max() > south and r[:, 1].min() < north]
        self.old = np.load(RAW / "hk_sea.npy", mmap_mode="r")

    def field(self, x0, y1):
        """400 x 400 pixels of 2.5 m: 128 on the coastline, 16 a metre, more on land. For the 1 km tile with this north-west corner."""
        M, S = 12, 1024  # margin, pixels of 1 m
        im = Image.new("L", (S, S))
        dr = ImageDraw.Draw(im)
        for r in self.rings:
            if r[:, 0].max() < x0 - M or r[:, 0].min() > x0 + 1012 or r[:, 1].max() < y1 - 1012 or r[:, 1].min() > y1 + M:
                continue
            q = np.stack([r[:, 0] - x0 + M, y1 + M - r[:, 1]], 1).clip(-5000, 6000) - 0.5
            q = np.round(q).astype(int)
            q = q[np.r_[True, (np.diff(q, axis=0) != 0).any(1)]]
            if len(q) > 2:
                dr.polygon(q.ravel().tolist(), fill=1)
        land = np.asarray(im) > 0
        if x0 >= 836000 and y1 > 826000:  # water that the map counts as land, see below
            r, c = int((N0 - y1) / CELL) - 3, int((x0 - W0) / CELL) - 3
            i, j = np.arange(r, r + 207).clip(0, NY - 1), np.arange(c, c + 207).clip(0, NX - 1)
            g = nd.gaussian_filter(self.old[i][:, j].astype(np.float32), 0.8)
            y, x = np.mgrid[:S, :S]
            land = land & (nd.map_coordinates(g, [(y - M + 0.5) / 5 + 2.5, (x - M + 0.5) / 5 + 2.5], order=1, mode="nearest") < 0.5)
        if land.all() or not land.any():
            return np.full((400, 400), 255 if land.all() else 0, np.uint8)
        d = nd.distance_transform_edt(land) - nd.distance_transform_edt(~land)
        d = nd.gaussian_filter(np.where(d > 0, d - 0.5, d + 0.5).clip(-14, 14).astype(np.float32), 1.0)
        i = np.arange(400) * 2.5 + 1.25 + M - 0.5
        yy, xx = np.meshgrid(i, i, indexing="ij")
        return np.round(128 + 16 * nd.map_coordinates(d, [yy, xx], order=1)).clip(0, 255).astype(np.uint8)


if __name__ == "__main__":
    g = json.loads((RAW / "coast" / "hk_terrestrial.geojson").read_text(encoding="utf8"))
    g = (g["features"][0] if "features" in g else g).get("geometry", g)
    rings = [np.stack(grid(*np.array(p[0], float).T), 1) for p in g["coordinates"]]
    np.savez_compressed(RAW / "coast_lines.npz", p=np.concatenate(rings).astype(np.float64), first=np.cumsum([0] + [len(r) for r in rings]))
    land = np.zeros((NY, NX), bool)
    H = 800  # rows at a time, to save memory
    for top in range(0, NY, H):
        im = Image.new("L", (NX * SS, H * SS))
        dr = ImageDraw.Draw(im)
        for r in rings:
            q = (np.stack([r[:, 0] - W0, N0 - r[:, 1]], 1) / CELL - [0, top]) * SS - 0.5
            if q[:, 1].max() > 0 and q[:, 1].min() < H * SS:
                dr.polygon(q.ravel().tolist(), fill=1)
        land[top:top + H] = np.asarray(im).reshape(H, SS, NX, SS).sum((1, 3)) * 2 >= SS * SS
    # that map counts Plover Cove reservoir and the Shing Mun river as land: keep them as water
    old, r, c = np.load(RAW / "hk_sea.npy", mmap_mode="r"), int((N0 - 826000) / CELL), int((836000 - W0) / CELL)
    land[:r, c:] &= ~old[:r, c:]
    np.save(RAW / "hk_land.npy", land)
    print(f"land {land.sum() * CELL * CELL / 1e6:.1f} km2")
