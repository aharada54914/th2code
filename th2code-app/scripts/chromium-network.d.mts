export const t3Host: RegExp;
interface ChromiumReport {
  events: number;
  controlSeen: boolean;
  externalURLs: number;
  t3: boolean;
}
export function chromiumNetwork(raw: string, control: string | null): ChromiumReport;
export function checkChromium(report: ChromiumReport, expectControl?: boolean): void;
