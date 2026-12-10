# Cubes off the faces (owner, 2026-12-10)

The small drifting cubes (NeuralNetworkBackground, layer 2) had parked over the owner's eyes and at Layla's forehead. Each face
is now a no-fly zone: a circle around the face (hair and cap included), placed by `backdropFit` like the painting, padded by the
cube's own drawn reach (1.0 × its size: a rotated cube's corner reaches 0.961 × size, measured). A cube that drifts in is set on the
zone's edge and bounces off, as at the screen edges; cubes also start outside the zones (with reduced motion they never move).

Measured in the browser: the canvas publishes `data-cube-face-clearance` (smallest gap, px, between any cube's silhouette and a
face zone, per frame). 80 samples over 20 s per device: **minimum 0.0 px, never negative**, at 375×667, 375×548 and 412×915.

| File | Device |
|---|---|
| `before-se`, `after-se` | iPhone SE 375×667 (Chromium, iPhone SE profile) |
| `before-se-safari-bars`, `after-se-safari-bars` | iPhone SE with Safari's bars, 375×548 |
| `before-moto`, `after-moto` | Moto 412×915 |

Cube positions start random, so each pair is the same device after 20 s of drift, not the same frame.
