# 0001. Native server, Docker infrastructure

**Status:** Accepted

## Context

void-server opens desktop browser windows for sign-in to outside services (browser profiles, `server/services/browser-service.js`) and controls local tools such as PM2 and, on macOS, Ollama with Metal GPU acceleration. A container cannot open a window on the owner's desktop or use the Mac GPU. Its databases (Neo4j for the memory graph, an IPFS node) are ordinary services whose setup is easiest as containers.

## Decision

- void-server itself runs natively under Node.js, supervised by PM2 (`ecosystem.config.js`; `npm start`, `pm2 restart void-server`).
- Neo4j and IPFS run in Docker (`docker compose up -d`, `docker-compose.yml`).
- Ollama runs natively on macOS (`brew services start ollama`); elsewhere it is opt-in in Docker (`docker compose --profile ollama up -d`).
- Server code runs PM2 only through `server/services/pm2-service.js`, with argument arrays and the default PM2 home (`~/.pm2` or `$PM2_HOME`), so the CLI, the npm scripts and the setup and update scripts all manage the same daemon.

## Consequences

- Setup needs Node.js and Docker on the host; `npm run doctor` checks both, plus the compose services, Neo4j, IPFS and Ollama ([TROUBLESHOOTING.md](../TROUBLESHOOTING.md)).
- PM2 watches `server/` and `plugins/` in development, so server changes reload on save.
- A full Docker image of void-server is still built for releases (`Dockerfile`, `.github/workflows/docker.yml`). Inside a container Chromium runs without its sandbox (`VOID_IN_CONTAINER=1`), and features that need the host (Splash, runtime control) report themselves as unavailable.
- The self-updater restarts the native server with `pm2 startOrRestart ecosystem.config.js` and touches containers only when `docker-compose.yml` changed.

Sources: [AGENTS.md](../../AGENTS.md) (Quick Start), [AI-PROVIDERS.md](../AI-PROVIDERS.md), [TROUBLESHOOTING.md](../TROUBLESHOOTING.md#update-failures), [SECURITY.md](../SECURITY.md#render-isolation).
