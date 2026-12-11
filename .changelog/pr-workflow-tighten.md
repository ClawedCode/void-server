---
section: CI and tooling
---
- **Faster, safer PR checks** - Superseded pushes cancel their older runs, jobs have timeouts, the npm cache is keyed on both lockfiles, the lint and build jobs install only the client dependencies, and a new step requires a `.changelog/` fragment unless the PR touches only docs, CI, tests or markdown
