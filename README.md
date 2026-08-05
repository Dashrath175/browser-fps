# BLACKOPS // BLACKOUT PROTOCOL

A wave-survival first-person shooter that runs in the browser. Written from
scratch on raw **WebGL 2** — no Three.js, no engine, no asset files. Every
texture, sound and model is generated procedurally at load time.

The map is **Outpost Bravo**: a coastal jungle compound, held at dusk.

## Running it

The game uses ES modules, so it has to be served over HTTP (`file://` will not
work). From this folder:

```bash
npm run dev
```

Then open <http://localhost:8123>. Any static server works — `python -m http.server 8123`
is equivalent. There is no build step and no dependencies: what is in the repo is
what ships.

Requires a WebGL 2 browser with `EXT_color_buffer_float` (Chrome, Edge, Opera,
Firefox, Safari 15+) **with hardware acceleration enabled**. If the page shows
`NO SIGNAL`, that is almost always the problem — in Opera it lives under
Settings → System → *Use hardware acceleration when available*, and the browser
has to be restarted after changing it.

### Surviving the browser

Two things browsers do routinely used to end a run permanently, and are now
handled:

- **The GPU context can be taken away** at any moment — a backgrounded tab, a
  driver reset, another tab wanting VRAM, Opera's battery saver freezing the
  page. The game listens for `webglcontextlost`, holds the run, and rebuilds
  every GPU object on `webglcontextrestored`. The level is generated from a
  fixed seed, so the rebuilt world is identical down to the collider grid and
  play continues where it left off. Note that `preventDefault()` on the loss
  event is mandatory: without it the browser never sends the restore event.
- **Pointer lock can be refused** outright — embedded in an iframe without
  `allow="pointer-lock"`, or blocked by policy. After a few refusals the game
  stops asking and falls back to unlocked mouse-look (`movementX/Y` is
  populated on ordinary mousemove too) rather than stranding the player on the
  pause screen.

The drawing buffer is also capped at 2560×1440 regardless of window size and
DPR. This pipeline keeps ~22 render targets alive, most of them `RGBA16F`, so
buffer area translates almost directly into VRAM — an uncapped HiDPI window is
what provokes the eviction in the first place.

## Deploying

The whole thing is static — HTML plus ES modules, no bundler, no dependencies,
no server code in production (`server.js` is only for local development). Push
the repo to GitHub and import it on Vercel; `vercel.json` sets the framework to
none, serves the repository root, and marks everything `must-revalidate`, which
matters because nothing here is content-hashed — a cached `src/main.js` paired
with a fresh `index.html` would be a broken deploy. ETags keep that cheap.

Any other static host works the same way: serve the folder, no configuration.

## Game states

The game is a state machine, and every screen belongs to exactly one state:

```
boot ──▶ menu ──▶ [loading] ──▶ playing ⇄ paused
           ▲                       │
           │                       ▼
           └────────────────── game over
```

Nothing in that diagram is a page reload. Quitting to the menu from either the
pause screen or the death screen tears down the *session* — player, hostiles,
grenades, pickups, particles, decals, HUD, held keys — while the engine (GL
context, renderer, baked level, audio graph) stays exactly where it is, which is
why starting the next run costs a couple of milliseconds instead of a full boot.
Difficulty and settings are reachable from the menu between runs.

Two browser behaviours are handled rather than fought:

- **Back** during a run means Main Menu, not "leave the page". A run pushes one
  history entry and pops it on the way out, so the entry never accumulates and a
  second Back from the menu leaves the site as expected.
- **Backgrounding the tab** pauses the run and suspends audio.

## Controls

| Key | Action |
| --- | --- |
| `W A S D` | Move |
| `Shift` | Sprint |
| `Ctrl` / `C` | Crouch |
| `Space` | Jump |
| Left mouse | Fire |
| Right mouse | Aim through the optic |
| `R` | Reload |
| `G` | Frag grenade |
| `1`–`4` / wheel | Switch weapon |
| `Esc` | Pause |

Clear each wave of hostiles. Waves grow, elites appear, and killing without
pause builds a score streak. Health regenerates a few seconds after you stop
taking fire; kills sometimes drop ammo and medkits.

## Difficulty

Three threat levels, chosen on the menu and remembered between sessions
(`src/difficulty.js`). Each is a single preset object — every knob the AI and
the wave director read lives there rather than as magic numbers in the loop.

| | Recruit (easy) | Operator (medium) | Blackout (hard) |
| --- | --- | --- | --- |
| Hostile health | ×0.70 | ×1.0 | ×1.45 |
| Hostile damage | ×0.55 | ×1.0 | ×1.60 |
| Accuracy cap | 58% | 78% | 92% |
| Rate of fire | ×0.78 | ×1.0 | ×1.35 |
| Sight range | 38 m | 48 m | 60 m |
| Elites from wave | 5 | 3 | 2 |
| Wave size | 4 + 1.6/wave | 5 + 2.2/wave | 7 + 3.0/wave |
| Concurrent hostiles | 9 | 14 | 20 |
| Regen delay / rate | 3.0 s / 40 | 4.2 s / 26 | 6.5 s / 16 |
| Score multiplier | ×0.7 | ×1.0 | ×1.6 |

Best score is tracked per difficulty in `localStorage`.

## Optics

Every weapon carries a sight, modelled in 3D on the view model and matched by a
HUD sight picture when aiming:

| Weapon | Optic | Reticle |
| --- | --- | --- |
| RK-74 SPECTRE | RDS-2 reflex | floating dot with a bloom halo |
| V9 WRAITH | EO-9 holographic | circle-dot with quadrant ticks |
| M9 BREACHER | ghost ring | aperture ring, bead, live pellet-spread circle |
| AX-50 REAPER | TX-8 telescopic, 8× | mil-dot ladder, windage ticks, moving eye box |

Alignment is not hand-tuned per frame: each optic stores the view-space offset
that puts its reticle on the screen centre, derived from where the reticle sits
in the model. `ads[1]` is exactly `-(reticle's model-space y) * VIEWMODEL_SCALE`
— it is not a taste value. Aiming also plants the weapon: free-hand sway and
muzzle climb are handed to the camera instead of the view model, so the reticle
stays on the sight line. The three non-magnified optics land within 1.5 px of
screen centre at full ADS.

Two things had to be fixed for that to actually read on screen:

- **The view model shares the world projection**, so narrowing the FOV to aim
  magnified the weapon by the same factor it magnifies the world — 1.7× on the
  rifle, 6.2× through the sniper's 8× optic, which put the sight housing across
  the whole screen. The model is now scaled by `tan(fov/2) / tan(BASE_FOV/2)`,
  holding its apparent size constant while the world zooms past it. That is what
  a dedicated view-model FOV would do, without a second projection.
- **The sights have to be genuinely open.** Geometry goes through the deferred
  G-buffer, which has no alpha blending, so a "glass" pane is a solid wall and a
  plate across either end of the housing closes the sight into a box. The reflex
  and holo sights had both. They are now built as frames around an empty
  aperture, and the lens tint is left to the HUD sight picture, which can blend.

The magnified optic hides the view model once its HUD shroud is fully opaque —
otherwise the scope tube is drawn inside its own eyepiece circle.

### Feel

The horizontal component of recoil used to be pure noise per shot, which makes a
spray impossible to learn. The muzzle now climbs hard on the first rounds and
then wanders to a side that holds for several shots, so a burst has a shape the
player can read and counter; letting go of the trigger resets the pattern. The
weapon also carries an idle breathing sway that fades out almost entirely under
ADS — both because you steady a shouldered weapon, and because a drifting 3D dot
next to the HUD's centred one reads as a double image.

Muzzle flashes are layered rather than one sprite: a white-hot core for a couple
of frames, a dimmer amber envelope behind it, sparks, and the smoke left hanging.
Brass ejects tumbling so it winks as it falls and bounces off the ground, and a
barrel that has been firing wisps smoke between bursts.

## The renderer

A deferred pipeline, roughly in frame order:

1. **Shadow pass** — 2048² directional depth map, texel-snapped to the camera,
   depth-only (no colour attachment). The extent and depth range are sized for a
   low sun and long shadows. Foliage carries the same vertex wind as the
   G-buffer pass so swaying canopies do not cast stationary shadows.
2. **G-buffer** — 4 MRTs: albedo+roughness, world normal+metallic,
   emissive+translucency, and screen-space velocity.
3. **Depth copy** — passes that render into a target holding the G-buffer depth
   can't also sample it, so they read this instead.
4. **SSAO** — half-res, 16 hemisphere samples, bilateral cross-blur.
5. **Volumetrics** — half-res raymarch through the shadow map with a
   Henyey-Greenstein phase function; the nearest 8 point lights scatter too.
6. **Deferred lighting** — Cook-Torrance GGX, 12-tap rotated-Poisson PCF
   shadows with a slope-scaled normal offset, up to 24 punctual lights,
   procedural-sky ambient and specular, warm exponential height fog.
7. **SSR** — screen-space reflections with a binary-search refinement, gated on
   roughness so only water and polished metal pay for it.
8. **Forward layer** — bullet decals, then additive particles, tracers and
   muzzle flashes with soft depth fade.
9. **Bloom** — 6-level progressive down/upsample with a soft-knee threshold.
   The upsample *blends* each level into the next rather than adding it, so the
   chain stays energy-matched to the bright pass instead of accumulating all six.
10. **Motion blur** — 9 taps along the velocity buffer.
11. **Composite** — heat haze, chromatic aberration, ACES tonemap, **sRGB
    encode**, filmic contrast curve, split-tone dusk grade, film grain, vignette,
    damage grade, dither, then FXAA.

The sRGB encode is load-bearing. ACES returns *linear* display values; writing
those straight into an 8-bit buffer the compositor reads as sRGB crushes every
midtone by roughly a 2.2 gamma. The only way to see anything is then to overdrive
the key light and the ambient, which is exactly what blows the highlights out and
leaves fog and bloom carrying the image. Encode properly and the sun, the
ambient, the fog density and the exposure all come down to sane values.

### Dusk

The key light sits about 17° above the horizon. The sky is built in one
function shared by the lighting, volumetric and background passes: indigo
zenith, a compressed amber band at the horizon, two cloud decks lit from
underneath near the sun, and the first stars only where the sky has already
gone dark. Fog scatters toward the sun rather than to flat grey, so looking
west reads as haze burning off.

Ambient is split by colour rather than only by brightness: the key is amber, and
everything it fails to reach falls back to the blue sky dome plus a thin warm
bounce off the lit ground. A warm ambient collapses that separation and the whole
frame goes monochrome orange no matter how the grade is tuned.

`skyColor` is split in two. `skyBase` is the gradient, sun glow and disc;
`skyColor` adds the cloud decks and stars on top. The lighting pass looks the sky
up four times per lit pixel (ambient up, ambient horizon, specular environment,
fog inscatter) and only the pixels that actually show the sky need the cloud
fields — the other three are broad irradiance terms where cloud noise is
invisible at best and a source of shimmer at worst.

Thin surfaces write a translucency value into the emissive alpha; the lighting
pass turns that into a wrapped/backlit term, which is what makes every canopy
edge-on to the sun glow instead of going flat.

Foliage sways in the vertex shader from a per-material `sway` amplitude, applied
at both the current and previous time so the velocity buffer stays honest.

Atmosphere on top of that: a fixed set of ~190 dust motes that wrap around the
player rather than spawning and dying (so a permanent effect costs no allocation
and no spawn churn), and a sub-pixel heat shimmer in the composite masked to the
mid and far ground so near geometry and the sky both stay steady.

Materials stay procedural: triplanar value-noise height fields drive normal
perturbation, roughness break-up, grime in the creases, rust that eats the
metallic response, tyre ruts polished into the dirt, and a two-directional
swell on the water.

Fine detail fades with the surface's **screen footprint**, not just distance. A
ground plane seen at a grazing angle packs metres of surface into one pixel while
still being close, which is where the high-frequency octaves stopped being
texture and became a crawling stipple that read as tiling. Folding the view angle
into the fade targets exactly that, and it lets the shader skip the four height
field evaluations entirely for distant pixels — the single most expensive thing
in the G-buffer pass. Albedo break-up is driven by its own mid-frequency fields
rather than by the height field, so the fine octaves live only in the normal
where the lighting integrates them instead of aliasing them.

Ground dressing (tyre tracks, dirt patches, drifts, gravel, puddles) is flat
quads laid on the terrain. The G-buffer has no alpha blending, so their edges are
alpha-tested against world-space noise — otherwise every patch is a visible
rectangle lying on the sand.

Internal resolution adapts to hold the frame budget (55–100%). The starting
quality tier is picked from the reported GPU: a software rasteriser drops to 55%
with SSR, volumetrics, AO and motion blur off, older integrated parts keep AO and
shadows but lose the two screen-space passes, and modern integrated parts run
everything at 72%. The toggles in the bottom-right override any of it.

## Audio

Entirely synthesised through Web Audio — gunshots are a noise burst through a
sweeping bandpass layered with a pitch-dropping sine body and an action click,
run through a convolution reverb built from decaying noise. Each weapon just
scales that model differently.

## Startup

Nothing blocks the main menu that does not have to. The order is: bring the
engine up, put the menu on screen, then build the world in the background while
the player is reading the controls and picking a threat level.

- **The compound is built in slices.** `buildLevelSteps()` is a generator that
  yields a progress fraction at every section boundary and inside the long
  scatter loops; `loader.js` gives it ~6 ms of each frame and hands the rest
  back to the browser. The menu stays responsive throughout. Press Deploy before
  it has finished and you get the loading screen with a progress bar, and the run
  starts the instant the build lands.
- **Shaders compile in parallel with it.** Asking for `LINK_STATUS` is what makes
  a shader compile expensive — the query blocks until the driver is done. The
  `Program` constructor now only *issues* the compile and link; all fifteen
  programs are in flight in about 2 ms, and the status is collected later, via
  `KHR_parallel_shader_compile`, once the level build is finished and the answers
  are already waiting. Serial compilation cost ~90 ms of blocked main thread.
- **The geometry merge was rewritten for the machine.** The bake pushes ~190k
  vertices through `mergeGeom`. It used to grow four unbounded JS arrays with
  `push()`, copy them into typed arrays for the GPU, and allocate two throwaway
  `[x,y,z]` arrays per vertex inside a rotation closure. It now sizes the typed
  arrays up front, writes into them directly, inlines the rotation, and skips it
  entirely for axis-aligned or uniformly scaled parts — which is most of the map.
- **The audio buffers are generated before the click.** The two-second noise bed
  and the 1.9 s reverb impulse are a quarter of a million `Math.random`/`Math.pow`
  calls that used to land on the frame the player pressed Deploy. They are now
  generated during loading, and the AudioContext is created from the first
  gesture that lands anywhere on the menu.
- **The menu does not render the world.** The screen over it is opaque, so the
  frame it would cost goes to the level build instead. One warm-up frame is drawn
  behind it once loading finishes, because some drivers only specialise a program
  when it is first used to draw, and that cost belongs on the menu rather than on
  the first frame of the run.

Measured in Chromium on a warm cache, five loads of `index.html` in an iframe,
median:

| | before | after |
| --- | --- | --- |
| navigation → main menu | 272 ms | 52 ms |
| Deploy → first frame, menu read first | — | 22 ms |
| Deploy → first frame, pressed the instant the menu appears | — | 48 ms |

Two caveats on those numbers. They were taken with the tab backgrounded, where
neither build paints, and the old boot deliberately waited on a 120 ms timer
before doing anything so the loading screen could appear — in a foreground tab
that wait is two animation frames instead, so a fair foreground comparison is
closer to 185 ms against 70 ms. And "Deploy → first frame" has no *before*
column worth printing: the old build had the level ready by the time the menu
appeared, so the click only paid for a `new Effects()`, a `new Player()` and the
~60 ms of audio buffer generation.

The structural wins are the ones that do not depend on the machine: fifteen
shader programs issued in 2 ms instead of ~90 ms of blocked main thread, and a
level build that no longer sits between the player and the menu at all.

The merge rewrite is verified against the original implementation vertex for
vertex — positions, normals, UVs and indices agree to within float32 rounding
(max 5e-7), so the world is identical geometry, not a cheaper approximation.

## Performance notes

The map is ~156 m square and holds roughly 5,700 props. Three things make that
affordable:

- **Static batching.** The level is baked at load into 45 merged meshes keyed
  by material, so those 5,700 props cost 45 draws per pass instead of 5,700.
- **A collider broadphase.** 424 colliders live in a uniform 8 m XZ grid.
  Rays walk it by 2D DDA, swept boxes query overlapping cells. Ray queries are
  ~6× faster than the previous brute-force scan, and every enemy runs a
  line-of-sight ray plus three swept moves per frame.
- **Pooling.** Particles, tracers, dynamic lights and decals all recycle from
  free lists and compact in place. Decals live in a fixed ring buffer. None of
  the per-frame effect churn allocates.

The bottleneck here is fragment shading, not geometry — 194k triangles across 45
draws is nothing for any GPU that can run the rest of the pipeline — so the
optimisation work went into the per-pixel cost: the sky split, the footprint-aware
detail fade, three-octave height fields, a 24-step volumetric march with a
single-octave density jitter, and a depth-only shadow target.

Measured on an RTX 4050 laptop at 1088×612: **~4.6 ms of GPU time per frame**
against a 16.7 ms budget for 60 fps. That scales to roughly 14 ms at native
1080p, still inside budget, and the adaptive scaler covers anything weaker.
Note these numbers were taken with the page backgrounded, where GPU scheduling is
erratic; treat them as indicative and check the on-screen FPS readout on your own
hardware.

Nothing here uses KTX2, DRACO or Meshopt: there are no asset files to compress.
Every mesh, texture and sound is generated procedurally at load, so the closest
equivalents are the static batching and the procedural-detail budget above.

## Layout

```
index.html        shell, HUD overlay, menus, difficulty select
server.js         static dev server (not used in production)
vercel.json       static deploy config: no framework, no build, revalidate
src/
  main.js         state machine, game loop, waves, scoring, input, boot
  loader.js       time-sliced background loading
  difficulty.js   the three threat-level presets and persistence
  renderer.js     the render graph
  shaders.js      all GLSL
  gl.js           WebGL2 wrapper: programs, meshes, render targets
  math.js         vec3 / mat4
  geometry.js     procedural mesh builders
  level.js        Outpost Bravo: geometry, batching, colliders, lamps, spawns
  collision.js    collider grid, swept-AABB movement, ray queries
  player.js       FPS controller, weapon handling, view model
  weapons.js      weapon stats, optics and view models
  enemies.js      soldier bodies, steering AI, hitboxes, stuck recovery
  effects.js      particles, tracers, decals, dynamic lights
  audio.js        procedural sound
  hud.js          reticles, sight pictures, radar, vitals, ammo, kill feed
```
