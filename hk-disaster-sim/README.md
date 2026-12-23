# HK Disaster Sim

Flood, blow up or shake any part of Hong Kong in 3D, in the browser.

## Run

No build step. From the Playground folder:

```bash
python -m http.server 8765
```

Then open http://localhost:8765/hk-disaster-sim/. It has to be served; opening the file directly will not work.

- Pick a place from the list, or click the overview map. A 4 x 3 km area around it loads in full detail.
- Click the 3D view to set the target. Drag to move, right-drag to turn and tilt, wheel to zoom (right out
  to the whole territory). Click or move outside the detailed area and the app offers to load that spot;
  loading a new area clears the damage.
- Disasters stack: flood an area after an earthquake if you like. Reset restores everything.

## What is simplified (not physically accurate)

This is a visual toy. Do not use it for planning, safety or engineering.

- **Map:** buildings are plain blocks from real footprints and heights. 28% of the 305,030 buildings (mostly
  sheds and small village structures) have no recorded height, so it is estimated. Street level comes from a
  5 m grid accurate to about +/-5 m, adjusted to recorded building bases. No bridges, tunnels, trees or thin
  sea walls. Land across the border is not in the data and shows as sea.
- **Detailed area:** disasters act on the loaded 4 x 3 km only. The rest of Hong Kong is a coarser backdrop
  with buildings over 25 m; the sea level there follows the flood, but nothing is damaged.
- **Flood:** real 2D shallow-water flow, but no drains, pumps, basements, MTR, waves, wind or soakage.
  Buildings are solid and water does not damage them. The sea rises evenly along the coast.
- **Explosion:** pressure follows a published open-air TNT formula. No shielding or reflection between
  buildings, no heat, fire or radiation. Building strengths are guesses with random variation.
- **Earthquake:** each building is one pendulum whose period depends on height, driven by made-up ground
  motion. Strengths are guesses; low coastal land is assumed soft. No landslides, liquefaction or tsunami.
  Sway is drawn 12x larger by default; damage uses the real value.
- **Collapse:** destroyed buildings break into solid blocks moved by a physics engine (Rapier): they fall,
  collide, shatter, pile up and can damage neighbours. Beams, columns and joints are not modelled, and which
  storey fails first is a rule, not a calculation. About 2,000 blocks can exist at once; beyond that, and for
  sheds, a simple squash animation is used. Settled rubble locks in place and does not block flood water.
  If the computer cannot keep up, falling blocks run in slow motion.

## Data

All from the Lands Department, Government of the Hong Kong SAR. The credit in the app must stay visible.

- Terrain: [Digital Terrain Model, 5 m](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm)
- Buildings: [Building footprints](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-landsd-building) (CSDI Portal)
- Terms: https://data.gov.hk/en/terms-and-conditions

The app only needs `data/` (66 MB). `data-raw/` is a download cache (several hundred MB) and can be
deleted. To rebuild, with Python, numpy, scipy and Pillow:

```
python tools/fetch_data.py
python tools/crop_terrain.py
python tools/build_tiles.py
```

## Code

- `src/sim/` flood, blast, earthquake and rubble physics, no graphics (tests: `node --test tests/`)
- `src/world.js` map tiles, terrain, buildings, water; `src/places.js` the place list; `src/effects.js` fireball, dust, debris; `src/main.js` controls and loop
- `lib/` copies of three.js 0.188.0 (MIT) and Rapier 0.21.0 (Apache 2.0), with their licences
