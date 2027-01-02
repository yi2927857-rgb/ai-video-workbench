# 🎬 AI 视频工作台（AI Video Workbench）

[![License: Noncommercial](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.6%2B-339933.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB.svg)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6.svg)](https://www.typescriptlang.org/)

> 专为 **AI 短剧、自媒体与视频创作者** 打造的开源本地 **AI 视频无限画布工作台**。  
> 支持节点式分镜编排、多模型自由切换（Seedance / 可灵 / Magi / Veo 等）、多模态参考图/音频/视频引用、本地自动归档与可视化 API 配置，**个人完全免费，密钥仅存本机，不经过任何第三方服务器**。

---

> ### 🔥 稳定高性价比 AI 视频 API 中转服务 · GitHub 用户专属福利
>
> 还没有稳定、便宜的视频模型 API？我们提供自用同源的多模型 AI 视频 API 中转通道：
> - **Seedance 2.5 / 2.0**：通道稳定、价格有优势，适合短剧与批量出片
> - **可灵（Kling） / Magi**：热门视频模型一站式对接，一套 Key 切换多模型
> - 🎁 **GitHub 用户专属测试额度**：发送邮件至 **`gaoyugao48@gmail.com`**（标题或正文备注 `GitHub`），即可**免费领取 10s Seedance 2.5 测试额度**与专属接入地址！
>
> *注：本工作台完全开放，支持你在界面内自由填写任意第三方中转站或官方 API Key，无任何绑定限制。*

---

## 📸 界面演示（Demo & Screenshots）

| 无限画布与工作台动图演示 | 多模型视频生成工作台 | 可视化 API 设置面板 |
| :---: | :---: | :---: |
| ![无限画布演示](docs/screenshots/canvas-demo.gif) | ![工作台主界面](docs/screenshots/workbench-demo.png) | ![API设置界面](docs/screenshots/api-settings.png) |

---

## ✨ 核心亮点

- **🎨 无限画布分镜创作**：基于 React Flow 的可视化无限画布，拖拽连接图片节点、视频节点与提示词节点，像搭积木一样串联短剧分镜。
- **🔌 多模型自由切换，零代码配置 API**：内置可视化「API 设置」弹窗，支持自由填写任意 OpenAI/视频兼容中转站 `Base URL + API Key` 或火山方舟官方直连，支持一键测试连通性，保存即生效。
- **🧩 全能多模态参考**：支持文生视频、图生视频、首尾帧、多图/多音频/参考视频融合生成，提示词 `@` 智能引用素材并自动维护连续编号。
- **✏️ 内置图片标注与视频工具箱**：支持在参考图上直接圈选标注、抽帧与本地视频工具处理，减少来回切换软件的成本。
- **💾 本地自动归档 + 任务中心**：生成成功的视频与图片自动下载归档到本地 `data/` 目录，刷新浏览器不丢任务，支持后台断点恢复。
- **🔒 隐私与安全**：纯本地运行，API Key 仅保存在本机服务端（`data/api-settings.json` 或 `.env`），浏览器永远不直接暴露密钥。

---

## 🤖 支持的模型生态

只要你配置的中转通道或官方账号支持对应模型，工作台即可自动探测并启用：

| 类型 | 代表模型 | 说明 |
| :--- | :--- | :--- |
| **视频生成（主打）** | **Seedance 2.5 / 2.0 / 2.0 Fast / 2.0 Mini / 2.6** | 支持最长 30s、多图/音频/视频全能参考、原生音频生成 |
| **视频生成（热门）** | **可灵（Kling）**、**Magi（Magi-2）**、**Veo 3.1**、**Wan** | 通过兼容中转通道统一接入，按需自由切换 |
| **图片生成** | **NanoBanana 2 / Pro**、**GPT Image 2** 等 | 用于短剧角色定妆照、场景底图与分镜草图生成 |
| **音频 / 辅助** | 音频生成、图片标注、视频抽帧与局部工具 | 一站式补齐短剧前期素材链路 |

---

## 🚀 保姆级快速上手教程（零代码门槛）

### 方式一：Windows 免安装一键启动（最推荐，不懂代码也能用）

1. 前往 [**Releases 页面下载最新 `ai-video-workbench-win-portable.zip`**](https://github.com/yi2927857-rgb/ai-video-workbench/releases/latest)（已内嵌 Node.js 22 运行时，**无需安装任何编程环境**）。  
   *（如果直接下载源码压缩包，请先安装 [Node.js 22 LTS](https://nodejs.org/)，一路下一步即可）*
2. 解压到任意目录，双击 **`一键启动.bat`**。
3. 自动启动本地服务并打开浏览器 **`http://127.0.0.1:3001`**。

### 方式二：macOS / Linux 一键启动

```bash
chmod +x start.sh
./start.sh
```

### 方式三：Docker Compose 一键部署

```bash
docker compose up -d --build
```

启动后浏览器访问 **`http://127.0.0.1:3001`**，所有本地画布项目、API 设置与归档视频会自动持久化在 `./data` 目录。

### 方式四：开发者源码模式

```bash
npm install
npm run build
npm start
# 或开发热更新模式（前端 :5173 + 后端 :3001）
npm run dev
```

---

## 🔑 如何配置 API（30 秒上手）

1. 打开工作台网页（`http://127.0.0.1:3001`），点击右上角 **`API 设置`**。
2. 你可以自由选择：
   - **任意第三方中转站**：填写你的 `Base URL`（如 `https://your-relay.example.com/v1`）和 `API Key`，点击「测试连接」确认可用后保存即可。
   - **火山方舟官方直连**：展开下方「火山方舟官方直连」，填入 `ARK_API_KEY`。
   - **还没有高性价比稳定中转 Key？** 点击弹窗右侧的「复制邮箱」，发邮件至 **`gaoyugao48@gmail.com`**（备注 `GitHub`）免费领取 **10s Seedance 2.5 测试额度**与专属接入信息。
3. 点击 **「保存并刷新模型」**，即可立即开始创作，无需重启服务。

---

## 🤝 API 服务与商务合作

如果你是 **AI 短剧工作室、MCN 机构、视频创作者或开发者**，正在寻找长期稳定、高性价比的 AI 视频 API 供应方案，欢迎直接联系我们：

- **核心供应模型**：**Seedance（稳定且极具性价比）**、**可灵（Kling）**、**Magi** 等主流视频与生图模型
- **GitHub 专属福利**：邮件备注来源 `GitHub`，免费送 **10s Seedance 2.5 测试额度**，实测满意后再合作
- **商业授权合作**：如需将本工作台用于商业 SaaS、企业内部部署或二次封装定制开发，欢迎洽谈商业授权
- **商务联系邮箱**：📧 **`gaoyugao48@gmail.com`**

---

## 📄 开源协议与版权声明

- **版权所有**：`Copyright (c) 2026 李英伟`
- **开源协议**：本项目采用 [**PolyForm Noncommercial License 1.0.0**](./LICENSE)。
  - ✅ 个人学习、非商业创作完全免费使用。
  - ❌ 未经书面授权，禁止用于任何商业用途、商业 SaaS 托管或二次封装售卖。
  - 💼 商业授权请联系：**`gaoyugao48@gmail.com`**
