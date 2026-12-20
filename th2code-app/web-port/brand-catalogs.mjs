import { createRequire } from "node:module";

// Service names, wire identifiers, copyright notices and URLs must stay visible to the audit.
const displayName =
  /[a-zA-Z][\w+.-]*:\/\/[^\s"'<>\x60]+|(?<![\w@/\\])T3(?:(?:[ \u00a0]+|-)?(?:[cC]ode|CODE)(?=s?\b)|\b)/g;
const reservedSuffix = /^(?:[ -](?:chat|connect|telemetry|relay|analytics)\b|(?:code)?\.\w|@)/i;
const translatedCompound =
  /^-(?:Code|Servers?|Threads?|Tools?|Home|Prozess|Vorgänge|servern?s?|tråd(?:ar|ens)?|skrivbordsappen|verktyg|hemkatalog|hemmappen|process|åtgärder)(?!\p{L})/u;

export function brandText(text, compoundWords = false) {
  // These are literal examples, not existing branches, settings or command arguments.
  if (text.includes("t3/add-search")) text = text.replace(/\bt3(?=\/| )/g, "th2code");
  text = text.replaceAll(
    "claude mcp add --transport http t3 ",
    "claude mcp add --transport http th2code ",
  );
  if (!text.includes("T3")) return text;
  return text.replace(displayName, (token, offset) => {
    const suffix = text.slice(offset + 2);
    if (token.includes("://") || suffix.startsWith(" Tools") || reservedSuffix.test(suffix))
      return token;
    if (suffix.startsWith("-") && !(compoundWords && translatedCompound.test(suffix))) return token;
    // The workflow editor seeds executable JS that destructures the host's T3 object.
    if (suffix.startsWith(";") && /=\s*$/.test(text.slice(0, offset))) return token;
    return "TH2code";
  });
}

function brandMessage(value, compoundWords = false) {
  if (typeof value === "string") return brandText(value, compoundWords);
  if (Array.isArray(value)) return value.map((item) => brandMessage(item, compoundWords));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, brandMessage(item, compoundWords)]),
    );
  }
  return value;
}

export function createCatalogMapper(english, excluded) {
  const web = createRequire(new URL("../../apps/web/package.json", import.meta.url));
  const { hashSource } = createRequire(web.resolve("gt-react"))("generaltranslation/id");
  const renamed = new Map();
  const used = new Set();
  for (const [id, source] of Object.entries(english)) {
    if (excluded.has(id)) continue;
    const branded = brandMessage(source);
    let key = id;
    if (JSON.stringify(branded) !== JSON.stringify(source)) {
      // GT hashes a JSX element and a message template differently, even for identical text.
      const dataFormat = ["MESSAGE_TREE", "JSX"].find(
        (format) => hashSource({ source, dataFormat: format }) === id,
      );
      if (!dataFormat) throw Error("Cannot reproduce translation key " + id);
      key = hashSource({ source: branded, dataFormat });
      renamed.set(id, key);
    }
    if (used.has(key)) throw Error("Duplicate branded translation key " + key);
    used.add(key);
  }
  return (messages, locale) => {
    // German and Swedish join the brand to ordinary nouns, e.g. "T3-Code-Startseite".
    const compoundWords = locale === "de" || locale === "sv";
    const catalog = {};
    for (const [id, value] of Object.entries(messages)) {
      if (excluded.has(id)) continue;
      const key = renamed.get(id) ?? id;
      if (Object.hasOwn(catalog, key)) throw Error("Duplicate locale translation key " + key);
      // Some translations include the product name even when the English source omits it.
      catalog[key] = brandMessage(value, compoundWords);
    }
    return catalog;
  };
}
