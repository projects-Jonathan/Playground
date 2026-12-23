"""Download the raw open data (Lands Department, HKSAR) into data-raw/.

  python tools/fetch_data.py          # skips anything already downloaded

Terrain  : 5 m Digital Terrain Model, whole territory, one 29 MB zip
Buildings: every footprint in Hong Kong with base/top heights, about 240 MB in pages
"""
import json, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RAW = Path(__file__).resolve().parent.parent / "data-raw"
DTM = "https://www.landsd.gov.hk/landsd_psi_data/SMO/data/Whole_HK_DTM_5m.zip"
BLD = ("https://portal.csdi.gov.hk/server/rest/services/common/"
       "landsd_rcd_1637211194312_35158/FeatureServer/0/query")
PAGE = 3000


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read()
        except OSError:
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


def page(n):
    f = RAW / "buildings-hk" / f"page{n:03d}.json"
    if not f.exists():
        q = dict(where="1=1", outSR=2326, geometryPrecision=2, orderByFields="OBJECTID",
                 outFields="BuildingBlockType,BuildingCSUID,BuildingNameEN,BuildingNameTC,"
                           "BaseHeight,TopHeight,Storeys",
                 resultOffset=n * PAGE, resultRecordCount=PAGE, f="geojson")
        body = get(BLD + "?" + urllib.parse.urlencode(q))
        if "features" not in json.loads(body):
            raise RuntimeError(body[:300])
        tmp = f.with_suffix(".part")
        tmp.write_bytes(body)
        tmp.replace(f)
        time.sleep(0.4)  # fair use
    print(f.name, f.stat().st_size, flush=True)


if __name__ == "__main__":
    (RAW / "buildings-hk").mkdir(parents=True, exist_ok=True)
    z = RAW / "Whole_HK_DTM_5m.zip"
    if not z.exists():
        print("downloading terrain (29 MB)", flush=True)
        z.write_bytes(get(DTM))
    total = json.loads(get(BLD + "?where=1%3D1&returnCountOnly=true&f=json"))["count"]
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(page, range(-(-total // PAGE))))
    print("done", total)
