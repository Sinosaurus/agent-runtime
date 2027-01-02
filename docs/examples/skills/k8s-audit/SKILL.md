---
name: k8s-audit
description: K8s Pod 异常排查与基础安全合规检查标准流程
---

# K8s Pod 异常排查与安全审计

当用户要求排查 Kubernetes Pod 异常（如 `CrashLoopBackOff`、`ImagePullBackOff`、`Pending`、`OOMKilled`）或核查命名空间基础风险时，按以下步骤执行。

## 执行步骤

1. **定位异常 Pod**：优先调用只读工具获取目标命名空间内的 Pod 列表，筛选状态非 `Running` / `Completed` 或重启次数偏高的 Pod。
2. **核查关键证据**：依次检查 Pod 描述信息（`Events`）、最近 50 行容器日志（必要时加 `--previous` 查看上一崩溃实例），以及容器资源 `limits/requests`。
3. **对照排查清单**：结合 `references/checklist.md` 逐项确认根因类别与常见修复建议。
4. **输出结构化结论**：按「异常现象 → 根因判断 → 证据摘要 → 建议操作（含只读/变更风险提示）」格式回复。

## 辅助资源

- 排查清单：`references/checklist.md`
- 本地只读采集脚本（可选）：`scripts/collect-pod-info.sh`

## 安全约束

- 未经用户人工审批，禁止执行 `delete`、`scale`、`rollout restart` 等写操作。
- 若无法通过工具获取实时日志，直接说明缺失的信息，禁止臆测或编造日志内容。
