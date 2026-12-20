import { arch, platform } from "node:process";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const intel =
  platform === "win32"
    ? JSON.parse(
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Processor | Select-Object Manufacturer,Architecture,Name | ConvertTo-Json -Compress",
          ],
          { encoding: "utf8" },
        ),
      )
    : null;
const report = {
  platform,
  arch,
  node: process.version,
  cpu: intel,
  physicalHardware: "unconfirmed",
};
writeFileSync("artifacts/verification/native.json", JSON.stringify(report, null, 2));
if (process.argv[2] && arch !== process.argv[2]) throw Error("対象外アーキテクチャ");
