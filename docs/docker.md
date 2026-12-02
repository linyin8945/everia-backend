# Docker 自托管版（开发版）
Docker 只构建公开的 everia-backend 仓库，绝不复制 Everia 私有前端。与 Cloudflare 版共享后台协议和任务处理代码，使用 Node.js 22、持久 SQLite、HTTPS 和 Web Push；不依赖 Cloudflare 账号。当前为候选版本，未完成真机验证，不是已发布镜像。

## 部署
需要常开、可访问语言 API 和系统推送服务的服务器或 NAS，安装 Docker Engine 与 Compose。Everia 前端要求有效 HTTPS，因此仅本地 HTTP 端口不是可直接连接的地址。可使用自己的 HTTPS 反向代理，或将域名解析到服务器并使用本仓库的 Caddy 配置（80/443 可达）。

1. 获取本开发分支源代码。
2. 将 .env.example 复制为 .env。生成随机连接密钥（例如 openssl rand -hex 32），写入 EVERIA_SECRET。填入自己的 HTTPS 根地址 EVERIA_PUBLIC_URL；使用 Caddy 时，EVERIA_DOMAIN 填同一个域名。
3. 已有反向代理：docker compose up -d --build，代理指向 127.0.0.1:8787。自带 Caddy：docker compose --profile https up -d --build。
4. docker compose ps 查看服务状态。Everia → 设置 → 后台服务 → 密钥认证，填 HTTPS 根地址和同一密钥，测试连接，按需开启后台生成和消息推送。

只运行一个后端实例。SQLite 和推送密钥保存在 everia_data 数据卷，更新时保留该卷，不执行 docker compose down -v。容器重启后恢复已持久化任务；执行中断的模型请求不会自动重发。保护数据卷和 .env；其中包含必要聊天上下文、模型认证和推送订阅。默认不记录请求正文、不向开发者回传信息。公网使用须保持 HTTPS。不要公开 8787 端口。

系统推送仍取决于设备权限、浏览器支持和服务端网络。iPhone 从主屏幕打开应用授权。已有 Cloudflare 配置不会自动迁移到 Docker；切换服务前在旧连接中断开并取消任务，重新连接、重新订阅推送即可。不要将真实密钥提交到 GitHub。

Docker 本身不要求特殊网络工具，但镜像、npm 包、模型 API、Apple/Google 等推送服务能否连接取决于部署环境。服务器停机时不会继续生成。当前没有预构建镜像和多副本支持。
