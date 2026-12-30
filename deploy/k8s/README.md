# K8s 部署清单说明（SSO 部署在 K8s 外）

## 清单列表
- `bifrost-llm-gateway.yaml`：私有大模型网关（可选，推荐）
- `mcp-hub.yaml`：Headless MCP 路由与分组隔离网关（可选，推荐）
- `agent-runtime-server.yaml`：智能体执行内核（必选）
- `agent-control-plane.yaml`：控制面 BFF + 1Gi PVC（必选）
- `agent-console.yaml`：Vue 3 + Element Plus 统一控制台（必选，唯一对外入口）

> 独立企业 SSO（Keycloak 26.8.3）**不部署到 K8s**，请使用 `deploy/keycloak/docker-compose.yml` 在独立内网服务器运行。

## 启动顺序
```bash
kubectl apply -f deploy/k8s/bifrost-llm-gateway.yaml
kubectl apply -f deploy/k8s/mcp-hub.yaml
kubectl apply -f deploy/k8s/agent-runtime-server.yaml
kubectl apply -f deploy/k8s/agent-control-plane.yaml
kubectl apply -f deploy/k8s/agent-console.yaml
```

详细依赖矩阵、本地启动与跨集群连接外部 SSO 说明见 [`docs/startup-and-dependencies.md`](../../docs/startup-and-dependencies.md)。
