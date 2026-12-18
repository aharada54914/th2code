export const effortPattern = /^[a-z]{1,16}$/;
/** 接続確認で得たモデル別の候補を提示順に表示する。 */
export function manualEfforts(supported: readonly string[] = []) {
  return supported.filter((level) => effortPattern.test(level));
}
