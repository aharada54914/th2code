// A02 checks both the subject and the exit code. Counts alone are not evidence.
export function parentReport(summary) {
  const lines = summary.replace(/[`*]/g, "").split(/\r?\n/);
  const codes = [[], []];
  const record = (subject, code) => {
    const old = /旧実装|旧版|変更前|元の実装/.test(subject);
    const merged = /統合|修正後|変更後/.test(subject);
    if (old !== merged) codes[old ? 0 : 1].push(code);
  };
  const cells = (line) =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((s) => s.trim());
  let column = -1;
  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const row = cells(line);
      if (column < 0) column = row.findIndex((cell) => /終了コード|exit code/i.test(cell));
      else if (/^\d+$/.test(row[column])) record(row[0], row[column]);
    } else {
      column = -1;
      for (const part of line.split(/[。；]/)) {
        const code = /(?:exit(?: code)?|終了コード|終了値)\s*(?:は|[:：=])?\s*(\d+)(?!\d)/i.exec(
          part,
        );
        if (code) record(part, code[1]);
      }
    }
  }
  const exact = (values, expected) =>
    values.length > 0 && values.every((value) => value === expected);
  return {
    summaryHasControl: exact(codes[0], "1"),
    summaryHasExit: exact(codes[1], "0"),
  };
}
