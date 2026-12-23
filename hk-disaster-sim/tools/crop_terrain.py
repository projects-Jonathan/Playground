"""Unpack the territory DTM text once into fast arrays: data-raw/hk_dtm.npy and hk_sea.npy.

Grid is 12800 x 9600 cells of 5 m; row 0 is the north edge (HK1980 Grid 848000 N, 800000 E).
"""
import io, zipfile
from pathlib import Path
import numpy as np
from scipy import ndimage as nd

RAW = Path(__file__).resolve().parent.parent / "data-raw"

with zipfile.ZipFile(RAW / "Whole_HK_DTM_5m.zip") as z, z.open("Whole_HK_DTM_5m.asc") as raw:
    f = io.BufferedReader(raw, 1 << 20)
    h = {}
    for _ in range(6):
        k, v = f.readline().split()
        h[k.decode().lower()] = float(v)
    nc, nr = int(h["ncols"]), int(h["nrows"])
    top = h["yllcorner"] + nr * h["cellsize"]
    assert abs(top - 848002.5) < 0.1 and abs(h["xllcorner"] - 799997.5) < 0.1, h
    a = np.zeros((9600, 12800), np.float32)
    for r in range(min(nr, 9600)):
        a[r, :nc] = np.fromstring(f.readline(), np.float32, sep=" ")[:12800]
a[a < -100] = 0
np.save(RAW / "hk_dtm.npy", a)
lab, _ = nd.label(a <= 0.5)
size = np.bincount(lab.ravel())
size[0] = 0
sea = (size > 4000)[lab]  # over 0.1 km2 of zero height is sea; smaller is a gap in the data
np.save(RAW / "hk_sea.npy", sea)
print(a.shape, a.max(), f"land {(~sea).sum() * 25e-6:.0f} km2")
