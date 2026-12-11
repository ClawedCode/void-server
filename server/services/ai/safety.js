// Permission-bypass guard for harness argv. Text-only harnesses must never get these.
const { NEUTRAL_SYSTEM_PROMPT } = require('./harnesses');

// Also refused: flags that auto-approve a CLI's permission prompts (OpenCode --auto, Codex --approve-for-me).
const FORBIDDEN_ARG = /^--?(dangerously|allow-dangerously|yolo)|bypass-approvals|^--(auto|approve-for-me)(=|$)/i;

// Non-string entries and non-array input are themselves unsafe.
const findUnsafeArgs = (args) => {
  if (!Array.isArray(args)) return ['<non-array argv>'];
  return args.filter((a) => typeof a !== 'string' || FORBIDDEN_ARG.test(a));
};

module.exports = { FORBIDDEN_ARG, findUnsafeArgs, NEUTRAL_SYSTEM_PROMPT };
