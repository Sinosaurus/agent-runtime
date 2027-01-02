# K8s Pod 常见异常排查清单

| 异常状态 | 优先检查项 | 常见根因 | 建议处理方式 |
| --- | --- | --- | --- |
| `CrashLoopBackOff` | `logs --previous`、`Events` | 启动命令报错、环境变量/Secret 缺失、端口冲突、探针过早失败 | 修复配置或放宽 `initialDelaySeconds` 后重新发布 |
| `OOMKilled` | `lastState.terminated.reason`、内存 `limits` | 容器内存超限（exit code 137）或 JVM 堆未按 cgroup 限制 | 调高内存 `limits` 或检查是否存在内存泄漏 |
| `ImagePullBackOff` | `Events` 中镜像拉取报错 | 离线内网镜像标签不存在、缺少 `imagePullSecrets` | 确认内网镜像仓库已同步且拉取密钥绑定正确 |
| `Pending` | `Events` 调度失败原因 | CPU/内存资源不足、节点污点/亲和性不匹配、PVC 未绑定 | 检查节点可分配资源、`tolerations` 或 `StorageClass` |
| `CreateContainerConfigError` | `Events` 挂载与引用报错 | ConfigMap / Secret 不存在或键名拼写错误 | 核对目标命名空间下配置对象与键名 |
