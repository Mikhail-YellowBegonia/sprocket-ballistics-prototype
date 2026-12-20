> **语言 / Language**: [English](README.md) | 简体中文 | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

# Gunwright — 参数化弹药设计器

一个面向游戏的开源交互式算法演示项目，涵盖参数化弹药设计、二维轴向剖面建模与轻量级弹道 / 末端效应模拟。基于模块化 TypeScript 与 Vite 构建，可打包为无外部运行时依赖的独立单文件 HTML 页面。

- **在线演示**：[启动 Gunwright](https://mikhail-yellowbegonia.github.io/sprocket-ballistics-prototype/)
- **设计与建模文档**：[简体中文 (docs/tech.md)](docs/tech.md) | [繁體中文 (docs/tech.zh-TW.md)](docs/tech.zh-TW.md) | [English (docs/tech.en.md)](docs/tech.en.md) | [日本語 (docs/tech.ja.md)](docs/tech.ja.md) | [한국어 (docs/tech.ko.md)](docs/tech.ko.md)

## 功能概览

- **参数化 CAD 设计器**：多层旋转对称弹头（幂函数头部、圆柱主体、锥形船尾）、原子耦合聚能装药（`HEAT` / `JPC` / `EFP`）超椭圆药罩（支持截顶构型）、`Void` 空腔、多段火箭 / 发射药推进部，以及蓝图风格画布直接拖拽编辑。
- **三阶段模拟管线**（`弹道 → 聚能 / EFP → 末端效应`）：
  1. **内弹道与外弹道**：Noble-Abel / Lagrange 膛内常微分方程、膛线缠距与能量损耗、1D 切片气动阻力与 Barrowman 压心 $C_p$、气动 + 自旋综合稳定度指示条，以及大气飞行轨迹（含火箭有动力段平飞配平）。
  2. **聚能装药转置器**：解析型 Gurney / Birkhoff 时间切片转置（`JET` / `JPC` / `EFP`），结合延展性驱动的射流断裂模型与闪光 X 光频闪瀑布图可视化。
  3. **末端效应（动能 + 高爆）**：支持自动插入倾斜空气间隙的多层装甲堆栈，以及预计算的 $N = 1$ 马尔可夫 Trigram 复合装甲机理（NERA、陶瓷背板约束、间隙装甲、表层硬化）、碎弹与背面层裂崩落、触发 / 弹底延时引信逻辑，以及带纹理堆叠桑基带与交互式靶后散布扇面的全宽剖面视图。
- **表单后端与实用工具**：完整原始参数表、可编辑全局材料库、3–6 发弹链尺寸合规校验器、剪贴板 JSON 导入 / 导出，以及中英文界面切换。

## 开发与构建

```bash
npm install
npm run dev        # 启动本地开发服务器
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建独立单文件 dist/index.html
```
