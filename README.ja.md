> **言語 / Language**: [English](README.md) | [简体中文](README.zh.md) | [繁體中文](README.zh-TW.md) | 日本語 | [한국어](README.ko.md)

# Gunwright — パラメトリック弾薬デザイナー

ゲーム向けのパラメトリック弾薬設計、2D 軸対称断面モデリング、および軽量な弾道・末端効果シミュレーションをテーマにしたオープンソースのインタラクティブ・アルゴリズムショーケースです。モジュラーな TypeScript と Vite で構築され、外部ランタイム依存ゼロの単一スタンドアロン HTML ファイルとしてビルドされます。

- **オンラインデモ**: [Gunwright を起動](https://mikhail-yellowbegonia.github.io/sprocket-ballistics-prototype/)
- **設計・モデリング概要**: [日本語 (docs/tech.ja.md)](docs/tech.ja.md) | [简体中文 (docs/tech.md)](docs/tech.md) | [English (docs/tech.en.md)](docs/tech.en.md)

## 概要

- **パラメトリック CAD デザイナー**: 多層軸対称弾頭（べき乗曲線ノーズ、円筒ボディ、テーパー付きボートテール）、頂点切断（トランケート）対応のスーパー楕円ライナーを用いた一体結合型成形炸薬（`HEAT` / `JPC` / `EFP`）、`Void` 空洞、多段ロケット / 発射薬推進部、およびブループリント風キャンバス上での直接ドラッグ編集。
- **3段階シミュレーションパイプライン**（`弾道 → HEAT / EFP → 末端効果`）:
  1. **腔内・腔外弾道**: Noble-Abel / Lagrange 腔内 ODE、ライフリング転度とエネルギー損失、1D スライス空力と Barrowman 圧力中心 $C_p$、空力＋旋転の統合安定性ゲージ、および大気飛行弾道（ロケット推進中の水平飛行トリムを含む）。
  2. **成形炸薬トランスポーザー**: 解析的 Gurney / Birkhoff 時間スライス変換（`JET` / `JPC` / `EFP`）、延性に基づくジェット破断計算、およびフラッシュ X 線風ストロボ・ウォーターフォール可視化。
  3. **末端効果（KE + HE）**: 傾斜空気層を自動挿入する多層装甲スタックと、事前計算済み $N = 1$ マルコフ Trigram 複合装甲メカニズム（NERA、セラミック背面拘束、空間装甲、表面硬化）、弾体破砕（Shatter）および背面スポーリング（Rear-Face Spall）、着発 / 弾底遅延信管ロジック、ならびにテクスチャ積層サンキーリボンとインタラクティブな装甲貫徹後飛散ファンを備えた全幅断面ビュー。
- **フォームバックエンド & ユーティリティ**: 生パラメータ一覧表、編集可能な材料プール、3〜6 スロットの弾帯寸法バリデータ、クリップボード JSON インポート / エクスポート、および EN / 中文 言語切替。

## 開発

```bash
npm install
npm run dev        # ローカル開発サーバー
npm run typecheck  # TypeScript 型チェック
npm run build      # 単一ファイル dist/index.html のビルド
```
