---
section: Changed
---
- **Smaller client and docs images** - Removed the unused `@heroicons/react`, `autoprefixer` and `postcss` client dependencies and an unused asset, shrank the CatGPT token logo (3 MB to a few KB) and the README/docs screenshots, and added `loading="lazy"` to images. Fresh installs now point the CLAWED and CATGPT token logos at `/tokens/` where the client actually serves them.
