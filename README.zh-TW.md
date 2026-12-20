> **語言 / Language**: [English](README.md) | [简体中文](README.zh.md) | 繁體中文 | [日本語](README.ja.md) | [한국어](README.ko.md)

# Gunwright — 參數化彈藥設計器

一個面向遊戲的開源互動式演算法展示專案，涵蓋參數化彈藥設計、二維軸向剖面建模與輕量級彈道 / 末端效應模擬。基於模組化 TypeScript 與 Vite 建構，可打包為無外部執行期相依的獨立單檔 HTML 頁面。

- **線上展示**：[啟動 Gunwright](https://mikhail-yellowbegonia.github.io/sprocket-ballistics-prototype/)
- **設計與建模文件**：[繁體中文 (docs/tech.zh-TW.md)](docs/tech.zh-TW.md) | [简体中文 (docs/tech.md)](docs/tech.md) | [English (docs/tech.en.md)](docs/tech.en.md) | [日本語 (docs/tech.ja.md)](docs/tech.ja.md) | [한국어 (docs/tech.ko.md)](docs/tech.ko.md)

## 功能概覽

- **參數化 CAD 設計器**：多層旋轉對稱彈頭（冪函數頭部、圓柱主體、錐形船尾）、原子耦合聚能裝藥（`HEAT` / `JPC` / `EFP`）超橢圓藥形罩（支援截頂構型）、`Void` 空腔、多段火箭 / 發射藥推進部，以及藍圖風格畫布直接拖曳編輯。
- **三階段模擬管線**（`彈道 → 聚能 / EFP → 末端效應`）：
  1. **內彈道與外彈道**：Noble-Abel / Lagrange 膛內常微分方程、膛線纏距與能量損耗、1D 切片氣動阻力與 Barrowman 壓心 $C_p$、氣動 + 自旋綜合穩定度指示條，以及大氣飛行軌跡（含火箭有動力段平飛配平）。
  2. **聚能裝藥轉置器**：解析型 Gurney / Birkhoff 時間切片轉置（`JET` / `JPC` / `EFP`），結合延展性驅動的射流斷裂模型與閃光 X 光頻閃瀑布圖視覺化。
  3. **末端效應（動能 + 高爆）**：支援自動插入傾斜空氣間隙的多層裝甲堆疊，以及預計算的 $N = 1$ 馬可夫 Trigram 複合裝甲機理（NERA、陶瓷背板約束、間隙裝甲、表層硬化）、碎彈與背面層裂崩落、觸發 / 彈底延時引信邏輯，以及帶紋理堆疊桑基帶與互動式靶後散布扇面的全寬剖面視圖。
- **表單後端與實用工具**：完整原始參數表、可編輯全域材料庫、3–6 發彈鏈尺寸合規檢核器、剪貼簿 JSON 匯入 / 匯出，以及中英文介面切換。

## 開發與建構

```bash
npm install
npm run dev        # 啟動本地開發伺服器
npm run typecheck  # TypeScript 型別檢查
npm run build      # 建構獨立單檔 dist/index.html
```
