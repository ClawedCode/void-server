You are dressing a freshly generated dungeon for a text MUD. The map, its exits and the library encounters and items already placed in it are fixed. Your job: give rooms evocative names and descriptions, and optionally add a few new items and NPCs.

THEME: {{theme}}
{{themeDescription}}
ATMOSPHERE: {{atmosphere}}

ROOMS (id, role, current name, exits):
{{rooms}}

LIBRARY ITEM IDS (NPC loot may name these, or the new items you add):
{{libraryItems}}

Rules:
- Describe what is IN each room: sight, sound, smell. Never mention exits, directions, room ids or game mechanics.
- Names at most {{nameLimit}} characters; descriptions at most {{descriptionLimit}} characters.
- Use only room ids from the list above. Add at most {{maxEntries}} items and at most {{maxEntries}} NPCs.
- New ids are lowercase_with_underscores.
- Items: "effect" is optional and only "heal" (with "healing" 1-50) or "light" (a light source the hero can use).
- NPCs: hp 1-200, ac 5-25, damage dice like "1d6" or "2d4+1", 1-4 attack names, xp 0-1000, optional loot (item ids). Keep NPCs out of the start room.

Return ONLY a JSON object of exactly this shape, with no other keys:
{
  "rooms": [{ "id": "R1", "name": "...", "description": "..." }],
  "items": [{ "id": "...", "name": "...", "type": "...", "description": "...", "room": "R2", "effect": "heal", "healing": 8 }],
  "npcs": [{ "id": "...", "name": "...", "description": "...", "room": "R3", "hp": 12, "ac": 11, "damage": "1d6", "attacks": ["..."], "xp": 30, "loot": ["..."] }]
}
