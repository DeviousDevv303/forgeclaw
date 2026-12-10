# Phone screenshot evidence

Matched Playwright captures use the same short assistant reply, containing normal text and a long URL, at both phone viewports.

| Viewport | Before | After |
| --- | --- | --- |
| 375×667 | `chat-before-375x667.png` | `chat-after-375x667.png` |
| 412×915 | `chat-before-412x915.png` | `chat-after-412x915.png` |

The before images were captured from unmodified `main`; after images were captured from the branch with the explicit full-width message-body box and balanced line wrapping. Browser measurements reported no horizontal page overflow at either viewport.
