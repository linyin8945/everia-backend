# Everia Backend

Everia 独立自托管后台服务。当前 **0.3.0-alpha**，支持持久聊天任务、主动联系调度、前后端统一回复协议和 Web Push。须搭配兼容的 Everia 前端并完成用户授权。

## 网页部署（推荐）

使用自己的 GitHub、Cloudflare 账号。无需 Docker、终端或本地安装软件。

1. 登录 GitHub，Fork [本仓库](https://github.com/linyin8945/everia-backend) 到自己的账号，保留 main 分支。
2. 登录 [Cloudflare](https://dash.cloudflare.com/)，进入 Workers & Pages，创建 Worker 并连接刚才复制的 GitHub 仓库。授权 Cloudflare 访问该仓库，不要创建 Pages 静态站点。
3. Worker 名称填 `everia-backend`（与 wrangler.jsonc 一致），正式分支 main，构建命令留空，根目录默认，部署命令 `npx wrangler deploy`。点击部署。CHAT_TASKS 与 PUSH_DEVICES 会根据配置自动创建。
4. 部署后，打开自己的 Worker → Settings → Runtime variables and secrets。电脑版若找不到该区域，可使用右侧目录的 Variables and secrets 定位。点击 Add variable，在弹窗选 Production，Key 填 `EVERIA_SECRET`，Value 填自己生成并安全保存的至少 32 字符随机密钥；勾选 Secret，点击 Add variable and deploy。确认显示 Value encrypted。不同版本界面可能略有差别；不要在 Builds 中添加密钥。
5. 从 Overview 复制自己的正式 HTTPS 服务根地址（不要附加 /health），在 Everia → 设置 → 后台服务选择密钥认证，填写地址和同一密钥，测试连接。Everia 内置部署指南及本机随机密钥工具。
6. 连接成功后按需开启后台生成、消息推送；主动消息在各角色互动管理中设置。

手机用户：iPhone Safari 可尝试通过页面菜单调小页面缩放；Android Chrome 若布局不同，可尝试桌面版网站。

## 一键部署（尚未完整验证）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/linyin8945/everia-backend)

若模板无法导入（例如 Failed to get repository contents），请使用上面的网页部署。若模板未设置运行时密钥，请按第 4 步配置。故障根因尚未确认。

## 功能与限制

- HTTPS 密钥认证、SQLite Durable Objects 持久任务和定时唤醒。
- 非流式 Gemini、OpenAI 兼容及 Claude 原生聊天请求。前端负责应用虚拟钱包、订单、表情包等兼容互动结果；通话仍需前端在线。
- 主动联系支持角色自主安排或自定义间隔；发出一轮可见消息后等待前端同步新上下文。授权有效期最多七天；未领取的任务结果保留七天。
- Web Push 需兼容设备及系统通知授权。系统实际通知送达受设备与网络影响。
- 不向 Everia 开发者回传聊天内容，不记录请求正文。用户自己的服务保存执行任务所需上下文、模型认证信息及结果，并请求配置的模型服务。请保护账号和密钥，仅连接可信服务。
- Cloudflare 免费额度、网络与模型供应商限制适用；模型 API 独立计费。

## 更新与维护

Fork 部署的用户可同步上游 main 分支并确认 Cloudflare 新部署成功，不要为了更新而删除现有 Worker。密钥更换前优先断开旧连接，以免影响待处理任务。不要将密钥提交到 GitHub 或发送给开发者。

## 本地开发

使用 Node.js 22 或更高版本。运行 `npm install`，将 .dev.vars.example 复制为 .dev.vars，填写自己的随机密钥，再运行 `npm run dev`。这仅供开发者使用。

此仓库只发布后台程序，不包含 Everia 私有前端源码。
