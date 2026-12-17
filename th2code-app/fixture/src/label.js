export function normalizeLabel(value) {
  if (typeof value !== "string") throw new TypeError("A string is required");
  return value;
}
