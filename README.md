# Everia Backend

独立自托管后台服务。当前为 **0.2.0-alpha 后台任务测试版**：提供健康检查、持久聊天任务和主动联系调度。必须使用兼容的 Everia 前端并完成用户授权。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/linyin8945/everia-backend)

## 部署

1. 点击上方按钮，登录自己的 Cloudflare 及 GitHub 账号。
2. 在部署配置中填写 Worker 名称，并为 `EVERIA_SECRET` 设置一个至少 32 字符的随机密钥（不要使用示例值、API Key 或常用密码）。
3. 如果部署界面没有显示密钥输入项，在自己的 Worker → Settings → Variables and Secrets 中添加名为 `EVERIA_SECRET` 的 Secret，并保存部署。没有有效密钥时服务拒绝连接。
4. 复制自己的 HTTPS Worker 服务根地址（不要附加 /health）。
5. Everia → 设置 → 后台服务 → 密钥认证 → 输入服务根地址与同一密钥 → 测试连接。

不需要提交密钥到 GitHub，也不要把密钥分享给开发者。部署到用户自己的账号；使用量、资源与费用由用户自行管理。

## 目前实现

- 密钥认证、HTTPS、SQLite Durable Objects 任务及定时唤醒。
- 支持非流式 Gemini、OpenAI 兼容及 Claude 原生聊天请求，原始回复返回前端。后台不执行本地交易、通话等动作。
- 主动联系支持角色自主安排及自定义间隔；发出一轮可见消息后等待客户端同步新上下文再继续调度。授权有效期最多七天；未领取的任务结果保留七天。
- 无开发者回传，不记录请求正文。用户自己的 Worker 存储必要的上下文、模型认证及结果；请保护账号和连接密钥。
- 推送、Docker 尚未实现。免费额度、网络与模型供应商限制仍适用。

## 本地开发

使用 Node.js 22 或更高版本。运行 `npm install`，将 `.dev.vars.example` 复制为 `.dev.vars` 并填入自己的随机密钥，然后运行 `npm run dev`。

不要提交任何真实密钥或用户数据。该仓库仅用于发布后台程序，不存放 Everia 前端源码。
