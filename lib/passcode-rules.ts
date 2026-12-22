// Rules for the lead EA's own passcode (setup screen, forgotten passcode, and changing it in Manage access).
// Plain functions with no server code, so the screens can check as you type; the server checks again.
// (The MD's and the co-EA's passcodes, set in Manage access, keep their own simpler rules.)

export const LEAD_MIN_LENGTH = 10;
export const MAX_LENGTH = 100;

/** Same idea as normalizePasscode in lib/passcode.ts: case and spaces/dashes don't matter. */
export function normalizeForRules(code: string): string {
  return code.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

/** Letters and digits only, for spotting obvious passcodes hidden behind spaces or dashes. */
const core = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// Very common passcodes and their usual starts. Anything that starts with one of these is refused.
const COMMON_STARTS = ["password", "passcode", "passw0rd", "p4ssw0rd", "letmein", "welcome", "qwerty", "iloveyou", "admin", "changeme", "secret", "abc123", "mddesk"];
const COMMON = new Set([
  "1234567890", "0987654321", "1122334455", "1234512345", "1111111111", "0000000000", "1234554321", "1029384756",
  "qwertyuiop", "asdfghjkl", "zxcvbnm", "abcdefghij", "football", "baseball", "sunshine", "princess", "dragon",
  "monkey", "shadow", "master", "trustno1", "superman", "starwars", "whatever", "nigeria", "lagos", "goodmorning",
]);
const SEQUENCES = ["01234567890123456789", "98765432109876543210", "abcdefghijklmnopqrstuvwxyz", "zyxwvutsrqponmlkjihgfedcba", "qwertyuiopasdfghjklzxcvbnm", "1qaz2wsx3edc4rfv5tgb", "mnbvcxzlkjhgfdsapoiuytrewq"];

/** True if the whole thing is one short piece repeated ("abcabcabca", "1212121212", "aaaaaaaaaa"). */
function repeats(s: string): boolean {
  for (let n = 1; n <= Math.floor(s.length / 2); n++) {
    const piece = s.slice(0, n);
    if (piece.repeat(Math.ceil(s.length / n)).slice(0, s.length) === s) return true;
  }
  return false;
}

/**
 * Why this passcode can't be used, in plain words, or null if it's fine.
 * `avoid`: words that make it obvious (the organisation's name, the person's own name, the app's name).
 */
export function leadPasscodeProblem(code: string, confirm: string, avoid: (string | null | undefined)[] = []): string | null {
  const n = normalizeForRules(code);
  if (n.length < LEAD_MIN_LENGTH) return `Use at least ${LEAD_MIN_LENGTH} characters.`;
  if (n.length > MAX_LENGTH) return `That's too long. Use at most ${MAX_LENGTH} characters.`;
  if (n !== normalizeForRules(confirm)) return "The two passcodes don't match.";
  const c = core(code);
  const tooEasy = "That one is too easy to guess. Try a few unrelated words, like “mango river lantern”.";
  if (c.length < 6 || repeats(c) || COMMON.has(c)) return tooEasy;
  if (COMMON_STARTS.some((w) => c.startsWith(w))) return tooEasy;
  if (SEQUENCES.some((seq) => seq.includes(c))) return tooEasy;
  for (const word of avoid) {
    const w = core(word ?? "");
    if (w.length >= 3 && (c.includes(w) || w.includes(c))) return "Don't use a name in your passcode: it's the first thing someone would try.";
  }
  return null;
}

export type Strength = { level: 0 | 1 | 2 | 3; label: string };

/** A rough strength hint for the screen (the rules above decide what's allowed). */
export function passcodeStrength(code: string): Strength {
  const n = normalizeForRules(code);
  if (!n) return { level: 0, label: "" };
  if (n.length < LEAD_MIN_LENGTH) return { level: 0, label: `Too short: ${n.length} of at least ${LEAD_MIN_LENGTH} characters` };
  const words = n.split("-").filter((w) => w.length >= 3).length;
  const kinds = [/[a-z]/, /[0-9]/, /[^a-z0-9-]/].filter((r) => r.test(n)).length;
  const distinct = new Set(core(n)).size;
  if (distinct < 5) return { level: 1, label: "Weak: too many repeated characters" };
  if (n.length >= 16 && (words >= 3 || kinds >= 2)) return { level: 3, label: "Strong" };
  if (n.length >= 12 || words >= 3 || kinds >= 2) return { level: 2, label: "Good. A few more characters or another word makes it strong." };
  return { level: 1, label: "Fair. Add another word to make it stronger." };
}
