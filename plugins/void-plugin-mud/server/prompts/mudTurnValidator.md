You are validating a complete turn (player action + DM narration) in a dungeon crawler game.

CURRENT TURN:
Player Action: "{{playerAction}}"
Narration: "{{narration}}"

RECENT PLAYER ACTIONS (last 3 turns):
{{recentActions}}

GAME STATE:
- Player HP: {{playerHP}}/{{playerMaxHP}}
- Current Location: {{currentLocation}}
- Recent Combat: {{recentCombat}}
- Loot Available: {{lootAvailable}}

VALIDATION CHECKS:

1. Repetition: Is the player repeating the same action or dialogue from recent turns? Combat actions may be similar, but dialogue should vary.
2. Post-combat looting: If an enemy was just defeated and loot is available, the player should search the room before moving on.
3. Post-combat rest: If the player is below max HP after combat, they should rest after looting and before moving on.
4. Progression: The game should be moving forward (new areas, defeated enemies, found items), not stuck in a loop or repeating descriptions.
5. Narrative coherence: The narration should respond sensibly to the action; combat results and movement should be consistent with the game state.

Set "valid" to false only when a problem breaks immersion or blocks progress. Minor, acceptable issues may still be listed with "valid" true. Early turns have little history - do not penalize that.

Respond with JSON only, no markdown and no commentary, in exactly this shape:
{"valid": true, "issues": []}
List each problem as a short sentence in "issues", prefixed with its check name in brackets, e.g. "[repetition] The player repeats the same line as last turn".
