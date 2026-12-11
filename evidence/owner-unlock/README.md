# Owner unlock: phone screenshot evidence (2026-12-11)

Playwright captures of a production build (`vite build`, `VITE_PUBLIC_RELAY_URL=https://relay.invalid`, all outside network blocked) at the two phone viewports. "Before" is unmodified `main` at `069f6863`; "after" is this branch.

| Scene | Viewport | Before | After |
| --- | --- | --- | --- |
| Nothing saved in the browser, image request "Make me an image of a stealth tactical team" | 375×667 | `before-no-unlock-375x667.png` | `after-no-unlock-375x667.png` |
| same | 412×915 | `before-no-unlock-412x915.png` | `after-no-unlock-412x915.png` |
| Owner's browser: relay owner key saved, `gh_token` missing | 375×667 | `before-owner-key-375x667.png` | `after-owner-key-375x667.png` |
| same | 412×915 | `before-owner-key-412x915.png` | `after-owner-key-412x915.png` |

- Before, the image request shows the owner's reported text, "This device is not unlocked for family access: tap 'Enter the family code'…". After, it says "This browser is not unlocked as owner", gives the owner's step first, and gives the family step second.
- Before, the owner-key browser gets the free-mode banner and the family-code entry. After, it gets the owner surface (School and Nexus tabs) with no family-code prompt.
