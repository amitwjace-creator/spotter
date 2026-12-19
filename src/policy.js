// Which routines Spotter may write to.
//
// Default for anyone who connects: Spotter writes into the routine their workout was started
// from. Two settings in wrangler.toml narrow that:
//
//   PROTECTED_ROUTINE_IDS  Routine ids Spotter never writes to, for any account.
//                          Used for the builder's own real routines, so they are safe from the
//                          first webhook, before the account id is known.
//   WRITE_ALLOWLIST        JSON: { "<hevy user_id>": ["<routine id>", ...] }.
//                          For an account listed here, Spotter writes ONLY to these routines.
//
// Spotter never deletes or creates routines.

function parseList(value) {
  if (Array.isArray(value)) return value.map(String);
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseAllowlist(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('WRITE_ALLOWLIST is not valid JSON');
  }
}

export function makePolicy(env, userId) {
  const protectedIds = new Set(parseList(env.PROTECTED_ROUTINE_IDS));
  const allowlist = parseAllowlist(env.WRITE_ALLOWLIST);
  const allowed = Object.prototype.hasOwnProperty.call(allowlist, userId) ? new Set(parseList(allowlist[userId])) : null;

  return {
    canWrite(routineId) {
      if (!routineId) return false;
      if (protectedIds.has(routineId)) return false;
      if (allowed && !allowed.has(routineId)) return false;
      return true;
    },
    describe(routineId) {
      if (!routineId) return 'workout was not started from a routine';
      if (protectedIds.has(routineId)) return 'routine is protected';
      if (allowed && !allowed.has(routineId)) return 'routine is not on this account\'s allow-list';
      return 'allowed';
    },
  };
}
