<div align="center">

# PricePulse · 价格脉搏

**完全自托管（Self-Hosted）的网购商品价格观察室**

盯住京东、淘宝与天猫同规格商品的价格走势，拆解页面标价、优惠券与国补预估到手价，<br />
在降价、刷新史低、商品下架或登录态失效时，第一时间推送富文本卡片到你的飞书群。

<p align="center">
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-26734f.svg" alt="License: MIT" />
  </a>
  <a href="https://github.com/RainAnz1/PricePulse/actions/workflows/ci.yml">
    <img src="https://github.com/RainAnz1/PricePulse/actions/workflows/ci.yml/badge.svg" alt="CI Status" />
  </a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-46a377.svg" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Self--Hosted-Server%20%7C%20NAS%20%7C%20Docker-1f6c4d.svg" alt="Self-Hosted" />
  <a href="./CONTRIBUTING.md">
    <img src="https://img.shields.io/badge/PRs-Welcome-brightgreen.svg" alt="PRs Welcome" />
  </a>
</p>

<p align="center">
  <a href="#-界面预览">界面预览</a> ·
  <a href="#-核心特性">核心特性</a> ·
  <a href="#-ai-agent-一键部署">AI 一键部署</a> ·
  <a href="#-手动安装与部署指南">部署指南</a> ·
  <a href="#-环境变量说明">环境变量</a> ·
  <a href="#-常见问题">常见问题</a> ·
  <a href="#-文档与路线图">路线图</a>
</p>

</div>

---

## 💡 简介

把京东、淘宝或天猫的商品链接（含 App 分享短链）粘贴到网页，**PricePulse** 就会自动解析商品与具体规格（SKU），持续记录页面标价、券后价、国补价与预估到手价。所有到手价均以商品页面实际展示的优惠为依据，不做虚构折算。

- **淘宝人机验证可交互恢复**：在授权内网访问时，遇到淘宝商品页验证会自动弹出云端实时画面，手动完成验证后点「确定」，系统即从原商品页继续采集。
- **京东状态清晰可感知**：针对商品页频控、平台验证与登录态过期分别给出明确提示，减少误判与无效重试。
- **数据完全归你所有**：账号 Cookie、商品历史价格与飞书 Webhook 全部保存在你自有设备的本地目录，零第三方云端上传。

---

## 🖼️ 界面预览

### 1. 主页 · 商品实时监控与交互式价格走势
> 粘贴链接即可采集商品标价、优惠券与国补信息。内置 Apple「股市」风格交互式走势图，支持十字准星看盘、滚轮缩放与多时间区间筛选。

<div align="center">
  <img src="./docs/images/dashboard-home.png" alt="商品实时价格监控与交互式走势图" width="96%" />
</div>

### 2. 平台账号与服务端长效会话
> 集中管理京东与淘宝/天猫登录态，支持网页扫码、手机号短信验证码与云端实时画面辅助操作。登录凭证持久化保存在部署设备本地，并由服务端定时保活。

<div align="center">
  <img src="./docs/images/platform-sessions.png" alt="平台账号与服务端长效会话" width="96%" />
</div>

### 3. 飞书 Webhook 推送配置
> 接入飞书群自定义机器人 Webhook，按需开启商品降价、下架断货与京东会话失效提醒，支持签名校验与一键测试发送。

<div align="center">
  <img src="./docs/images/feishu-webhook.png" alt="飞书 Webhook 推送设置" width="96%" />
</div>

### 4. 飞书群降价通知卡片效果
> 当商品降价或刷新史低时，飞书机器人自动推送交互式富文本卡片，直观展示降价前后对比、直降金额与比例、标价/券后价/国补价拆解、史低对比及一键直达商品页按钮。

<div align="center">
  <img src="./docs/images/feishu-push-card.png" alt="飞书降价通知推送效果" width="96%" />
</div>

---

## ✨ 核心特性

- **🔗 链接即贴即查**：支持京东、淘宝/天猫商品链接及 `3.cn`、`u.jd.com` 等分享短链；同款商品的不同规格（SKU）可分别加入监控。
- **🟢 国补价与优惠券拆解**：清晰对比页面标价、券后价与国补后预估到手价；京东优先读取商品页明确展示的到手价或国补领后价。
- **📈 交互式历史价格走势**：同一商品的自动巡检至少间隔 1 小时，不同商品错峰采集。走势与史低从首次成功采集开始累计，可按采集时间回看标价与到手价变化。
- **🔐 网页内登录与服务端保活**：内置京东、淘宝/天猫扫码及短信验证码登录入口；遇到平台安全验证可在网页云端实时画面中手动完成。Cookie 保存在 `.local-data/` 目录，服务端每 10 分钟执行一次保活。
- **🧩 淘宝商品页手动验证**：在授权内网添加或刷新商品时，遇到可交互的淘宝验证页会自动弹窗；手动验证并点击「确定」后继续原商品采集，完成后自动关窗。
- **⚙️ 并发去重与轻量常驻**：相同规格的并发请求自动复用同一次采集，下一条手动请求可短暂排队；采集与登录共用服务端 Chromium，空闲后自动释放资源。
- **🔔 飞书 Webhook 富文本卡片推送**：
  - **商品降价**：对比本次与上次预估到手价，附带优惠明细、降幅与直达商品链接。
  - **下架 / 断货**：检测到无货或下架时及时提醒。
  - **京东登录态失效**：经确认后单次推送提醒，避免刷屏，便于及时重新扫码。
- **⚖️ 全网自动比价（规划中）**：后续将支持同一商品跨店铺、跨平台（京东 ↔ 淘宝）实时比价，自动定位更低到手渠道。

---

## 🤖 AI Agent 一键部署

你可以直接复制下方提示词发给你的 **AI Agent**（如 **Claude Code、Cursor、Codex、Antigravity、OpenClaw、Cline** 等），让它自动将 PricePulse 部署到你的 **Linux 私有服务器、私有云、Mac mini，或群晖 (Synology) / 绿联 (UGREEN) / 飞牛 (fnOS) / 威联通 (QNAP) NAS**：

```markdown
请帮我将开源项目 PricePulse 部署到当前设备（私有服务器 / 私有云 / NAS）上，仓库地址为：
https://github.com/RainAnz1/PricePulse.git

请按以下步骤自动完成环境检查与部署：
1. 克隆仓库到本地目录：
   git clone https://github.com/RainAnz1/PricePulse.git && cd PricePulse
2. 选择最适合当前机器的部署方式：
   - 【方式 A：Docker / NAS 容器部署（推荐用于群晖、绿联、飞牛 fnOS、威联通 NAS 或已安装 Docker 的服务器）】
     执行 `docker compose up -d --build`，确认容器 `price-pulse` 启动成功，并将 `./local-data` 挂载至容器内 `/app/.local-data`，持久化保存京东/淘宝登录态 Cookie、监控商品历史价格与飞书 Webhook 配置。
   - 【方式 B：Node.js 原生常驻部署（适用于已有 Node.js >= 22 的服务器或 Mac / Linux 主机）】
     执行 `npm install && npm run build`，再使用 PM2、systemd 或后台进程常驻运行 `NODE_ENV=production npm run start -w @price-drop/api`。生产模式下 Web 面板与 API 共用 `3001` 端口。
3. 部署完成后，执行 `curl -fsS http://127.0.0.1:3001/api/health` 验证服务健康状态，并告诉我实际的 Web 访问地址（默认端口 `3001`）。
```

---

## 🛠️ 手动安装与部署指南

### 方式一：Docker / NAS 部署（推荐）

适用于群晖、绿联、飞牛 fnOS、威联通、Unraid 及各类 Linux 服务器：

```bash
git clone https://github.com/RainAnz1/PricePulse.git
cd PricePulse
docker compose up -d --build
```

- **Web 面板地址**：`http://<你的NAS或服务器IP>:3001`
- **数据持久化目录**：宿主机的 `./local-data` 会映射到容器内 `/app/.local-data`，升级或重建容器不会丢失登录态、价格历史与飞书配置。

#### 📦 公开 Docker 镜像（免本地构建）

- **中国大陆推荐 · 阿里云成都（Linux amd64）**
  ```bash
  docker pull registry.cn-chengdu.aliyuncs.com/rainy-images/pricepulse:4ee4330e5f95
  ```
- **海外推荐 · GitHub Container Registry（每次 `main` 更新自动构建）**
  ```bash
  docker pull ghcr.io/rainanz1/pricepulse:latest
  ```

### 方式二：本地 / 私有服务器直接运行（Node.js >= 22）

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/RainAnz1/PricePulse.git
cd PricePulse
npm install

# 2. 启动开发服务（前端 8090，后端 API 3001）
npm run dev
```

开发模式启动后在浏览器访问：**http://127.0.0.1:8090**

如需生产模式运行（Web 面板与 API 共用 `3001` 端口）：

```bash
npm run build
NODE_ENV=production npm run start -w @price-drop/api
```

常用开发与校验命令：

- **类型检查**：`npm run typecheck`
- **生产构建**：`npm run build`
- **单元测试与回归检查**：`node --test apps/api/test-*.cjs`

---

## ⚙️ 环境变量说明

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3001` | 后端 API 及生产模式 Web 面板监听端口 |
| `HOST` | 生产 `0.0.0.0` / 开发 `127.0.0.1` | 服务绑定地址 |
| `NODE_ENV` | `development` | 运行环境；设为 `production` 时默认监听 `0.0.0.0` |
| `TZ` | `Asia/Shanghai` | 容器时区（`docker-compose.yml` 已默认配置） |
| `PRICEPULSE_VERIFICATION_LAN_CIDR` | 未设置 | 允许触发淘宝商品页手动验证弹窗的 IPv4 内网网段，例如 `192.168.1.0/24` |
| `TLS_CERT_FILE` | 未设置 | 可选；开启原生 HTTPS 时的 TLS 证书文件路径（支持热重载） |
| `TLS_KEY_FILE` | 未设置 | 可选；开启原生 HTTPS 时的 TLS 私钥文件路径 |
| `LOCALAPPDATA` | 项目根目录 `.local-data` | 可选；自定义本地数据根目录 |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | 自动探测 | 可选；自定义系统 Chromium 可执行文件路径（Docker 镜像内为 `/usr/bin/chromium`） |

---

## 🏗️ 技术栈与目录结构

- **前端**：React 19 + TypeScript + Vite 6（`apps/web`）
- **后端**：NestJS 11 + Express + Playwright Chromium（`apps/api`）
- **存储**：纯本地 JSON 文件与浏览器 Profile（`.local-data/PriceDrop/`），无需额外数据库

```text
PricePulse/
├── apps/
│   ├── api/                 # NestJS 后端服务：商品采集、会话保活、飞书推送与静态资源托管
│   └── web/                 # React 前端面板：商品监控台、交互式走势图、账号与推送设置
├── docs/                    # 产品需求文档 (PRD)、京东扫码协议文档与界面截图
├── Dockerfile               # 生产镜像构建文件（内置 Chromium、中文字体与 tini）
├── docker-compose.yml       # Docker / NAS 一键编排配置
└── .local-data/             # 本地持久化数据目录（已被 .gitignore 忽略）
```

---

## ❓ 常见问题

<details>
<summary><strong>1. 为什么需要登录京东或淘宝账号？</strong></summary>

部分商品详情、会员价、店铺优惠券及国补资格在未登录状态下不可见或容易触发风控。登录后仅在你的自有设备上通过本地 Cookie 发起常规采集，不会上传到任何第三方服务。
</details>

<details>
<summary><strong>2. 如何备份或迁移监控数据与登录态？</strong></summary>

直接备份项目目录下的 `.local-data/`（Docker 部署为宿主机挂载的 `./local-data/`）即可。迁移到新设备后将其放回相同位置并启动服务，历史价格、飞书配置与登录态会自动恢复。
</details>

<details>
<summary><strong>3. 淘宝添加商品提示需要人机验证怎么办？</strong></summary>

在环境变量中配置 `PRICEPULSE_VERIFICATION_LAN_CIDR`（如 `192.168.1.0/24`），并从该 IPv4 内网直接访问 PricePulse 面板。遇到可交互的淘宝验证页时，网页会自动弹出云端实时画面，手动完成验证后点「确定」即可继续采集。
</details>

<details>
<summary><strong>4. 可以直接部署到公网云服务器吗？</strong></summary>

可以，但**切勿将已登录个人电商账号的面板无鉴权暴露在公网**。建议通过 Nginx / Caddy / Lucky 配置 HTTPS + Basic Auth / Authelia 鉴权，或使用 Tailscale / WireGuard 内网访问。详情见 [SECURITY.md](./SECURITY.md)。
</details>

---

## 🔒 隐私与数据安全

1. **零第三方上传**：你在网页端扫码或验证码登录获取的京东/淘宝 Cookie、飞书 Webhook 密钥仅保存在部署设备本地的 `.local-data/` 目录下，绝不经过任何第三方中转服务器。
2. **严格的忽略规则**：`.gitignore` 与 `.dockerignore` 均已默认排除 `.local-data/`、`*cookie*`、`*session*.json`、`*feishu*.json`、`.env` 等敏感文件，降低二次开发或提 PR 时误泄露的风险。
3. **公网防护建议**：如需远程访问，请务必配合反向代理鉴权、原生 HTTPS 或 VPN 内网穿透。详见 [安全策略 (SECURITY.md)](./SECURITY.md)。

---

## 📚 文档与路线图

- [📋 产品需求文档与迭代路线图 (PRD & Roadmap)](./docs/requirements.md)
- [🔐 京东网页扫码与会话持久化协议说明](./docs/jd-auth-protocol.md)
- [🤝 贡献指南 (CONTRIBUTING.md)](./CONTRIBUTING.md)
- [🧭 行为准则 (CODE_OF_CONDUCT.md)](./CODE_OF_CONDUCT.md)
- [🛡️ 安全策略与隐私规范 (SECURITY.md)](./SECURITY.md)

---

## 🤝 参与贡献

欢迎通过 [Issue](https://github.com/RainAnz1/PricePulse/issues) 反馈问题或提出新平台、新通知渠道建议，也欢迎直接提交 Pull Request！提交前请先阅读 [贡献指南](./CONTRIBUTING.md)，并确保未包含任何个人 Cookie、手机号或 Webhook 信息。

---

## ⚠️ 免责声明与合规使用

1. **个人学习与自用定位**：本项目（`PricePulse`）为开源个人工具与技术学习项目，旨在帮助个人消费者管理自用购物心愿单、观察商品价格波动及接收个人飞书通知。
2. **遵守平台协议**：使用者应严格遵守目标电商平台（京东、淘宝、天猫等）的《用户服务协议》及相关规范，合理控制请求频率，严禁将本项目用于恶意高频抓取、商业倒卖数据或任何影响目标平台正常运营的行为。
3. **自行承担部署安全责任**：登录态 Cookie 与配置文件仅保存在使用者自有设备本地；因不当公开服务器端口或泄露个人凭证造成的风险，由使用者自行承担。

---

## 📄 开源许可证

本项目基于 [MIT License](./LICENSE) 开源。

<div align="center">
  <br />
  如果 PricePulse 帮你蹲到了好价，欢迎点一个 ⭐ Star 支持持续迭代！
</div>
