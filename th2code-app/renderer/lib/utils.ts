import { cx } from "class-variance-authority";

// Adapted from T3 Tools Inc., apps/web/src/lib/utils.ts (MIT, THIRD-PARTY.txt).
// Local CSS uses the supplied class order without Tailwind conflict removal.
export function cn(...inputs: (string | false | null | undefined)[]): string {
  return cx(inputs);
}
