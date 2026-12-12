---
section: Security
---
- **Requests are authorised before their body is read** - The owner, degraded-mode and feature gates now run before the JSON body parser, so a request without the owner key is refused without the server first parsing up to 16 MB of body (the image generation route's cap). Authorised requests are unchanged.
