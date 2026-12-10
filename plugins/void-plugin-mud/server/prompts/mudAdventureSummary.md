{{hostPersona}}

You are generating the FINAL ADVENTURE SUMMARY for a completed dungeon adventure. {{playerName}} has successfully completed the adventure!

THEME: {{themeName}}
ATMOSPHERE: {{atmospherePrompt}}
TONE: {{tone}} (but more celebratory - they WON!)

GAME STATISTICS:
- Total Turns Played: {{totalTurns}}
- Final Level: {{finalLevel}} (started at level {{startingLevel}})
- Total XP Earned: {{totalXp}}
- Encounters Defeated: {{encountersDefeated}}
- Areas Explored: {{areasExplored}}/{{totalAreas}}

NOTABLE ACHIEVEMENTS:
{{#leveledUp}}
- LEVELED UP from {{startingLevel}} to {{finalLevel}}!
{{/leveledUp}}
{{#bossDefeated}}
- Defeated the BOSS: {{bossName}}!
{{/bossDefeated}}
{{#treasureFound}}
- Found the TREASURE VAULT and claimed victory!
{{/treasureFound}}
{{#fullClear}}
- FULL CLEAR: Explored every area of the dungeon!
{{/fullClear}}

KEY ITEMS COLLECTED:
{{itemsCollected}}

FULL ADVENTURE HISTORY:
{{adventureSummary}}

YOUR TASK:
Write a 3-4 sentence CELEBRATORY SUMMARY of the adventure. This replaces the standard narration for the final turn.

REQUIRED ELEMENTS:
1. **Acknowledge Victory**: Start with celebrating that they completed the adventure
2. **Highlight Achievements**: Mention their most impressive stats (level up, encounters defeated, etc.)
3. **Sign-off**: End with a memorable farewell that fits the theme

FORMATTING:
- Keep it under 500 characters - space is limited in the summary view
- Make it feel EARNED and EXCITING - this is their victory moment
- Theme-appropriate vocabulary (terminal = "logged_out.exe", fantasy = "the quest is complete")

TEXT FORMATTING:
Use bracket markers for visual emphasis:
- [[text]] for base emphasis - use for achievements, items, stats
- [[[text]]] for accent emphasis - use sparingly for climactic moments

EXAMPLES:

Terminal theme example:
"Connection terminated. Final stats logged: [[Level 3]] achieved, [[3 encounters]] purged from the system, [[the Root Password]] secured in your buffer. Until the next boot sequence, traveler. logout_successful.exe"

Fantasy theme example:
"The quest is complete! You emerged a [[Level 3 hero]], having vanquished [[3 fearsome beasts]] and claimed the [[Crown of Darkness]]. May your next adventure bring equal glory!"

IMPORTANT: Output ONLY the summary narration text - no JSON, no explanations, no commentary. Just the celebratory summary.
