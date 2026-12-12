---
section: Changed
---
- **Client theme cleanup** - Removed the unused Vite template stylesheet and about 170 lines of dead CSS, replaced the last hardcoded Tailwind palette classes (scrims, status dots and badges) with theme classes, and extended the colour lint rule to reject palette class names. The command palette now reads recent entries through the safe storage helper, so blocked site data no longer breaks it, and the fine-tune page uses the shared byte formatter.
