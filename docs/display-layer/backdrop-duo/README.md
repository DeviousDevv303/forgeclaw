# Duo backdrop + emerald theme (owner's order, 2026-12-10)

Painting: the owner and Layla on two lattice thrones (`src/assets/throne-backdrop.webp`); the solo painting is kept as
`src/assets/throne-backdrop-solo.webp`. Placement is one function, `src/components/backdropFit.ts`, used by the picture and by the
live layer (cube, cables, spiders), so they cannot drift apart.

## Device matrix (owner rule): iPhone SE 375×667 (WebKit) and Moto ~412 wide (Chrome)
Captured in Chromium: the container has no WebKit. The SE shots use Playwright's iPhone SE profile (375 wide, 2×, touch, iOS UA),
plus 375×548 for Safari with its toolbars showing. **A real WebKit pass on Layla's phone is still owed.** The SE has a home button,
so its safe-area insets are 0; the layout uses no `100vh`.

| File | Device | Tab |
|---|---|---|
| `before-se-chat`, `after-se-chat` | iPhone SE 375×667 | Forge (chat) |
| `before-se-safari-bars-chat`, `after-se-safari-bars-chat` | iPhone SE, Safari bars shown, 375×548 | Forge |
| `after-se-nexus`, `after-se-settings` | iPhone SE 375×667 | Nexus, Settings |
| `before-moto-chat`, `after-moto-chat` | Moto 412×915 | Forge |
| `after-moto-nexus`, `after-moto-settings` | Moto 412×915 | Nexus, Settings |

All captured with `?spiderFreeze=11150` (reproducible ambient frame).
