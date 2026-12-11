---
section: Added
---
- **Walkthrough DOM actions** - Scenario steps can now `click`, `type`, `scroll` and `hover` on a CSS selector, so walkthroughs can drive any page of the app without a bridge (or alongside one). Each step waits up to its timeout (at most 60 s) for the element and fails clearly when it never appears; clicks that would leave the app's origin and typing into password or file inputs are refused. See docs/WALKTHROUGHS.md
- **Walkthrough loop mode** - Start a session with `loop: true` (and an optional 0-600 s pause between runs) to replay the scenario until stopped, for unattended streams. The run counter shows in the session state, the stream HUD, the admin page and the sessions list; stopping cancels the current step or pause at once
