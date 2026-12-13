# Enterprise Agent Runtime + Bifrost LLM/MCP Gateway (Offline K8s / `linux/amd64`, v1.1.0)

面向**企业级内网离线 Kubernetes（amd64）环境**的 Claude Code Agent Runtime 部署方案。

采用 **TypeScript Agent Runtime（Hono + Claude Agent SDK + AG-UI + Langfuse TS SDK）+ `maximhq/bifrost`（轻量 Go LLM & MCP 网关）** 架构，彻底摆脱个人桌面工具 `cc-switch` 和臃肿的 `LiteLLM`（离线安装包体积从 1.1 GB 缩减至 **~330 MB**），所有模型、MCP Server、Skills 与 System Prompt 均支持**在线界面/API 热编辑，无需重新出包**。

---

## 企业级配套设施与全生命周期闭环全景指南

除了 `agent-runtime-server`、`bifrost-gateway` 与 `Langfuse Trace` 之外，面向企业级多租户内网生产所需的完整配套基础设施（身份与 OBO 鉴权、gVisor/Kata 执行沙箱、MinIO 制品库、vLLM/SGLang 推理参数规范、Skills GitOps、合规审计、四维可观测及评测数据飞轮）详见：

* [企业级内网离线 Agent Runtime 配套基础设施与全生命周期闭环全景指南](docs/enterprise-agent-runtime-ecosystem.md)

---

## 架构总览

```text
前端 / 系统业务网关 (AG-UI SSE / HTTP)
   │
   ▼
[agent-runtime-server:1.1.0]  (TypeScript + Hono + @anthropic-ai/claude-agent-sdk + @ag-ui/core)
   ├── /agent-runtime-server/openapi.json              自动生成 OpenAPI 3.1 规范
   ├── /agent-runtime-server/v1/runs                   全自动无审批模式 (S2S, AG-UI SSE)
   ├── /agent-runtime-server/v1/sessions/*             前端多轮对话 + 工具审批/澄清挂起唤醒 (AG-UI SSE)
   ├── /agent-runtime-server/v1/agui                   标准 AG-UI RunAgentInput 入口
   ├── /agent-runtime-server/v1/skills/*               Skills (SKILL.md) 在线热管理 CRUD（持久化至 PVC）
   ├── /agent-runtime-server/v1/config/system-prompt   默认系统提示词在线热编辑（持久化至 PVC）
   ├── /agent-runtime-server/v1/capabilities           查询当前已加载 Skills / MCP / 网关状态
   ├── /healthz /readyz /metrics                       K8s 探针 + Prometheus 监控指标
   │
   ├──> [bifrost-gateway] (Go 单镜像 ~50MB, 内置 Web UI + PVC 持久化)
   │      ├── /anthropic/v1/messages  统一承接内网 OpenAI 兼容 & Anthropic 兼容私有模型
   │      ├── /mcp                    统一聚合内网 MCP Server（Web UI 可视化增删改）
   │      └── OTel Plugin             上报底层 LLM 原始 input/output/usage 到内网 Langfuse
   │
   └──> [内网已部署 Langfuse] (TS SDK 上报完整 Trace / Tool Span + 敏感数据脱敏 + X-Trace-Id 透传)
```

---

## 目录结构

```text
agent-runtime/
├── runtime/                          # TypeScript Agent Runtime 源码 + 离线 Dockerfile
│   ├── Dockerfile                    # 多阶段构建 (node:22-bookworm-slim, 非root, 预置 git/rg/jq/python3/tini)
│   └── src/
│       ├── index.ts                  # 启动入口 + 空 PVC 自动初始化 .claude.json + Workspace TTL 清理 + 优雅停机
│       ├── config.ts                 # 配置与子进程环境变量白名单清洗（防泄露密钥）
│       ├── app.ts                    # OpenAPIHono 路由、X-Request-Id/X-Trace-Id、结构化日志、鉴权
│       ├── schemas/api.ts            # OpenAPI 3.1 Zod Schema 定义
│       ├── services/
│       │   ├── agent-executor.ts     # Claude Agent SDK 封装 + AG-UI SSE + canUseTool 审批挂起 + Skills/MCP
│       │   ├── skills-store.ts       # Skills / SystemPrompt 在线热存储 + MCP mtime 热加载
│       │   ├── interaction-hub.ts    # 单节点内存 / 多节点企业集群 Redis Pub/Sub 审批路由
│       │   ├── session-store.ts      # 会话管理 + 隔离 Workspace + 过期自动清理
│       │   ├── redis-factory.ts      # 支持 none / standalone / cluster / sentinel 四种模式
│       │   ├── concurrency.ts        # 单 Pod 并发信号量限流 + Prometheus 指标
│       │   └── langfuse.ts           # Langfuse TS SDK 完整 input/output 采集
│       └── utils/
│           ├── masking.util.ts       # 企业级敏感信息脱敏（API Key / JWT / 手机号 / 身份证 / Base64 截断）
│           └── logger.ts             # JSON 结构化日志（适配 ELK / Loki / SLS）
├── gateway/
│   └── bifrost-config.json           # Bifrost 初始双协议配置参考模板
├── k8s/
│   ├── 00-namespace.yaml             # Namespace: agent-platform
│   ├── 01-secrets.yaml               # Secret 模板（模型 Key / Langfuse Key / 可选 Redis 凭据）
│   ├── 03-bifrost-pvc.yaml           # Bifrost 2Gi PVC（持久化 Web UI 配置）
│   ├── 04-bifrost.yaml               # Bifrost Deployment + Service（含 Web UI、/anthropic、/mcp）
│   ├── 05-runtime-configmap.yaml     # Runtime ConfigMap（默认单节点 REDIS_MODE=none）
│   ├── 06-runtime-pvc.yaml           # Runtime 20Gi PVC（存放 Sessions / Workspaces / Skills）
│   ├── 07-runtime.yaml               # Runtime Deployment（非root / 禁挂 SA Token / seccomp / 优雅停机）
│   ├── 08-ingress.yaml               # Nginx Ingress（关闭 SSE buffering + 3600s 超时 + Bifrost UI 域名）
│   └── 09-networkpolicy.yaml         # 可选出站 NetworkPolicy
└── scripts/
    ├── build-offline-package.sh      # 联网机一键构建 linux/amd64 离线安装包
    ├── load-images.sh                # 内网校验 SHA256、导入镜像并推送至内网 Harbor
    └── deploy-k8s.sh                 # 内网一键渲染镜像仓库地址并部署至 K8s
```

---

## 内网离线部署步骤（单节点默认开箱即用）

### 1. 解压并导入 `amd64` 镜像到内网 Harbor

```bash
tar -xzf agent-runtime-server-k8s-amd64-v1.1.0.tar.gz
cd agent-runtime-server-k8s-amd64-v1.1.0
./scripts/load-images.sh --registry harbor.internal.local/ai --push
```

### 2. 修改内网配置

1. 编辑 `k8s/01-secrets.yaml`，填入内网 OpenAI/Anthropic 模型地址与密钥、内网已部署的 Langfuse 密钥。
2. 如 Harbor 需要认证，创建 `harbor-pull-secret` 并在 `04-bifrost.yaml`、`07-runtime.yaml` 取消 `imagePullSecrets` 注释。
3. 如内网使用企业自签 HTTPS 证书，创建 `corp-ca-bundle` ConfigMap 并在两个 Deployment 中取消 CA 挂载与 `NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE` 注释。
4. 按需修改 `k8s/03-bifrost-pvc.yaml`、`k8s/06-runtime-pvc.yaml` 的 `storageClassName` 与 `k8s/08-ingress.yaml` 的内网域名。

### 3. 一键部署到 K8s

```bash
./scripts/deploy-k8s.sh --registry harbor.internal.local/ai
# 如需启用出站隔离：
./scripts/deploy-k8s.sh --registry harbor.internal.local/ai --with-netpol
```

### 4. 在线界面配置模型、MCP 与 Skills（无需重新出包）

* **模型 & MCP 管理**：浏览器访问 `http://bifrost-ui.internal.local`，在 Bifrost Web UI 中可视化添加/修改内网 OpenAI 兼容与 Anthropic 兼容模型、注册内网 MCP Server，并可在插件页启用 OTel 上报指向内网 Langfuse（`/api/public/otel/v1/traces`）。
* **Skills 在线热管理**：直接调用 Runtime API（自动持久化至 PVC，下一次会话立刻生效）：

```bash
# 新增/更新 Skill
curl -X PUT http://agent-runtime-server.internal.local/agent-runtime-server/v1/skills/k8s-audit \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-runtime-CHANGEME" \
  -d '{"content": "---\nname: k8s-audit\ndescription: K8s 安全合规审查\n---\n\n请逐项检查安全基线。"}'

# 查看所有已加载能力（Skills + MCP + 默认模型）
curl http://agent-runtime-server.internal.local/agent-runtime-server/v1/capabilities \
  -H "Authorization: Bearer sk-runtime-CHANGEME"
```

---

## 后续平滑扩容到多节点（接入企业现成集群 Redis）

**无需改代码、无需重打镜像**，仅需 3 处配置变更：
1. `k8s/05-runtime-configmap.yaml`：`REDIS_MODE` 改为 `"cluster"`（或 `"sentinel"`），填写 `REDIS_NODES`。
2. `k8s/01-secrets.yaml`：填入企业 Redis 的 `REDIS_USERNAME` / `REDIS_PASSWORD`。
3. `k8s/06-runtime-pvc.yaml` 改为 `ReadWriteMany`（NFS/CephFS），并在 `k8s/07-runtime.yaml` 调大 `replicas`、启用 `RollingUpdate` 及 HPA/PDB。

---

## 在联网机器上重新构建离线安装包

```bash
./scripts/build-offline-package.sh
# 产物输出至 dist/agent-runtime-k8s-amd64-v1.1.0.tar.gz 及 .sha256
```
