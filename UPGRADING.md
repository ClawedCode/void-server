# Upgrading

Releases that need manual steps are listed here, newest first. Release notes for every version are on the [GitHub releases page](https://github.com/ClawedCode/void-server/releases); `CHANGELOG.md` keeps the history up to 0.18.0.

The self-updater reads this file. When the version it is about to install lists an entry under a `Breaking Changes` heading that your checkout does not have, it refuses the automatic update and asks for a manual one (see [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#refusals-nothing-was-changed)). A change that needs manual steps adds its entry here in the same pull request: a third-level `Breaking Changes` heading under the coming version's heading, then one bullet per change saying what to do. A step that does not need to stop the automatic update, such as rebuilding an optional image afterwards, goes under a third-level `After updating` heading instead: the self-updater only reads `Breaking Changes`. Entries for the coming version sit under `## Next release` until the release renames that heading to the version.

No release after 0.18.0 has breaking changes yet.

## Next release

### After updating

- If you render SuperCollider in the Docker sandbox, rebuild its image. In **Settings › AI › Software › Audio engines › SuperCollider**, click **Build again**. The sandbox's entry script changed, so the card shows **Other version**, and SuperCollider renders are refused until you rebuild. Native mode and the other audio engines are not affected.
- If a federation peer's endpoint is a host name that resolves to a private or local address (a LAN name such as `nas.lan`, or a Tailscale MagicDNS name), this server now refuses to contact it: names are resolved and every address they resolve to is checked, as IP addresses already were. Add the host to `FEDERATION_ENDPOINT_ALLOWLIST` in `.env` (or set `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` for a federation that lives on one private network) and restart. Peers at public names are not affected. See [SSRF Protection](docs/FEDERATION.md#ssrf-protection).
