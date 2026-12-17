type Line = { text: string; before?: number; after?: number };
type FileDiff = { path: string; added: number; removed: number; lines: Line[] };

export function parseDiff(text: string) {
  const files: FileDiff[] = [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let file: FileDiff | undefined;
  let before = 0,
    after = 0,
    oldLeft = 0,
    newLeft = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A removed line and an added line can themselves look like a file header.
    if (!oldLeft && !newLeft && line.startsWith("--- a/") && lines[i + 1]?.startsWith("+++ b/")) {
      file = { path: lines[++i].slice(6), added: 0, removed: 0, lines: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    const row: Line = { text: line };
    if (range) {
      before = Number(range[1]);
      after = Number(range[3]);
      oldLeft = Number(range[2] ?? 1);
      newLeft = Number(range[4] ?? 1);
    } else {
      if (oldLeft && (line[0] === "-" || line[0] === " ")) {
        row.before = before++;
        oldLeft--;
        if (line[0] === "-") file.removed++;
      }
      if (newLeft && (line[0] === "+" || line[0] === " ")) {
        row.after = after++;
        newLeft--;
        if (line[0] === "+") file.added++;
      }
    }
    file.lines.push(row);
  }
  return files;
}
