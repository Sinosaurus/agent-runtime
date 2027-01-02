# Nova Agent 控制台操作手册

> **一句话主线**：`① 配模型 → ② 接 MCP → ③ 调通并建隔离组 → ④ 建智能体 → ⑤ 对话与链路验收`

---

## 一、0 到 1 跑通一个智能体（带标注图示）

以搭建 **K8s 运维助手 `ops-agent`** 为例：

### 第 1 步：配好可用模型
- **操作**：进入「MCP 与模型治理 → Bifrost 模型与 Virtual Keys」点 **配置模型**，添加模型名 `deepseek-chat` 并保存（按需点「+ 签发 Virtual Key」限预算/RPM）。
- **成功**：下方「已注册可用模型」出现模型标签。

![Bifrost 模型与 Virtual Keys](../apps/console/public/guide/03-governance-bifrost.svg)

### 第 2 步：接入 MCP Server 并建隔离分组
- **操作**：进入「MCPHub 服务与隔离分组」点 **+ 新增 MCP Server**（或 **上传 MCP 安装包**）；多服务共用 Token 先点 **平台默认注入**。接入后在下方点 **+ 新建隔离分组**（如 `ops`）勾选该 Server（**未分组的工具智能体不可见**）。
- **成功**：列表状态变绿 **已连接**、工具列显示 `N Tools`（`N > 0`），下方分组包含 `ops`。

![MCPHub 服务与隔离分组](../apps/console/public/guide/01-governance-mcp.svg)

### 第 3 步：在线调试跑通工具
- **操作**：点该行 **详情与调试** → 未连接先点右上角 **重连并拉取工具** → 在「工具与参数」挑一个只读工具点 **去调试** → 用表单模式或点 **填充示例参数** → 点 **执行调用**。
- **成功**：Playground 显示绿色 **调用成功** 且返回真实业务数据。

![MCP 在线调试 Playground](../apps/console/public/guide/02-mcp-playground.svg)

### 第 4 步：新建智能体（`ops-agent`）
- **操作**：进入「智能体管理」点 **+ 新建隔离智能体** → ID 填 `ops-agent`、运行模式选 `interactive · 人工审批 (HITL)`、模型选 `deepseek-chat`、**隔离 MCP Group 填 `ops`**、点选 Skill、写好 `AGENT.md` 点 **保存并热生效**。
- **成功**：智能体卡片显示 `interactive` 与 `MCP: ops`。

![智能体管理与编排](../apps/console/public/guide/04-agents.svg)

### 第 5 步：对话实测 & 看链路
- **操作**：点卡片左下角 **进入对话**，先发“列出你当前可用的工具”，再发业务指令；敏感写操作在黄色卡片点 **批准执行**；最后到「调用观测与审计」点 **查看链路 >**。
- **成功**：消息上方出现工具 **完成** 胶囊，观测页能看到耗时、Tokens 与瀑布流。

![对话台实测与调用观测](../apps/console/public/guide/05-chat-traces.svg)

---

## 二、MCP 离线安装包（`.mcpb` / `.dxt`）标准与参数详解

适用于**离线内网环境**部署 `stdio` 类 MCP Server。

### 3 条硬标准
1. **文件格式**：标准 ZIP 改后缀 `.mcpb` 或 `.dxt`（也可直接 `.zip`），单个文件 **≤ 500MB**。
2. **根目录结构**：`manifest.json` 必须位于压缩包**根目录**（不能多套一层外层目录）。
3. **依赖自包含**：必须打入完整 `node_modules/` 或 Python 依赖，部署时不会联网下载。

### 1. 标准目录结构
```text
cmdb-mcp/
├── manifest.json        # 必填，必须在压缩包根目录
├── package.json
├── server/
│   └── index.js         # MCP stdio 入口文件
└── node_modules/        # 离线环境必须自带完整生产依赖
```

### 2. 最小可用 `manifest.json`
```json
{
  "manifest_version": "0.3",
  "name": "cmdb-mcp",
  "display_name": "CMDB 查询工具",
  "version": "1.0.0",
  "description": "离线内网 CMDB 只读查询 MCP",
  "server": {
    "type": "node",
    "entry_point": "server/index.js",
    "mcp_config": {
      "command": "node",
      "args": ["${__dirname}/server/index.js"],
      "env": {
        "CMDB_HOST": "${user_config.cmdb_host}",
        "CMDB_TOKEN": "${user_config.cmdb_token}"
      }
    }
  },
  "user_config": {
    "cmdb_host": {
      "type": "string",
      "title": "CMDB 地址",
      "description": "内网 CMDB 服务根地址",
      "required": true,
      "default": "http://cmdb.corp.internal"
    },
    "cmdb_token": {
      "type": "string",
      "title": "访问 Token",
      "required": true,
      "sensitive": true
    }
  }
}
```

### 3. `manifest.json` 每个参数含义

| 字段路径 | 必填 | 含义与说明 |
| --- | --- | --- |
| `manifest_version` | 必填 | 协议规范版本，固定填 `"0.3"` |
| `name` | 必填 | 包唯一标识，上传后自动作为默认 Server 名称（建议小写字母+连字符，如 `cmdb-mcp`） |
| `display_name` | 可选 | 人类可读的展示标题，上传解析后展示在顶部卡片 |
| `version` | 必填 | 语义化版本号（如 `"1.0.0"`），便于升级核对 |
| `description` | 可选 | 一句话功能说明，解析后展示给部署人员确认 |
| `server.type` | 必填 | 运行环境类型：填 `"node"` 或 `"python"`（缺省 `command` 时自动推断为 `node` / `python3`） |
| `server.entry_point` | 必填 | 入口文件相对路径（如 `"server/index.js"`）；若未写 `args` 会自动拼成 `${__dirname}/<entry_point>` |
| `server.mcp_config.command` | 必填 | 启动子进程的可执行命令，如 `"node"` 或 `"python3"` |
| `server.mcp_config.args` | 可选 | 启动参数数组，支持使用 `${__dirname}` 引用解压目录绝对路径 |
| `server.mcp_config.env` | 可选 | 注入子进程的环境变量对象，值可用 `${user_config.xxx}` 绑定下方表单输入；会与平台默认注入合并（此处优先） |
| `user_config.<key>.type` | 必填 | 动态表单控件类型：`"string"`（输入框）、`"number"`（数字框）或 `"boolean"`（开关） |
| `user_config.<key>.title` | 可选 | 上传部署表单里显示的字段中文标签（留空则显示 `<key>` 名） |
| `user_config.<key>.description` | 可选 | 输入框占位提示文字（placeholder），说明填写格式 |
| `user_config.<key>.required` | 可选 | `true` 时为必填项，未填写将拦截部署 |
| `user_config.<key>.sensitive` | 可选 | `true` 时以密码框显示并支持切换明文，适合 Token / 密钥 |
| `user_config.<key>.default` | 可选 | 表单预填默认值，部署时可直接沿用或修改 |
| `${__dirname}` / `${user_config.xxx}` | 内置变量 | 部署时分别自动替换为 MCPHub 实际解压目录与用户在表单中填写的值 |

### 4. 打包方式（两种任选，无需强依赖外部 CLI）

`.mcpb` 本质是标准 ZIP 包，**纯离线环境直接用系统 `zip` 即可**；如果开发机或 CI 可访问 npm / 内网私有源，也可用官方 CLI `@anthropic-ai/mcpb`（旧名 `@anthropic-ai/dxt`），它会自动校验 `manifest.json` 并剔除 `.git`、`.env*`、`*.log`、`*.map` 等冗余文件。

**方式 A：纯离线无 CLI（系统 `zip`，进入项目目录内部执行）**
```bash
# 1. 仅安装生产依赖
npm ci --omit=dev

# 2. 在目录内打包，确保 manifest.json 在压缩包根路径
zip -r ../cmdb-mcp.mcpb manifest.json package.json server/ node_modules/ \
  -x "*.map" "*.log" "**/.DS_Store" "**/.env*"
```

**方式 B：官方 CLI（`@anthropic-ai/mcpb`，适合本地开发与 CI）**
```bash
# 1. 安装 CLI（也可直接用 npx @anthropic-ai/mcpb 免全局安装）
npm install -g @anthropic-ai/mcpb

# 2. 准备生产依赖（CLI 仅负责校验与压缩，不会自动安装依赖）
npm ci --omit=dev

# 3. 校验 manifest.json 并打包（自动排除开发垃圾文件）
mcpb validate manifest.json
mcpb pack . ../cmdb-mcp.mcpb
```

> **跨平台提醒**：若包含原生编译依赖（如 `better-sqlite3`、`sharp`、`pydantic`），无论用哪种方式，都必须在与目标 K8s Pod 同架构的 Linux 环境中安装依赖后再打包。

### 5. 上传部署 3 步走
1. 进入「MCP 与模型治理」点 **上传 MCP 安装包** → 拖入 `.mcpb` → 点 **上传并解析安装包**。
2. 填写 `user_config` 生成的运行参数，选好 **部署后自动加入隔离分组**（如 `ops`）→ 点 **确认部署并启动**。
3. 点列表 **详情与调试 → 工具与参数 → 去调试 → 执行调用**，看到绿色 **调用成功** 即完成。

---

## 三、Skill 离线包导入导出标准与示例

Skill 技能库现以**离线导入导出（`.zip` 目录包或单文件 `.md`）为主**，同时保留在线文件树浏览与热更新微调。

### 导入与安全校验规则
- **支持格式**：`.zip`（多文件目录包，自动剥离单层顶层目录）或单文件 `.md` / `.markdown`，单包上限 **20MB**。
- **必备入口**：包根目录必须包含非空的 `SKILL.md`（推荐在 YAML Frontmatter 中声明 `name` 与 `description`）。
- **名称解析顺序**：弹窗指定名称 → `SKILL.md` Frontmatter 的 `name` → 压缩包单层顶层目录名 → 文件名。
- **安全与原子性**：内置防路径穿越（`../` / 绝对路径 / 空字节）、防符号链接、防加密条目与防 Zip Bomb 校验；导入同名 Skill 未勾选覆盖时会返回 409 并弹出确认框，确认后采用临时目录原子替换。
- **导出迁移**：列表及详情抽屉支持一键导出标准 `<name>.zip`（顶层保留 `<name>/` 目录），可直接导入其他环境。

### 标准多文件目录结构（内置示例：`docs/examples/skills/k8s-audit`）
```text
k8s-audit/
├── SKILL.md                    # 必填，含 YAML Frontmatter 与主流程
├── references/
│   └── checklist.md            # 可选，排查清单/业务规范等参考文档
└── scripts/
    └── collect-pod-info.sh     # 可选，只读采集脚本或其他辅助资源
```

### `SKILL.md` 最小示例
```markdown
---
name: k8s-audit
description: K8s Pod 异常排查与基础安全合规检查标准流程
---

1. 优先调用只读工具定位异常 Pod 名称。
2. 查看事件与最近 50 行日志，结合 references/checklist.md 判断根因。
3. 输出：异常现象 → 根因判断 → 证据摘要 → 建议操作。
```
> 仓库已附带可直接拖拽上传测试的示例包：`docs/examples/skills/k8s-audit.zip`。导入或保存后，需到「智能体管理」的 **Skill 白名单** 中点击勾选才会生效。

### `AGENT.md` 最小示例（智能体管理）
```markdown
# Role
你是企业 K8s 运维排障助手。

## Rules
- 优先调用只读 MCP 工具查询状态，禁止编造数据。
- 涉及重启、删除或变更配置前，先说明影响范围。
```

---

## 四、报错速查

| 看到什么问题 | 直接怎么做 |
| --- | --- |
| MCP 显示 **未连接** 或 `0 Tools` | 点 **详情与调试** 看顶部红色报错；切到 **配置与能力** 核对 `env/headers`；改完点右上角 **重连并拉取工具** |
| MCP 调试成功，但对话时智能体说没有工具 | 查两处：① 是否已加入「隔离 MCP Groups」；② 智能体 **隔离 MCP Group** 是否填对（留空会禁用 MCP） |
| 上传 `.mcpb` 提示找不到 `manifest.json` | 打包时多套了一层外层目录；请 `cd` 进项目目录内部再执行 `zip` |
| 上传 Skill `.zip` 提示找不到 `SKILL.md` | 压缩包根路径（或单层顶层目录下）必须包含非空的 `SKILL.md`；可先用 `docs/examples/skills/k8s-audit.zip` 测试 |
| 智能体「模型别名」下拉为空 | 去「MCP 与模型治理 → Bifrost → 配置模型」手动添加模型名并保存 |
| 对话没弹人工审批（HITL）卡片 | 去「智能体管理」把运行模式从 `autonomous` 改为 `interactive` 并保存 |
| 「调用观测与审计」提示未配置或无数据 | 核对 `.env.local` / K8s ConfigMap 中 `runtime` 与 `control-plane` 的 `TRACE_DATABASE_URL` 一致且 PostgreSQL 可连 |
