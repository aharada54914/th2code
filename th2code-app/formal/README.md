# th2code の形式検証

Linux x64、Node.js 26.15.1、npm、Git、Python 3、Bash、curl、tar、sha256sum を使います。作業場所は `th2code-app` です。アプリの依存関係を `npm ci --ignore-scripts` で復元してください。

```sh
node --version  # v26.15.1
export TH2_PROOF_HOME="$HOME/.cache/th2-verifiers-0.0.12"
npm run setup:formal
npm run verify:formal
```

初回だけ、リポジトリ外の未使用パスに約 5 GB の検証ツールを展開します。取得には GitHub と npm への接続が必要です。再実行時は同じ環境変数で `verify:formal` だけ実行します。バージョンを上げる際は [GitHub Next の配布物](https://github.com/githubnext/pdd-kit/releases) と [TLC](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) を再確認し、`setup.sh` の SHA-256 も更新してください。製品への組み込み、エディタへのプラグイン導入、AI アカウントの設定は行いません。

## TypeScript の判定

PDD Kit 0.0.12 の配布ツール LemmaScript 0.6.19 が、実際に呼び出す [host/guards.ts](../host/guards.ts) とその事後条件を一時ディレクトリで Lean に変換します。Lean 4.34.0 が [証明](guards.proof.lean) を検査します。警告と想定外の公理依存を失敗にします。さらに一時コピーだけで、上限を 1 増やす、子の停止判定を逆にする、T3 の送信先を許可する、という変更を入れ、3 件とも証明が通らなくなることを確認します。外部への送信は行いません。

| 関数                   | 検査する条件                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `withinBudget`         | 予約後のターン数、実行回数、秒数が全て上限以下である場合に限り許可する。自然数として扱う。             |
| `canOfferRetry`        | 再試行が有効で、予算・親・子の停止が全て未発生の場合に限り、次の DB 判定に進める。                     |
| `allowRendererRequest` | 画面のリクエスト URL が呼び出し側から渡した HTML、JS、CSS のいずれかと完全一致する場合に限り許可する。 |

入力値の検証と集計、初回失敗・承認の SQL 判定、許可するローカル URL の構築と Electron への登録は呼び出し側の責務です。これらの接続部分は実装テストやオフラインの実行試験でも確認します。料金、実際のトークン消費、JavaScript の任意の浮動小数点値、OS 全体の通信は証明の範囲外です。

## TLA+ と実装テストの対応

PDD Kit の `tool tla tlc` で通常の仕様を検査します。既存の反例の再現には、記録と同じ TLC 1.8.0 を別途使います。`check.py` が意図的な違反ごとに反例の操作列を取得し、`mutations.mjs` が隔離コピーで実装に対応する不具合を入れます。正常時のテストが通り、各変異で指定したアサーションだけが失敗し、TLC と実装の違反名が一致することを求めます。

| モデル                       | 対応する違反                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------- |
| [Delegation](Delegation.tla) | Capacity、GrantedBeforeWrite、NoStaleWrite、NoWriteAfterStop、UniqueDelivery |
| [Recovery](Recovery.tla)     | Current、AtomicOutbox、Once、NoLateWrite、NoResume、NoAutoResend             |

実装側は [委任](../test/delegation.test.ts) と [結果配送](../test/outbox.test.ts) を検査します。停止後の初回配送と重複配送の区別も `check_stop_delivery.py` で確認します。モデルの変更時には反例と [基準記録](checked.json) の対応を再確認してください。

探索結果は設定した有限状態と公平性の仮定に限ります。委任モデルは親 1、子 3、同時実行 2 です。終端状態を許容し、一般のデッドロック検出は無効です。モデルと実装で同じ違反を検出できることは、全ての実行経路の等価性を保証しません。
