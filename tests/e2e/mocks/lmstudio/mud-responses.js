/**
 * Canned replies for the MUD plugin's prompts, so a game can be played against the mock.
 * Each prompt is recognised by its fixed text; replies only mention exits the prompt lists,
 * which keeps them inside the plugin's narration and action rules.
 * Returns null for prompts that aren't MUD prompts.
 */

const DIRECTION_LINE = /^- (NORTH|SOUTH|EAST|WEST)\b(.*)$/gm;

// Directions listed in the block that follows `heading` (up to the next blank line)
const exitsAfter = (prompt, heading) => {
  const start = prompt.indexOf(heading);
  if (start === -1) return [];
  const block = prompt.slice(start + heading.length).split(/\n\s*\n/)[0];
  return [...block.matchAll(DIRECTION_LINE)].map(([, dir, rest]) => ({ dir: dir.toLowerCase(), isNew: rest.includes('[NEW]') }));
};

const joinDirections = (dirs) => (dirs.length > 1 ? `${dirs.slice(0, -1).join(', ')} and ${dirs.at(-1)}` : dirs[0]);

const playerAction = (prompt) => {
  if (prompt.includes('YOU ARE AT 0 HP')) return 'I make a death saving throw and fight to revive.';
  const foe = prompt.match(/ACTIVE ENCOUNTER - BLOCKING YOUR PATH:\nA (.+?) is here!/);
  if (foe) return `I attack the ${foe[1]} with everything I have.`;
  const exits = exitsAfter(prompt, 'AVAILABLE EXITS (exits marked [NEW] lead to unexplored rooms):');
  const pick = exits.find(exit => exit.isNew) || exits[0];
  return pick ? `I move ${pick.dir} to explore.` : 'I search the room carefully for anything useful.';
};

const narration = (prompt) => {
  const exits = exitsAfter(prompt, 'ONLY these directions are valid:')
    .concat(exitsAfter(prompt, 'AVAILABLE EXITS FROM THIS LOCATION:'))
    .map(exit => exit.dir);
  const unique = [...new Set(exits)];
  const xp = prompt.match(/XP Gained: \+(\d+)/)?.[1];
  const parts = ['Cold light pools across the stone floor while a low hum fills the air.'];
  if (xp) parts.push(`Victory! The foe is destroyed and you gain ${xp} XP.`);
  else if (prompt.includes('ACTIVE ENCOUNTER:')) parts.push('A hostile shape stands guard, ready to fight.');
  parts.push(unique.length ? `Passages lead ${joinDirections(unique)}.` : 'The walls close in around you.');
  return parts.join(' ');
};

const mudReply = (prompt) => {
  if (typeof prompt !== 'string') return null;
  if (prompt.includes('You are validating a player action') || prompt.includes('You are validating a complete turn')) {
    return JSON.stringify({ valid: true, issues: [] });
  }
  if (prompt.includes('FINAL ADVENTURE SUMMARY')) return 'The adventurer emerged triumphant, the dungeon conquered at last.';
  if (prompt.includes('rewriting a MUD game player action')) return 'I stride ahead with quiet confidence.';
  if (prompt.includes('You generated this content:')) return 'Count me in, my lantern is lit and ready.';
  if (prompt.includes('sent you an invitation')) return 'Count me in! I will bring a lantern and plenty of courage.';
  if (prompt.includes('playing a dungeon adventure narrated by')) return playerAction(prompt);
  if (prompt.includes('You are the dungeon master narrating')) return narration(prompt);
  if (prompt.includes('Write a short invitation')) return 'Join me in the depths tonight, adventurer. Treasure awaits the brave.';
  return null;
};

module.exports = { mudReply };
