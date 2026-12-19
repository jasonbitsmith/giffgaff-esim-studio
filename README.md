# Giffgaff eSIM Studio · 实体卡转 eSIM 与换机出码工具

[![Live Demo](https://img.shields.io/badge/在线直接使用-ggesim.jasonselect.com-059669?style=flat-square)](https://ggesim.jasonselect.com/)
[![Buy giffgaff](https://img.shields.io/badge/购买_giffgaff_英国卡-giffgaff.jasonselect.com-0071e3?style=flat-square)](https://giffgaff.jasonselect.com/)
[![Runtime](https://img.shields.io/badge/Cloudflare_Workers-Node.js_18+-0f172a?style=flat-square)](#自部署指南)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=flat-square)](LICENSE)

一个极简、开箱即用的 **giffgaff 英国手机卡转 eSIM / 换设备重新出码 / LPA 二维码生成工具**，由 **[Jason Select](https://jasonselect.com/)** 维护，同时支持 **Cloudflare Workers 一键部署** 与 **本机零依赖运行**。

> **不想折腾环境？直接在线使用：** 👉 **[https://ggesim.jasonselect.com](https://ggesim.jasonselect.com/)**  
> 令牌仅保存在当前浏览器的 `HttpOnly` 会话中，不落库、不记录任何账号信息，随时可点右上角「重置」清空。

![Giffgaff eSIM Studio 界面预览](docs/preview.png)

---

## 核心功能

- **实体 SIM 转 eSIM / 旧 eSIM 换设备出码**：三步串联 giffgaff 官方 GraphQL 接口（预订 eSIM → MFA 校验 → 执行换卡 → 轮询拉取 LPA），全流程约 6–15 秒完成。
- **自动检测账号下已有待安装 eSIM**：登录后自动检查 `DOWNLOADABLE` 状态的 eSIM，无需重复换卡即可直接拉取二维码。
- **三种登录方式，免密即用**：
  - **Access Token 直连（推荐）**：无需配置 `GIFFGAFF_CLIENT_SECRET`，粘贴 `eyJ...`、`Authorization: Bearer ...` 或 JSON 自动识别提取；
  - **Cookie 自动登录**：直接粘贴 Chrome DevTools「Copy as cURL」整段命令，自动拦截 `giffgaff://` 回调；
  - **OAuth 2.0 回调**：粘贴控制台报错日志自动提取授权码 `code`。
- **一键导出高清二维码 & 安装卡片**：
  - 导出 `720×720` 纯二维码 PNG（iPhone / 海外安卓相机直接扫码）；
  - 导出带英国号码、SM-DP+ 地址、Matching ID 与安装指引的 **高清安装卡片 PNG**；
  - 一键复制 SM-DP+、Matching ID、完整 LPA 字符串与格式化安装说明。
- **内置离线 LPA → 二维码工具**：无需登录，粘贴任意运营商的 `LPA:1$SM-DP+$MatchingID` 即可离线解析并下载高清 PNG。
- **实时英国服务时段提示**：顶部自动校验英国伦敦时间（`04:30 – 21:30 UK`），避开官方维护时段。

---

## 需要 giffgaff 英国卡或国行手机 eSIM 方案？

如果你还没有 giffgaff 卡，或者使用的是不支持原生 eSIM 的国行 iPhone / 安卓手机，欢迎看看 Jason Select 整理的现货方案：

| 方案 | 适合人群 | 入口 |
| :--- | :--- | :--- |
| **giffgaff 英国原生 +44 手机卡** | 零固定月租保号（每 180 天发短信或充值保号），提供**实体卡包激活 / eSIM 包激活**，含 £10 账户余额与全套中文教程（USDT / PayPal 享 98 折） | 👉 [giffgaff.jasonselect.com](https://giffgaff.jasonselect.com/) |
| **Xesim X7 蓝牙 eSIM 工具卡** | **国行 iPhone / 安卓手机无原生 eSIM**，插卡即可读写多张海外 eSIM；与 eSIM 手机卡组合购入立省 ¥35 | 👉 [xesim.jasonselect.com](https://xesim.jasonselect.com/) |
| **更多海外原生卡（美国 / 英国 / 日本）** | T-Mobile、RedPocket 红包卡、CTExcel 英国年卡、日本乐天卡等一站选购与中文激活维护指南 | 👉 [jasonselect.com](https://jasonselect.com/) |

---

## 自部署指南

### 方式一：本机运行（Node.js 18+）

```bash
git clone https://github.com/jasonbitsmith/giffgaff-esim-studio.git
cd giffgaff-esim-studio
npm install
npm start
```

启动后浏览器访问 `http://127.0.0.1:8765`（仅监听本机回环地址）。

> 如需启用「Cookie 自动登录 / OAuth 2.0 回调」模式，可复制 `.env.example` 为 `.env` 并填入 `GIFFGAFF_CLIENT_SECRET`；留空时「Access Token 直连」与「离线 LPA 生码」均可正常使用。

### 方式二：部署到 Cloudflare Workers（免费额度即可）

```bash
cp wrangler.example.jsonc wrangler.jsonc
# 如需绑定自定义域名，在 wrangler.jsonc 中取消 routes 注释并修改为你的子域名
npx wrangler deploy
```

如需同时启用 OAuth 换票模式，将密钥写入 Worker Secret：

```bash
npx wrangler secret put GIFFGAFF_CLIENT_SECRET
```

### 运行测试

```bash
npm test
```

---

## 注意事项与免责声明

1. **官方服务窗口**：giffgaff 仅在**英国时间 04:30 – 21:30** 开放 eSIM 转换与签发服务，页面顶部会实时提示当前状态。
2. **不可逆操作提示**：执行 SIM 交换后，原实体 SIM 或旧设备 eSIM 会立即失效；新生成的 eSIM 二维码仅可扫描安装一次，请务必及时保存并避免随意删除已安装的 eSIM。
3. **非官方项目**：本项目为开源社区工具，与 giffgaff 官方无任何隶属关系，请遵守运营商规则及当地法律法规。

---

## 联系与交流

- 🌐 官网主页：[Jason Select](https://jasonselect.com/)
- 𝕏 Twitter / X：[@EvanWritesX](https://x.com/EvanWritesX)
- 💬 Telegram 交流群：[Jason SIM Lab](https://t.me/JasonSIMLab)

如果这个工具帮到了你，欢迎点个 **Star ⭐** 支持一下！
