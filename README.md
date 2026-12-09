# Sprocket 弹药与内弹道机制原型

用于展示 Sprocket 弹药设计与内弹道学机制设想的交互式原型。开发阶段采用模块化 TypeScript，最终构建为可独立分发的单页 HTML（`dist/index.html`）。

## 目录结构

- `index.html` — 页面入口模板
- `src/main.ts` — 应用入口
- `src/model/` — 物理模型、内弹道算法与数据类型
- `src/ui/` — 交互界面与可视化组件（按需添加）
- `src/style.css` — 基础样式

## 常用命令

```bash
npm run dev        # 启动本地开发服务器
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建为单页 dist/index.html
```
