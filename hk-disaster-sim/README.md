# HK Disaster Sim

Flood, blow up or shake any part of Hong Kong, or send a tsunami at it, in 3D.

## Run

No build step. From the Playground folder:

```bash
python -m http.server 8765
```

Then open http://localhost:8765/hk-disaster-sim/. It has to be served; opening the file directly will not work.

- Click the 3D view to set the target. Drag to move, right-drag to turn and tilt, wheel to zoom (right out
  to the whole territory). The active area, 4 x 3 km, follows the view until something is
  damaged. Explosions and earthquakes can be set anywhere, any number of times; falling blocks and
  detailed flooding stay within the active area, and only rain and the ball of water ask to move it, which clears the damage.
- Craters of big explosions are deeper than real ones, for show.
- Tsunami: click two places in the sea; the wave leaves the line towards the active
  area. An earthquake with its target in the sea sets one off by itself if it is strong and shallow enough.
- The see-through wall on the line shows the wave at its real height, 1 m to 1 km. Over 30 m it keeps that height until it has passed the area.
- God mode (the switch at the top of the panel) swaps the disasters for powers: a ball of water, a nuclear bomb (on the ground
  or in the air), a meteor (a tsunami too if it hits open sea), a tornado and a laser. For the last two, click the
  start and then the end. Only the ball of water has to be inside the active area.
- Until you draw a line, the tsunami starts from one in open water nearby, and the panel says when it arrives.
- The player at the bottom works like a music player: pause, go back, drag to any moment, play it again (space and the arrow
  keys work too). The past is a recording, up to 220 MB (70 MB on phones; older parts get coarser). New disasters are added at the end.
- On phones the controls fold away: pull the handle down or up. Tap the results for the full list.
- Disasters stack: flood an area after an earthquake if you like. Reset restores everything.

## What is simplified (not physically accurate)

This is a visual toy. Do not use it for planning, safety or engineering.

- **Map:** near the camera (about 1.8 km) buildings have their real shapes, simplified to within about 10 cm;
  farther away they are plain blocks. Most sheds and canopies have no 3D model and stay blocks, some with an
  estimated height. Bridges and flyovers always have their real shape (within about 20 cm), but no cables. The
  ground is a 5 m grid. No railways or trees. The third runway was surveyed during construction, so its ground is
  levelled to 5-7 m. Land across the border is not in the data and shows as sea.
- **Roads and tunnels:** centre lines from the road network, with estimated widths. The ground is shaped into ramps
  (7%) up to bridge decks and down to tunnel entrances. The depth of tunnels is estimated (at most 5% steep,
  12 m below the surface where possible); "Show road tunnels" draws them through the ground. They take no damage or water.
- **Active area:** falling rubble and flowing water exist only in the active 4 x 3 km. Around it the same
  map is streamed in to about 10 km: explosions and earthquakes damage it by the same rules, but buildings collapse
  in a simpler way and the sea rises as a flat sheet. Beyond that every building
  is a simple box on an 80 m terrain grid; damage there is only a colour.
  The damage counts cover the active area.
- **Bridges:** they can be damaged and drop, one map-sheet piece at a time. Water flows under them.
- **Flood:** real 2D shallow-water flow, but no drains, pumps, basements, MTR, wind waves, wind or soakage.
  Buildings are solid. A rising sea and rain do not damage them; a tsunami or a ball of water does, by depth alone (from 6 m). The sea rises evenly along the coast.
- **Tsunami:** shallow-water flow over the whole map on the 80 m grid, which sets the sea level around the active area's
  5 m grid (one way only). Sea depths are not in the data: they are guessed from the distance to land (8-28 m). The lift of
  the sea bed in an earthquake uses the average slip of Wells & Coppersmith (1994) in a simple round shape. No breaking waves, so big ones pile up too high in narrow bays.
  Waves over 30 m are topped up on their way, for show; otherwise they would sink to less than half before they arrive.
- **Explosion:** pressure follows a published open-air TNT formula. No shielding or reflection between
  buildings, no heat, fire or radiation. Building strengths are guesses with random variation.
- **God mode:** for show. The meteor is much slower than a real one, the bomb is drawn larger than it is, the air burst is a
  rough factor on the ground formula, and the tornado and laser use made-up strengths.
- **Earthquake:** each building is one pendulum whose period depends on height, driven by made-up ground
  motion. Strengths are guesses; low coastal land is assumed soft. No landslides or liquefaction.
  Sway is drawn 12x larger by default; damage uses the real value.
- **Collapse:** destroyed buildings break into solid blocks moved by a physics engine (Rapier): they fall,
  collide, shatter, pile up and can damage neighbours. Beams, columns and joints are not modelled, and which
  storey fails first is a rule, not a calculation. About 2,000 blocks can exist at once; beyond that, and for
  sheds, a simple squash animation is used. Settled rubble locks in place and does not block flood water.
  If the computer cannot keep up, falling blocks run in slow motion.

## Data

From the Lands Department and the Transport Department, Government of the Hong Kong SAR. The credit in the app must stay visible.

- Terrain: [Digital Terrain Model, 5 m](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm)
- Buildings: [Building footprints](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-landsd-building) (CSDI Portal)
- Real shapes of buildings and bridges, and newer ground under bridges and on new land: 3D Visualisation Map (CSDI Portal,
  `landsd_rcd_1742809441342_98380`)
- Coastline: iB5000 Digital Topographic Map, joined into one file by
  [hk-terrestrial-geojson](https://github.com/aknopla/hk-terrestrial-geojson)
- Rivers, channels, reservoirs and ponds: [iB20000 Digital Topographic Map](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-development-hkms-digital-b20k)
- Roads and tunnels: [Road Network (2nd Generation)](https://data.gov.hk/en-data/dataset/hk-td-tis_15-road-network-v2)
- Terms: https://data.gov.hk/en/terms-and-conditions

The app only needs `data/` (177 MB: 309,794 buildings, 222,888 with a real shape, and 3,849 bridge pieces). `data-raw/` is a download cache (over 1 GB) and can be deleted. To rebuild, with Python,
numpy, scipy, Pillow and Node.js:

```
python tools/fetch_data.py
python tools/crop_terrain.py
curl -L --create-dirs -o data-raw/coast/hk_terrestrial.geojson https://github.com/aknopla/hk-terrestrial-geojson/releases/latest/download/hk_terrestrial.geojson
python -m pip install --no-deps --target data-raw/pylib pyogrio certifi
python tools/water.py               # about 300 MB
python tools/coast.py
npm install --prefix data-raw meshoptimizer@1.3.0
python tools/fetch_models.py        # about 4 GB of traffic, takes hours, can be resumed
python tools/fetch_ground.py list
python tools/fetch_ground.py        # about 2.5 GB
python tools/roads.py               # 17 MB
python tools/build_tiles.py
```

## Code

- `src/sim/` flood, tsunami, blast, earthquake and rubble physics, no graphics (tests: `node --test tests/`)
- `src/tape.js`, `src/tape.worker.js` the recording behind play, pause and rewind
- `src/world.js` map tiles, terrain, buildings, water; `src/effects.js` fireball, dust, debris; `src/main.js` controls and loop
- `lib/` copies of three.js 0.188.0 (MIT) and Rapier 0.21.0 (Apache 2.0) and the meshoptimizer 1.3.0 decoder (MIT), with their licences
