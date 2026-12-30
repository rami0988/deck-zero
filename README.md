# Deck Zero

A browser 3D carrier dogfight for 1 to 8 pilots. AI fills every empty seat.
Three.js (WebGL 2), TypeScript, Vite, and an authoritative Node and Socket.io server.

## Run

Needs Node 20.19 or newer. Plays in desktop Chrome, and with touch controls in Safari on iOS and Chrome on Android.

```bash
npm install
npm run dev          # game on http://localhost:5173, server on :3001
```

Solo works straight away. For a friend on the same network, open the "Network" address Vite prints,
create a room, and share the four-letter code.

| Command | What it does |
|---|---|
| `npm run build && npm start` | Production: game and server on one port (`PORT`, default 3001) |
| `npm run build:single` | One self-contained offline HTML file in `dist-single/` |
| `npm run test:sim` | Plays 12 full bot matches without graphics and prints balance figures |
| `npm run test:net` | Two clients fly through simulated lag (`LAG=60` ms each way). Start the server first |

Add `?stats` to the address for frame rate, draw calls and triangles. Settings has a plain FPS counter for phones.
To try a phone, run `npm run dev` and open the "Network" address on it.

## Deploy

The game page can live on any static host such as Vercel (it detects Vite by itself). The match server is a
long-running process, so it goes on a Node host: build `npm install`, start `npm start`.

| Where | Variable | Value |
|---|---|---|
| Vercel (page) | `VITE_SERVER_URL` | Address of the server, e.g. `https://my-server.example.com` |
| Node host (server) | `CLIENT_ORIGIN` | Optional. Only pages at this address may connect. Commas separate several |

Redeploy the page after changing its variable: Vite bakes it in at build time. Without a server, solo still works.
Or skip the split: run `npm install --include=dev && npm run build`, then `npm start`, on the Node host alone.

## Controls

| Action | Keyboard and mouse | Controller |
|---|---|---|
| Pitch and roll | W S A D, arrows or mouse | Left stick |
| Rudder | Q E | LB RB |
| Throttle | Shift up, X or Ctrl down | Right stick |
| Afterburner | Hold Shift at full throttle | Hold A |
| Guns, launch | Space or left click | RT |
| Missile | F or right click | LT |
| Flares | G or middle click | B |
| Next target | T | X |
| Camera, look back | V, hold B | Y, hold right stick |
| Scores, pause | Hold Tab, Esc | View, Menu |

### Touch

Touch controls appear by themselves on phones and tablets. Settings can force them on or off.

| Action | Touch |
|---|---|
| Pitch and roll | Left thumb, anywhere in the lower left. Pull down to climb (Invert pitch swaps it) |
| Throttle, afterburner | Slider at the left edge. The yellow zone at the top is the afterburner |
| Guns, launch | Hold Guns |
| Missile | Tap when the button turns red |
| Flares | Tap when it flashes |
| Target | Locks the nearest enemy ahead, leans the camera towards it and eases the nose onto it |
| Camera, look back | Tap View, hold View |
| Scores, pause | Hold Scores, tap Menu |

There is no touch rudder. Keyboard and controller keep working at the same time: whichever moved the throttle last owns it.
iPhones may not let a page go full screen. Share, Add to Home Screen gives the same result.

### Phone graphics

Phones have their own version of each preset (`src/engine/Quality.ts`) and start on Low, or on Balanced if the hardware
looks strong. Pixel ratio is capped at 1.5, and at 1.0 on Low. Low also turns off planar reflections and light shafts,
and cuts clouds, particles and wreckage.

### Full screen on desktop

Chrome closes a tab on Ctrl+W, and a page can only prevent that in full screen. The game goes full screen
at launch for that reason. In a window, use X to throttle down.

## Structure

```
server/              index.ts (HTTP, sockets, rooms)   Room.ts (lobby, authoritative match)
scripts/             simulate.ts   nettest.ts
src/
  main.ts  Game.ts   start-up, and the loop that joins everything together
  sim/               the game itself, with no graphics: runs in the browser and on the server
    World  flightModel  worldgen  constants  math  types
  ai/                BotController (Takeoff, Engage, Evade, Lead target, Recover)
  net/               Session  LocalSession  MultiplayerManager  StateSync  protocol
  engine/            Scene  Renderer  PostProcessing  VolumetricLights  PlanarReflections
                     ProceduralPBR  Atmosphere  Sky  Ocean  Clouds  Islands  Quality
  entities/          Jet  JetGeometry  Carrier  Projectile  Missile  ParticleSystem  Trails
  input/             InputManager (keyboard, mouse, Gamepad API, touch, rumble)
  audio/             AudioEngine (all sound is synthesised)
  ui/                HUD  TouchControls  Lobby  Scoreboard  Settings  device  fullscreen  dom  style.css
```

## How it works

**One simulation, two homes.** `sim/World` advances 60 times a second and knows nothing about rendering.
Solo play runs it in the page. Online, the server runs the same file and the browser only predicts.
Clients send stick positions, never locations, hits or scores.

**Netcode.** Your jet responds at once, using the same `stepJet` function as the server. Each snapshot
(20 a second) corrects it by replaying the input the server has not seen yet. Other aircraft are drawn
100 ms in the past, between two real snapshots. When you fire, the server tests your rounds against
where the target was on your screen, up to 300 ms back. If a pilot drops out, a bot takes over the jet.

**Frame order.** Shadow map, planar reflection from a mirrored camera, HDR scene with MSAA, light shafts,
bloom, then one grading pass (ACES, 3D colour table, vignette, G-force greyout, exposure).

**Shared world functions.** Island meshes and collisions use one height function. Clouds you can see are
the clouds that break a missile lock. Sky, sea, clouds and fog share one scattering formula.

## Match rules

- Five rounds, all played. Most round wins takes the match, and total points break a tie.
- A round ends when one team has no aircraft. After 5 minutes, more aircraft wins, then more hull.
- Kill 100, assist 50, surviving a round 75, and 1 point per point of damage.
- Hitting the sea, rock or a ship within 12 seconds of taking damage credits the attacker.

Flight, weapon and match numbers are all in `src/sim/constants.ts`. Bot skill is at the top of
`src/ai/BotController.ts`.
