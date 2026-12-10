# Ramnets Universe

Ramnets Universe turns RamNet's public GitHub (https://github.com/Ramnet-Lab) into a spinning black hole you can fly around in the browser. Each repository is a planet, bent and smeared by gravitational lensing as it passes behind the hole. The accounts that RamNet follows are other systems, reached through wormholes. You sit in a ship's cockpit with a co-pilot named Tars, who reads out recent activity from the account.

Live: https://ghzgod.github.io/ramnets-universe/

## Controls

| Input | What it does |
| --- | --- |
| W A S D | Fly (explore view). In the ship, W is throttle forward, S is throttle back, A and D roll |
| Q / E, Space | Down and up in the explore view |
| Shift | Fast in the explore view, afterburner in the ship |
| Mouse drag | Look around. In the chase view the mouse steers; in the cockpit, drag to turn your head |
| Arrow keys | Steer the ship. Up pushes the nose down and Down pulls it up, like a flight stick; Left and Right turn |
| Mouse wheel | Scrolls the screen you are pointing at in the cockpit |
| Click Tars in the cockpit | Click Tars in the cockpit to hear him. The first time loads his voice (about 90 MB, once); lines stay text if it cannot load |
| 1, 2, 3 | Cockpit, chase and explore views |
| C | Cycle explore, chase, cockpit |
| 0 | Return home (when you are in another system) |
| G | Open or close the galaxy chart |
| F or Enter | Fly to the selected repository |
| F in the cockpit | Stand up and walk the cabin (W A S D, mouse to look, Shift to run, click what the centre dot is on); F again to sit down |
| R | Reset: after a confirmation, the ship returns to its starting orbit and the view to its opening pose |
| Up / Down | Step through the repository list (explore view) |
| Esc | Clear the selection, or leave the galaxy chart |
| H | Hide or show the interface |
| Space | On the "past the event horizon" screen, return to the start orbit |
| Touch | One finger looks (or steers the ship), two fingers pinch to fly and pan. In the ship, hold Thrust, Boost or Reverse |

The interface also has a volume slider and a black hole spin slider (0 to 0.998, starting at 0.94).

## The physics in plain words

The black hole is a rotating (Kerr) one, and every pixel is a light ray traced backwards from the camera through the Kerr metric in Kerr-Schild coordinates. Those coordinates stay smooth across the horizon, so rays and the ship can fall straight in without the maths breaking down. The bright accretion disk is lit by its own temperature, peaking at 9000 K, and its colour and brightness are shifted by the motion of the gas (Doppler) and by climbing out of the hole's gravity (gravitational redshift), so the side turning toward you looks brighter and bluer. The hole is set to 100 million solar masses. The ship's own clock and the clock far away run at different rates, and the readouts show both; deep in the well the ship clock runs slow compared with the outside one. For a hole this heavy the horizon crossing is gentle, because the tidal pull across the ship at the horizon is small. Once inside, the pull grows toward the singularity and the hull is stretched along its length. In the simulation that ends about 8 seconds of ship time after the crossing, at which point the ship clock stops and the screen tells you that outside, that moment never arrives. The spin slider changes the horizon radius, the innermost stable orbit and the disk, so you can compare a slowly turning hole with a nearly maximal one.

## Requirements

A browser with WebGPU, such as a recent Chrome or Edge on desktop. Without WebGPU the page shows a plain list of every project instead of the simulation.

## Run locally

```
npm install
npm run dev
```

The dev server listens on http://127.0.0.1:5190. `npm run build` makes a production build and `npm run preview` serves it on port 5191.

`npm test` runs the physics checks in a headless browser. Other scripts: `npm run test:data` (data files) and `npm run test:trace` (the ray tracer). The full suite is in `test/`; `node test/run.mjs` takes the names of the groups to run.

## Data

The repository list and the follow graph are static files in `public/data/`: `home.json` (the account and its repositories) and `graph.json` (the follow graph, copied from https://ramnet-lab.github.io/graph.json). `tools/snapshot.mjs` builds them with `GH_TOKEN=... node tools/snapshot.mjs`, which reads the public GitHub API. The workflow `.github/workflows/data.yml` runs it every day at 06:17 UTC (and on demand), commits `public/data` if anything changed, and the Pages workflow then redeploys the site.

## Credits

Full list in [CREDITS.md](CREDITS.md).

- Engine: [Tidewater](https://github.com/dgreenheck/tidewater) by Dan Greenheck, MIT licence (`third_party/tidewater/LICENSE`).
- NASA SVS Deep Star Maps 2020, public domain: https://svs.gsfc.nasa.gov/4851
- Yale Bright Star Catalog, 5th revised edition, public domain: http://tdc-www.harvard.edu/catalogs/bsc5.html
- Music by Kevin MacLeod (incompetech.com), CC BY 4.0: "Immersed", "Mirage", "Eternal Hope".
- Fonts, SIL Open Font License 1.1 (`public/fonts/OFL.txt`): Michroma, Barlow, Martian Mono.

## License

No license file yet.
