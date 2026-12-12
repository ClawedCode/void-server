---
section: Changed
---
- **UI kit adoption** - Nine more pages (Plugin Manager, Wallet, Variables, Templates, Memories, IPFS, Browser Profiles, Walkthroughs and a walkthrough session) use the kit `PageHeader`; AI settings uses the kit `Tabs` (arrow keys, Home and End move between Setup, Presets, Runtimes, Software and Usage); render, track-render and walkthrough progress use the kit `ProgressBar`.
- **Sign-in terminal and prompt history are proper dialogs** - The CLI sign-in terminal now opens in the kit `Modal` (dialog role, focus restored to the opener on close) with a new `closeOnEscape={false}` option, so Escape and Tab still reach the terminal. The template and variable history drawer traps focus, closes on Escape and restores focus.
