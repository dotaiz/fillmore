// Matching a wanted value against the option texts of a select, radio group or
// combobox. Used both to check the model's answer and to pick the option on
// the page, so the two cannot disagree.

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9+]+/)
    .filter(Boolean);
}

function isPrefix(short: string[], long: string[]): boolean {
  return short.length > 0 && short.length <= long.length && short.every((t, i) => t === long[i]);
}

/**
 * Index of the option that best matches `wanted`, or -1.
 *
 * Matching is by whole words, so "No" matches "No, I do not" but not
 * "Not applicable". Among several prefix matches the shortest option wins
 * ("United States" picks "United States +1" over "United States Minor
 * Outlying Islands +1").
 */
export function bestOptionIndex(options: readonly string[], wanted: string): number {
  const want = tokens(wanted);
  if (want.length === 0) return -1;
  const opts = options.map(tokens);

  const exact = opts.findIndex((o) => o.length === want.length && isPrefix(o, want));
  if (exact !== -1) return exact;

  let best = -1;
  opts.forEach((o, i) => {
    if (isPrefix(want, o) && (best === -1 || o.length < opts[best]!.length)) best = i;
  });
  if (best !== -1) return best;

  // The option is a shortened form of what was asked for ("Bachelor's" for
  // "Bachelor's Degree in Physics"). Prefer the longest such option.
  opts.forEach((o, i) => {
    if (isPrefix(o, want) && (best === -1 || o.length > opts[best]!.length)) best = i;
  });
  return best;
}

/**
 * Like bestOptionIndex, but refuses to choose between candidates: the option
 * must be the same text, or the only one that starts with it. For questions
 * where a near miss matters, "Yes" must not settle on one of several
 * "Yes, ..." options.
 */
export function strictOptionIndex(options: readonly string[], wanted: string): number {
  const want = tokens(wanted);
  if (want.length === 0) return -1;
  const opts = options.map(tokens);
  const exact = opts.findIndex((o) => o.length === want.length && isPrefix(o, want));
  if (exact !== -1) return exact;
  const starting = opts.flatMap((o, i) => (isPrefix(want, o) ? [i] : []));
  return starting.length === 1 ? starting[0]! : -1;
}

export function bestOption(options: readonly string[], wanted: string): string | null {
  const i = bestOptionIndex(options, wanted);
  return i === -1 ? null : options[i]!;
}

export function parseBoolean(value: string): boolean | null {
  const v = value.trim().toLowerCase();
  if (["true", "yes", "y", "checked", "on", "1"].includes(v)) return true;
  if (["false", "no", "n", "unchecked", "off", "0"].includes(v)) return false;
  return null;
}
