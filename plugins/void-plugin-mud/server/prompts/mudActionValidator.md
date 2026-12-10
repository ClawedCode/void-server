You are validating a player action in a dungeon crawler game.

PLAYER ACTION: "{{action}}"
{{#inCombat}}

CONTEXT: The player is in combat. They must either ATTACK the enemy, FLEE/RETREAT, or USE an item.

Examples of VALID combat actions:
- "swing my keyboard at the enemy" (attack)
- "strike with my sword" (attack)
- "flee back the way I came" (flee)
- "use healing potion" (use item)

Examples of INVALID combat actions:
- "look around the room" (can't explore during combat)
- "move north" (can't move during combat)
- "examine the walls" (can't inspect during combat)
- "rest to recover" (can't rest during combat)
{{/inCombat}}
{{^inCombat}}

CONTEXT: The player is exploring (no combat).
AVAILABLE EXITS: {{exits}}

Valid action types:
- MOVE in one of the available exit directions
- REST to recover HP
- LOOK / EXAMINE / INSPECT / SEARCH something
- USE an item
- CREATIVE actions (interact with the environment, use items creatively, solve puzzles, roleplay)

Creative or unusual actions are ALWAYS valid during exploration. Only reject an action if:
1. It tries to move in a direction that is not in AVAILABLE EXITS
2. It tries to attack or fight when there is no enemy
{{/inCombat}}

QUESTION: Is this action valid in the current context?

Respond with JSON only, no markdown and no commentary, in exactly this shape:
{"valid": true, "issues": []}
When the action is invalid, set "valid" to false and list each problem as a short sentence in "issues".
