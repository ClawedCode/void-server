---
section: Changed
---
- **Visualizations follow the theme** - The memory list and 3D memory graph, the federation trust graph, the chat branch tree, the mood audio timeline and the logs page now take their colors from the active theme, and the 3D graph recolors in place when you switch themes. New per-theme tokens cover the memory categories (`--color-category-*`) and branch tree nodes (`--color-chat-node-*`); Neon Void keeps the existing category colors. Text on solid accent buttons uses the theme's on-accent color instead of white. The hardcoded-color lint rule is now an error in every client file
