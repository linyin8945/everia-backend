# Everia Backend

独立自托管后台服务。当前为 **0.1.0-alpha 连接测试版**：仅提供经过密钥认证的健康检查，不接收角色数据、不调用模型、不发送消息。请勿作为完整后台服务使用。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/linyin8945/everia-backend)

## 部署（连接测试）

1. 点击上方按钮，登录自己的 Cloudflare 及 GitHub 账号。
2. 在部署配置中填写 Worker 名称，并为 `EVERIA_SECRET` 设置一个至少 32 字符的随机密钥（不要使用示例值、API Key 或常用密码）。
3. 如果部署界面没有显示密钥输入项，在自己的 Worker → Settings → Variables and Secrets 中添加名为 `EVERIA_SECRET` 的 Secret，并保存部署。没有有效密钥时服务拒绝连接。
4. 复制自己的 HTTPS Worker 服务根地址（不要附加 /health）。
5. Everia → 设置 → 后台服务 → 密钥认证 → 输入服务根地址与同一密钥 → 测试连接。

不需要提交密钥到 GitHub，也不要把密钥分享给开发者。部署到用户自己的账号；使用量、资源与费用由用户自行管理。

## 目前实现

- GET /health：Bearer 密钥认证，返回 `{"service":"everia-backend","version":1,"ok":true}`。
- 仅处理健康检查和跨域预检，不包含数据写入或模型代理接口。
- 无有效密钥时拒绝请求；不记录请求内容；无遥测或开发者回传。
- 后台生成、角色调度、持久任务、Web Push 与 Docker 尚未实现。连接测试通过不等于这些功能已经可用。

## 本地开发

使用 Node.js 22 或更高版本。运行 `npm install`，将 `.dev.vars.example` 复制为 `.dev.vars` 并填入自己的随机密钥，然后运行 `npm run dev`。

不要提交任何真实密钥或用户数据。该仓库仅用于发布后台程序，不存放 Everia 前端源码。
