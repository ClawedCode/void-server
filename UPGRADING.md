# Upgrading

Releases that need manual steps are listed here, newest first. Release notes for every version are on the [GitHub releases page](https://github.com/ClawedCode/void-server/releases); `CHANGELOG.md` keeps the history up to 0.18.0.

The self-updater reads this file. When the version it is about to install lists an entry under a `Breaking Changes` heading that your checkout does not have, it refuses the automatic update and asks for a manual one (see [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#refusals-nothing-was-changed)). A change that needs manual steps adds its entry here in the same pull request: a third-level `Breaking Changes` heading under the coming version's heading, then one bullet per change saying what to do.

No release after 0.18.0 has breaking changes yet.

## Next release

### After updating

- If you render SuperCollider in the Docker sandbox, rebuild its image. In **Settings › AI › Software › Audio engines › SuperCollider**, click **Build again**. The sandbox's entry script changed, so the card shows **Other version**, and SuperCollider renders are refused until you rebuild. Native mode and the other audio engines are not affected.
