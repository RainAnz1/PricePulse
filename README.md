<div align="center">

# PricePulse · 价格脉搏

**完全自托管（Self-Hosted）的网购商品价格观察室**

盯住京东、淘宝与天猫同规格商品的价格走势，拆解页面标价、优惠券与国补预估到手价，<br />
按需接收降价、达到目标价、商品无货或京东登录失效的飞书提醒。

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
- **本地存储**：账号 Cookie、价格历史和飞书配置保存在部署设备。启用飞书后，命中的提醒会发到你配置的群。

---

## 🖼️ 界面预览

截图来自较早版本。目标价、暂停监控和最近推送结果等新功能见下方说明。

### 1. 主页 · 商品监控与价格走势
> 电脑上悬停查看价格，按住 Shift 滚动滚轮缩放，放大后拖动平移。手机上轻触或左右滑动查看。横轴按采集顺序等距排列。两次采集相隔超过 3 小时且超过当次巡检间隔的 1.5 倍时，曲线会断开。图中最低价按当前可见区间计算，商品摘要保留监控以来的最低价。

<div align="center">
  <img src="./docs/images/dashboard-home.png" alt="商品实时价格监控与交互式走势图" width="96%" />
</div>

### 2. 平台账号与服务端长效会话
> 京东支持检查登录状态和补充手机版登录。淘宝的「凭据已保存」表示本地存在所需凭据，保活只确认淘宝首页是否响应。商品页仍可能要求重新登录或验证。

<div align="center">
  <img src="./docs/images/platform-sessions.png" alt="平台账号与服务端长效会话" width="96%" />
</div>

### 3. 飞书 Webhook 推送配置
> 填写群机器人的 Webhook 和可选的签名密钥，勾选「启用自动推送」和需要的提醒后保存。手动测试只使用已保存的机器人，关闭自动推送后仍可测试。

<div align="center">
  <img src="./docs/images/feishu-webhook.png" alt="飞书 Webhook 推送设置" width="96%" />
</div>

### 4. 飞书群降价通知卡片效果
> 普通降价提醒对比同一规格的两次有效报价。设置目标价后，卡片改为提示该规格已经达标，可直接打开商品页核对优惠和库存。

<div align="center">
  <img src="./docs/images/feishu-push-card.png" alt="飞书降价通知推送效果" width="96%" />
</div>

---

## ✨ 核心特性

- **🔗 链接即贴即查**：支持京东、淘宝或天猫的分享文案、详情页及 `3.cn`、`u.jd.com` 等短链。同款商品的不同规格（SKU）分别监控。多规格商品没有可确认的单价、规格参数冲突或短链解析失败时，请先选好规格再复制详情页链接。
- **🟢 国补价与优惠券拆解**：分别展示页面标价、明确标出的券后价和国补后价。满减、立减等促销文字只供参考，系统不会将它们再从到手价中扣除。京东只采到参考价时，到手价显示为「未采到」。
- **📈 交互式历史价格走势**：每个规格保留最近 768 次成功采集，按每小时一次约可覆盖 32 天。手动刷新也占一条记录。监控以来的最低价和最高标价独立保留，升级前已滚动移除的明细无法补回。
- **关注列表**：用空格组合商品名、店铺与规格，也可搜索 SKU 或粘贴详情页链接。搜索只查已保存的记录。点击「失败」可集中查看自动巡检未成功的商品、最近尝试时间和原因。
- **批量添加**：在添加框粘贴多行详情链接，或点「关注列表」旁的「导入导出」。每行一条，最多 50 行。先预览重复项和无效行，再确认添加。预览和保存都不会访问电商平台，首次采集按队列逐件进行。短链请单独添加。
- **导出清单与历史**：「导入导出」可将当前筛选结果保存为 TXT 标准链接，方便在另一台设备上粘贴。仅导出链接，不包括目标价、巡检设置、账号和历史。「历史价格记录」旁的「导出 CSV」保存所选日期内的全部样本，包含时区、库存与各类价格，未采到的价格留空。图表缩放和表格折叠不影响导出范围。
- **单独设置巡检间隔**：在商品详情的「巡检设置」选择每 1、3、6、12 或 24 小时巡检一次。默认每小时。可为暂时不急着买的商品降低频率，仍能手动刷新。
- **同步与刷新**：监控页可见时每分钟同步一次，恢复联网或切回页面时也会同步。列表优先读取有变化的商品。只有「刷新价格」会对选中的商品发起手动采集。若提交后断连，页面会先同步记录，避免重复采集。
- **暂停与恢复**：暂停该规格的巡检和提醒后保留目标价和历史。再次粘贴同一链接可定位该规格。恢复后按原间隔继续，首次成功采集前保留旧报价并标为「待更新」。移除会删除该规格的记录。
- **🔐 网页内登录与服务端保活**：内置京东、淘宝/天猫扫码及短信验证码登录入口。Cookie 保存在 `.local-data/` 目录，服务端每 10 分钟尝试保活。登录页连续 10 分钟没有交互或状态请求时会自动关闭。
- **🧩 淘宝商品页手动验证**：在授权内网添加或刷新商品时，遇到可交互的淘宝验证页会自动弹窗；手动验证并点击「确定」后继续原商品采集，完成后自动关窗。
- **⚙️ 并发去重与轻量常驻**：相同规格的并发请求自动复用同一次采集，下一条手动请求可短暂排队；采集与登录共用服务端 Chromium，空闲后自动释放资源。
- **🔔 飞书 Webhook 富文本卡片推送**：
  - **商品降价**：对比同一规格本次与上次有货时的有效到手价。首次采到优惠、单次标价与到手价的差额都不算降价。无货或仅有参考价的记录保留在历史表中，不参与到手价涨跌及最低价计算。
  - **仅新低**：在「巡检设置」开启后，只有该规格有货且到手价严格低于监控以来最低价时才发降价提醒。首次报价和持平不发。例如先后采到 100、120、110、100、90 元，只在 90 元时提醒。
  - **目标价**：在商品详情中点击「设置目标价」，保存后该规格只在进入有货且到手价不高于目标的状态时提醒。保存时已经达标不会补发。清除目标后恢复此前的普通降价或仅新低规则。三种规则共用飞书的「降价与目标价提醒」开关。
  - **补发规则**：仅在飞书明确拒收目标价提醒时，下次自动巡检拿到有效报价且仍达标才补发一次。暂停、改目标、修改飞书设置、无货或价格超出目标都会取消补发。网络中断、结果不明时请先检查群消息，系统不会自动重发。
  - **下架 / 断货**：从有货转为无货时优先发无货提醒，即使同时降价也不会收到购买提醒。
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

自行对接时，京东扫码入口返回二维码图片和有效时间，轮询请使用 `GET /api/sessions/jd/qrcode/status`。京东扫码响应不再提供 `token` 或 `protocol`，账号状态响应不再回传服务器文件路径 `storagePath` 或淘宝手机号字段 `mobile`。
</details>

<details>
<summary><strong>2. 如何备份或迁移监控数据与登录态？</strong></summary>

升级前请先停止旧实例，备份整个数据目录，再让新实例使用同一份数据。不要让两个版本同时写入同一目录。

- Docker Compose 默认将宿主机的 `./local-data/` 挂载到 `/app/.local-data/`。自行部署时请沿用原来的宿主机目录或命名卷，更换镜像不会自动搬迁数据。
- 直接运行 Node.js 时，默认使用项目根目录的 `.local-data/`。如果设置了 `LOCALAPPDATA`，请以该目录为准。
- 原有商品和飞书配置位于数据目录的 `PriceDrop/data/`，会话保存在 `PriceDrop/sessions/`，浏览器资料保存在 `PriceDrop/browser-profiles/`。备份包含敏感信息，请限制访问。

读取列表和预览导入不会修改商品文件。遇到需要整理的旧价格记录时，首次实际写入（包括自动巡检）前会在同目录保存原始 `products.before-upgrade-*.json`。备份失败会中止该次写入。该文件只包含商品数据，不能代替整目录备份。旧版模拟数据不计入真实价格统计，历史明细按每个规格最近 768 次成功采集滚动保留。

升级后请刷新浏览器页面，核对商品数量、最近的价格记录、平台账号和飞书开关。若列表突然为空，先检查实际挂载路径，避免向空目录重复添加。原凭据可继续使用，但平台已过期的登录可能需要重新扫码。文件无法读取时请优先检查权限或恢复备份，只有主动退出才会移除本地账号凭据。回退版本时请停止服务并恢复升级前的完整备份。
</details>

<details>
<summary><strong>3. 淘宝添加商品提示需要人机验证怎么办？</strong></summary>

在环境变量中配置 `PRICEPULSE_VERIFICATION_LAN_CIDR`（如 `192.168.1.0/24`），并从该 IPv4 内网直接访问 PricePulse 面板。遇到可交互的淘宝验证页时，网页会自动弹出云端实时画面，手动完成验证后点「确定」即可继续采集。
</details>

<details>
<summary><strong>4. 可以直接部署到公网云服务器吗？</strong></summary>

可以，但**切勿将已登录个人电商账号的面板无鉴权暴露在公网**。建议通过 Nginx / Caddy / Lucky 配置 HTTPS + Basic Auth / Authelia 鉴权，或使用 Tailscale / WireGuard 内网访问。详情见 [SECURITY.md](./SECURITY.md)。
</details>

<details>
<summary><strong>5. 为什么列表显示上次的价格？</strong></summary>

服务端每分钟最多启动一项自动巡检，同一规格通常至少间隔 1 小时，商品较多或正在手动采集时可能延后。若京东首次添加时限制访问，系统会先保存链接，约 15 分钟后开始尝试首次巡检。列表同步时间和商品实际采集时间分别显示。旧记录只保留当时采到的数据，升级后的价格识别规则用于新采集。
</details>

<details>
<summary><strong>6. 升级后飞书输入框为空，还需要重新填写吗？</strong></summary>

显示「已保存」时留空即可。更换机器人时，记得一起更换签名密钥，或勾选「仅清除签名密钥」。移除机器人会同时清除地址和密钥。修改设置后请先保存或放弃更改，再发送测试卡片。

设置页显示最近推送的用途、时间和结果。若其他页面已保存新设置，当前页面会保留草稿并暂停保存与测试。核对后可放弃草稿并重新读取。浏览器保存配置或发送测试卡片时须将读取到的 `version` 以 `expectedVersion` 提交，空字符串也是有效版本。旧页面缺少版本或配置已变更时返回 HTTP 409，请刷新页面再操作。

自行对接 API 的用户请注意，`GET` 和 `POST /api/feishu/config` 现在返回 `hasWebhook` 和 `hasSecret`，不再回传凭据原文。带版本保存时空字符串保留原值。不带浏览器来源标头的旧脚本仍可省略版本，保留凭据时应省略相应字段，含义不明的空白凭据会返回 HTTP 400。显式传 `clearSecret: true` 可清除签名，`clearWebhook: true` 会移除机器人和密钥并关闭推送。
</details>

<details>
<summary><strong>7. 自行对接商品接口时，如何区分同款的不同规格？</strong></summary>

从 `GET /api/products` 取出商品的 `key`，将其作为一个 URL 路径段编码后使用。旧版裸商品 ID 仅在唯一对应一条记录时可用。存在多个规格时返回 HTTP 409。

| 操作 | 接口 | JSON 请求体 |
| --- | --- | --- |
| 添加商品或定位已暂停的规格 | `POST /api/products/parse` | `{"url":"商品链接或分享文案"}` |
| 批量预览或添加 | `POST /api/products/import` | `{"text":"详情链接一\n详情链接二","confirm":false}`。预览返回逐行的 `ready`、`duplicate`、`invalid`。确认时只提交选中的有效链接，并设置 `confirm: true` |
| 保存巡检间隔和降价规则 | `POST /api/products/:key/preferences` | `{"intervalHours":6,"onlyNewLow":true}`。可附带原设置 `expectedIntervalHours` 和 `expectedOnlyNewLow`，避免覆盖其他页面的修改 |
| 设置或清除目标价 | `POST /api/products/:key/target` | `{"targetPrice":99.9}` 或 `{"targetPrice":null}` |
| 暂停或恢复 | `POST /api/products/:key/monitoring` | `{"paused":true}` 或 `{"paused":false}` |
| 刷新该规格 | `POST /api/products/:key/refresh` | 无 |
| 移除该规格 | `DELETE /api/products/:key` | 无。加上查询参数 `compact=1` 可只返回操作结果和 `removedKey` |

修改目标价或监控状态时，可以在请求体带上商品的 `expectedCreatedAt`，刷新和移除时用同名查询参数。其值取自原记录的 `createdAt`，用于识别已删除又重新添加的商品。保存目标价还可传入编辑前的 `expectedTargetPrice`，未设置时传 `null`。遇到 HTTP 409 请重新读取并核对记录。

首次读取 `GET /api/products` 会得到 `products` 和 `revision`。后续可请求 `GET /api/products?delta=1&since=<revision>`。返回 `unchanged: true` 时沿用原列表，收到 `changed` 和 `order` 时按商品键替换记录并按 `order` 重建列表，未列出的键已移除。近期变更无法衔接时，服务端直接返回全量列表。

旧的 `GET /api/products/parse?url=...` 仍可使用。网页使用 POST 提交，避免分享内容出现在请求地址中。
</details>

---

## 🔒 隐私与数据安全

1. **本地凭据**：京东和淘宝登录凭据、飞书机器人配置保存在部署设备。飞书配置文件含明文凭据，请限制数据目录和备份的访问权限。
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
