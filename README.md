<p align="center">
  <img src="./th2code-app/build/icon.png" width="96" height="96" alt="" />
</p>

# TH2code

TH2code は、複数の AI に開発を依頼し、作業結果や Git の差分を確認できるデスクトップアプリです。Codex、Claude Code、Antigravity など、各社の公式 CLI に設定した認証と権限を使います。

**[起動手順](./th2code-app/README.md#起動)** · [Tauri 2 版](./th2code-app/README.md#tauri-2-版を試す) · [担当 AI と自動選択](./th2code-app/README.md#担当aiと-decision-2) · [PC 操作と音声入力](./th2code-app/README.md#ローカル連携と音声入力)

TH2code は T3 Code のソースコードを利用した非公式フォークです。T3 Tools, Inc. との提携関係はなく、同社による保守や公認もありません。

## はじめに

1. [起動手順](./th2code-app/README.md#起動)に沿って、リポジトリのルートで Web 画面の依存関係をインストールします。
2. [`th2code-app`](./th2code-app/) に移動し、`npm ci`、`npm start` の順に実行します。ルートの起動コマンドは上流プロジェクト用です。
3. 作業する Git リポジトリを開き、**Settings → Providers** で利用する AI の「接続確認」を実行します。

## 使い方

- [画面の構成と制限](./th2code-app/README.md#画面の構成と制限)で、接続設定や各機能の場所を確認できます。
- [Gemini Decision 2](./th2code-app/README.md#gemini-decision-2) は初期状態ではオフです。依頼ごとに送信内容に同意すると、親と子のモデルと推論レベルを自動で選択できます。
- [ローカル連携と音声入力](./th2code-app/README.md#ローカル連携と音声入力)では、画面確認用の Freefall、PC 操作にも使える localdive、Forge Harness、音声入力用の Whisper を必要に応じて設定できます。

上流のサーバーやテレメトリは起動しません。利用する AI や外部ツールはそれぞれの設定に従って通信します。[ビルドの確認](./th2code-app/README.md#ビルドの確認)で検査方法と対象範囲を確認できます。

## ライセンス

[MIT ライセンス](./LICENSE) · [第三者のライセンスと著作権表示](./th2code-app/THIRD-PARTY.txt) · [上流の商標ポリシー](./TRADEMARK.md)
