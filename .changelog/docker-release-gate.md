---
section: CI and tooling
---
- **Release image gated on tests** - The Docker release workflow runs the unit and boot smoke tests first, then boots the built image and checks health, core migrations and a user-plugin client rebuild before anything is pushed; jobs have timeouts, and a manual run with the `dry_run` input (on by default) builds and checks the image without pushing
