export function validatePreferences(data) {
  const bytes = (value) => new TextEncoder().encode(value).byteLength;
  function check(ok) {
    if (!ok) throw Error("移行データの形式またはサイズが不正です");
  }
  function object(value) {
    check(value && typeof value === "object" && !Array.isArray(value));
    return value;
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const provider = (value) => {
    check(
      ["codex", "claude-code", "gemini-api", "gemini-secondary", "antigravity"].includes(value),
    );
    return value;
  };
  function text(value, limit) {
    check(typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
    check(bytes(value) <= limit);
    return value.trim();
  }
  const model = (value) => text(value, 720);
  const selection = (value) =>
    value === null
      ? null
      : {
          instanceId: provider(object(value).instanceId ?? value.provider),
          model: model(value.model),
        };
  function preferences(input) {
    const clean = {};
    for (const field of ["defaultModelSelection", "fallbackModelSelection"])
      if (Object.hasOwn(input, field)) clean[field] = selection(input[field]);
    if (input.favorites != null) {
      check(Array.isArray(input.favorites));
      clean.favorites = input.favorites.map((entry) => ({
        provider: provider(object(entry).provider),
        model: model(entry.model),
      }));
    }
    if (input.providerModelPreferences != null) {
      clean.providerModelPreferences = {};
      for (const [id, entry] of Object.entries(object(input.providerModelPreferences))) {
        const { hiddenModels = [], modelOrder = [] } = object(entry);
        check(Array.isArray(hiddenModels) && Array.isArray(modelOrder));
        clean.providerModelPreferences[provider(id)] = {
          hiddenModels: hiddenModels.map(model),
          modelOrder: modelOrder.map(model),
        };
      }
    }
    if (input.projectSettingsOverrides != null) {
      clean.projectSettingsOverrides = {};
      for (const [id, entry] of Object.entries(object(input.projectSettingsOverrides))) {
        if (!Object.hasOwn(object(entry), "defaultModelSelection")) continue;
        check(
          id.startsWith("th2-") &&
            encodeURIComponent(decodeURIComponent(id.slice(4))) === id.slice(4),
        );
        clean.projectSettingsOverrides[id] = {
          defaultModelSelection: selection(entry.defaultModelSelection),
        };
      }
    }
    return clean;
  }
  // Client settings also contain permissions and connection preferences.
  // Copy only typography, with the same ranges as ClientSettingsSchema.
  function fonts(input) {
    const clean = {};
    for (const [suffix, min, max] of [
      ["Interface", 12, 20],
      ["Prompt", 12, 20],
      ["Code", 10, 18],
      ["Terminal", 8, 20],
    ]) {
      const key = "fontSize" + suffix;
      if (!Object.hasOwn(input, key)) continue;
      const value = input[key];
      check(Number.isInteger(value) && value >= min && value <= max);
      clean[key] = value;
    }
    for (const suffix of ["Sans", "Composer", "Code", "Terminal"]) {
      const key = "fontFamily" + suffix;
      if (!Object.hasOwn(input, key)) continue;
      const value = input[key];
      check(
        typeof value === "string" &&
          value.length <= 200 &&
          !/[\p{Cc}\p{Zl}\p{Zp}\\;:{}()]/u.test(value),
      );
      clean[key] = value;
    }
    if (Object.hasOwn(input, "fontSmoothing")) {
      check(typeof input.fontSmoothing === "boolean");
      clean.fontSmoothing = input.fontSmoothing;
    }
    return clean;
  }
  function budget(input) {
    const { maxRuns, maxTurns, maxSeconds, maxTokens, strict } = input;
    const limit = (value, max) =>
      typeof value === "string" && /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= max;
    check(
      typeof strict === "boolean" &&
        limit(maxRuns, 8) &&
        limit(maxTurns, 256) &&
        limit(maxSeconds, 14400) &&
        ((!strict && maxTokens === "") || limit(maxTokens, 1_000_000_000)),
    );
    return { maxRuns, maxTurns, maxSeconds, maxTokens, strict };
  }
  const time = (value) => Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
  function placement(input) {
    const { pinnedAt, pinOrderKey, snoozedAt, snoozedUntil, sequence } = input;
    check(pinnedAt === null || time(pinnedAt));
    check(
      pinOrderKey === null ||
        (typeof pinOrderKey === "string" && /^0?[a-z]*[b-z]$/.test(pinOrderKey)),
    );
    check(
      (snoozedAt === null && snoozedUntil === null) ||
        (time(snoozedAt) && time(snoozedUntil) && snoozedUntil > snoozedAt),
    );
    check(Number.isSafeInteger(sequence) && sequence >= 0);
    return { pinnedAt, pinOrderKey, snoozedAt, snoozedUntil, sequence };
  }
  const out = {};
  for (const [key, raw] of Object.entries(object(data))) {
    const title = "th2code.thread-title.v1:";
    const position = "th2code.thread-placement.v1:";
    if (key.startsWith(title) && uuid.test(key.slice(title.length))) {
      out[key] = text(raw, 4096);
      continue;
    }
    if (key === "t3code:typography-advanced") {
      check(raw === "true" || raw === "false");
      out[key] = raw;
      continue;
    }
    const client = key === "t3code:client-settings:v1";
    const placed = key.startsWith(position) && uuid.test(key.slice(position.length));
    if (
      !placed &&
      !client &&
      !["th2code.preferences.v1", "th2code.budget.v1", "th2code.archive.v1"].includes(key)
    )
      continue;
    check(typeof raw === "string" && bytes(raw) <= 256 * 1024);
    const input = object(JSON.parse(raw));
    if (placed) out[key] = JSON.stringify(placement(input));
    else if (key === "th2code.budget.v1") out[key] = JSON.stringify(budget(input));
    else if (key === "th2code.archive.v1") {
      for (const [id, value] of Object.entries(input)) check(uuid.test(id) && time(value));
      out[key] = JSON.stringify(input);
    } else {
      const clean = client ? fonts(input) : preferences(input);
      if (Object.keys(clean).length) out[key] = JSON.stringify(clean);
    }
    if (Object.hasOwn(out, key)) check(bytes(out[key]) <= 256 * 1024);
  }
  const count = Object.keys(out).length;
  check(count > 0 && count <= 10000 && bytes(JSON.stringify(out)) <= 4 * 1024 * 1024);
  return out;
}
