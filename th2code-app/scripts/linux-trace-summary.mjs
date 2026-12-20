import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { isIP } from "node:net";
import { createInterface } from "node:readline";

// strace -f [-yy] -s 0 -e trace=connect,sendto,sendmsg,sendmmsg -o FILE
// Count attempts including errors. Never emit raw rows or socket endpoints.
const input = createReadStream(process.argv[2]);
const hash = createHash("sha256");
input.on("data", (chunk) => hash.update(chunk));
const pending = new Map();
const report = {
  t3Attribution: "undetermined: socket addresses alone do not identify T3 origin or DNS names",
  calls: { connect: 0, sendto: 0, sendmsg: 0, sendmmsg: 0 },
  resumed: 0,
  malformed: 0,
  unfinished: 0,
  loopback: 0,
  nonLoopback: 0,
  localSocket: 0,
  unknownDestination: 0,
};
function ip(address) {
  if (!isIP(address)) report.unknownDestination++;
  else if (address === "::1" || /^(?:::ffff:)?127\./i.test(address)) report.loopback++;
  else report.nonLoopback++;
}
function classify(dest, fd) {
  if (dest.startsWith("NULL")) {
    // Only use a connected peer when the call supplies no destination.
    if (/^UNIX[-:]/.test(fd)) report.localSocket++;
    else
      ip(
        fd
          ?.match(/^(?:TCP|UDP)(?:v6)?:\[.*?->(?:\[([\da-f:%.]+)\]|([\d.]+)):\d+\]$/i)
          ?.slice(1)
          .find(Boolean) ?? "",
      );
    return;
  }
  if (/^\{sa_family=(AF_UNIX|AF_NETLINK)[,}]/.test(dest)) report.localSocket++;
  else if (dest.startsWith("{sa_family=AF_INET,"))
    ip(dest.match(/sin_addr=inet_addr\("([\d.]+)"\)/)?.[1] ?? "");
  else if (dest.startsWith("{sa_family=AF_INET6,"))
    ip(dest.match(/inet_pton\(AF_INET6, "([\da-f:.]+)"/i)?.[1] ?? "");
  else report.unknownDestination++;
}
function count(row) {
  const call = row.match(/^(connect|sendto|sendmsg|sendmmsg)\(\d+(?:<(.*?)>)?, (.*)\)\s+=\s+\S+/);
  if (!call) {
    report.malformed++;
    return;
  }
  const [, name, fd, args] = call;
  report.calls[name]++;
  if (name === "connect") return classify(args, fd);
  if (name === "sendto")
    return classify(args.match(/, (NULL|\{sa_family=.*\}), \d+$/)?.[1] ?? "", fd);
  const messages = [...args.matchAll(/\{msg_name=(NULL|\{sa_family=[^}]*\}), msg_namelen=/g)];
  for (const message of messages) classify(message[1], fd);
  const expected = name === "sendmsg" ? 1 : Number(args.match(/\], (\d+), /)?.[1]);
  if (!messages.length || messages.length !== expected) report.unknownDestination++;
}
for await (const line of createInterface({ input, crlfDelay: Infinity })) {
  const parts = line.match(/^(?:\[pid\s+(\d+)\]|(\d+))\s+(.+)$/);
  if (!parts) {
    report.malformed++;
    continue;
  }
  const pid = parts[1] ?? parts[2];
  let row = parts[3];
  if (/^(?:--- .* ---|\+\+\+ (?:exited|killed) .* \+\+\+)$/.test(row)) continue;
  const resume = row.match(/^<\.\.\. (\w+) resumed>(.*)$/);
  if (resume) {
    const first = pending.get(pid);
    if (!first?.startsWith(`${resume[1]}(`)) {
      report.malformed++;
      continue;
    }
    pending.delete(pid);
    row = first + resume[2];
    report.resumed++;
  }
  if (row.endsWith("<unfinished ...>")) {
    if (pending.has(pid)) report.malformed++;
    pending.set(pid, row.replace(/ ?<unfinished \.\.\.>$/, ""));
  } else count(row);
}
report.unfinished = pending.size;
console.log(JSON.stringify({ ...report, traceSha256: hash.digest("hex") }, null, 2));
if (report.unfinished || report.malformed || !Object.values(report.calls).some(Boolean))
  process.exitCode = 2;
