<template>
  <el-drawer
    v-model="visible"
    title="控制台操作手册"
    size="660px"
    :append-to-body="true"
    class="user-guide-drawer"
  >
    <div class="guide-shell">
      <div class="guide-tabs">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          class="guide-tab"
          :class="{ active: activeTab === tab.key }"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- Tab 1: 0 -> 1 极简跑通清单（带标注截图） -->
      <div v-if="activeTab === 'quickstart'" class="guide-panel">
        <div class="flow-bar">
          <span>① 配模型</span>
          <span class="flow-arrow">→</span>
          <span>② 接 MCP</span>
          <span class="flow-arrow">→</span>
          <span>③ 调通并建组</span>
          <span class="flow-arrow">→</span>
          <span>④ 建智能体</span>
          <span class="flow-arrow">→</span>
          <span>⑤ 对话验收</span>
        </div>

        <ol class="step-list">
          <li v-for="(s, idx) in quickSteps" :key="s.title" class="step-card">
            <div class="step-top">
              <div class="step-title-wrap">
                <span class="step-num">{{ idx + 1 }}</span>
                <span class="step-title">{{ s.title }}</span>
              </div>
              <el-button
                v-if="!s.adminOnly || auth.isAdmin"
                link
                type="primary"
                size="small"
                @click="goTo(s.path)"
              >
                去操作 →
              </el-button>
              <span v-else class="role-tag">仅管理员</span>
            </div>

            <div class="step-rows">
              <div class="step-row">
                <span class="row-k">操作</span>
                <span class="row-v">{{ s.action }}</span>
              </div>
              <div v-if="s.fill" class="step-row">
                <span class="row-k">示例</span>
                <span class="row-v mono-inline">{{ s.fill }}</span>
              </div>
              <div class="step-row ok">
                <span class="row-k">成功</span>
                <span class="row-v">{{ s.ok }}</span>
              </div>
            </div>

            <div v-if="s.image" class="shot-wrap">
              <el-image
                :src="s.image"
                :preview-src-list="[s.image]"
                preview-teleported
                fit="contain"
                class="shot-img"
              />
              <div class="shot-caption">点击图片可放大查看标注细节</div>
            </div>
          </li>
        </ol>
      </div>

      <!-- Tab 2: MCP 离线包制作标准 + 逐字段参数含义 -->
      <div v-else-if="activeTab === 'mcpb'" class="guide-panel">
        <div class="rule-strip">
          <div class="rule-item"><strong>格式：</strong>ZIP 改后缀 <code>.mcpb</code> 或 <code>.dxt</code>（≤ 500MB）</div>
          <div class="rule-item"><strong>结构：</strong><code>manifest.json</code> 必须在压缩包<strong>根目录</strong></div>
          <div class="rule-item"><strong>离线：</strong>必须打入完整 <code>node_modules/</code> 或 Python 依赖</div>
        </div>

        <div class="code-card">
          <div class="code-head">
            <span>1. 标准目录结构</span>
            <button type="button" class="copy-btn" @click="copyCode(dirTreeSnippet)">复制</button>
          </div>
          <pre class="code-pre">{{ dirTreeSnippet }}</pre>
        </div>

        <div class="code-card">
          <div class="code-head">
            <span>2. 最小可用 manifest.json</span>
            <button type="button" class="copy-btn" @click="copyCode(manifestSnippet)">复制</button>
          </div>
          <pre class="code-pre">{{ manifestSnippet }}</pre>
        </div>

        <!-- 逐字段参数含义说明表 -->
        <div class="param-doc-card">
          <div class="param-doc-head">3. manifest.json 每个参数含义</div>
          <table class="param-table">
            <thead>
              <tr>
                <th>字段路径</th>
                <th>必填</th>
                <th>含义与示例</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in manifestParams" :key="p.field">
                <td><code>{{ p.field }}</code></td>
                <td>
                  <span class="req-pill" :class="{ yes: p.required }">
                    {{ p.required ? '必填' : '可选' }}
                  </span>
                </td>
                <td>{{ p.desc }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="code-card">
          <div class="code-head">
            <span>4A. 纯离线打包（无需外部 CLI，系统 zip）</span>
            <button type="button" class="copy-btn" @click="copyCode(packCmdSnippet)">复制</button>
          </div>
          <pre class="code-pre">{{ packCmdSnippet }}</pre>
        </div>

        <div class="code-card">
          <div class="code-head">
            <span>4B. 官方 CLI 打包（可选：自动校验 manifest 并剔除冗余文件）</span>
            <button type="button" class="copy-btn" @click="copyCode(packCliSnippet)">复制</button>
          </div>
          <pre class="code-pre">{{ packCliSnippet }}</pre>
        </div>

        <div class="rule-strip">
          <div class="rule-item"><strong>工具选型：</strong>纯离线构建机直接用 <code>zip</code>；开发机/CI 推荐 <code>@anthropic-ai/mcpb</code>（由旧包 <code>@anthropic-ai/dxt</code> 更名而来）。</div>
          <div class="rule-item"><strong>原生依赖提醒：</strong>含 C/C++ 编译依赖（如 <code>better-sqlite3</code>、<code>pydantic</code>）时，需在与 K8s 容器一致的 Linux 架构下安装依赖后再打包。</div>
        </div>

        <div class="upload-steps">
          <div class="upload-steps-title">5. 上传并生效（3 步）</div>
          <ol class="compact-ol">
            <li>进入「MCP 与模型治理」点 <strong>上传 MCP 安装包</strong> → 拖入 <code>.mcpb</code> → 点 <strong>上传并解析安装包</strong>。</li>
            <li>填写 <code>user_config</code> 生成的表单，选好 <strong>部署后自动加入隔离分组</strong>（如 <code>ops</code>）→ 点 <strong>确认部署并启动</strong>。</li>
            <li>点列表 <strong>详情与调试 → 工具与参数 → 去调试 → 执行调用</strong>，看到绿色「调用成功」即生效。</li>
          </ol>
        </div>
      </div>

      <!-- Tab 3: 各模块速查 -->
      <div v-else-if="activeTab === 'modules'" class="guide-panel">
        <div class="module-pills">
          <button
            v-for="mod in modules"
            :key="mod.key"
            type="button"
            class="module-pill"
            :class="{ active: selectedModule === mod.key }"
            @click="selectedModule = mod.key"
          >
            {{ mod.shortTitle }}
          </button>
        </div>

        <div v-if="currentModule" class="mod-card">
          <div class="mod-head">
            <div>
              <div class="mod-title">{{ currentModule.title }}</div>
              <div class="mod-sub">{{ currentModule.summary }}</div>
            </div>
            <el-button
              v-if="!currentModule.adminOnly || auth.isAdmin"
              size="small"
              @click="goTo(currentModule.path)"
            >
              打开
            </el-button>
          </div>

          <ul class="action-list">
            <li v-for="(item, i) in currentModule.actions" :key="i">
              <strong>{{ item.k }}：</strong>{{ item.v }}
            </li>
          </ul>

          <div v-if="currentModule.image" class="shot-wrap">
            <el-image
              :src="currentModule.image"
              :preview-src-list="[currentModule.image]"
              preview-teleported
              fit="contain"
              class="shot-img"
            />
            <div class="shot-caption">点击图片可放大查看标注细节</div>
          </div>

          <div v-if="currentModule.template" class="code-card mt-8">
            <div class="code-head">
              <span>{{ currentModule.template.label }}</span>
              <button
                type="button"
                class="copy-btn"
                @click="copyCode(currentModule.template.code)"
              >
                复制
              </button>
            </div>
            <pre class="code-pre">{{ currentModule.template.code }}</pre>
          </div>
        </div>
      </div>

      <!-- Tab 4: 报错速查 -->
      <div v-else class="guide-panel">
        <div v-for="item in faqs" :key="item.symptom" class="faq-row">
          <div class="faq-symptom">{{ item.symptom }}</div>
          <div class="faq-fix">{{ item.fix }}</div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="guide-footer">
        <span class="guide-footer-hint">完整手册：<code>docs/console-user-guide.md</code></span>
        <el-button @click="visible = false">关闭</el-button>
      </div>
    </template>
  </el-drawer>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

type GuideTab = 'quickstart' | 'mcpb' | 'modules' | 'faq';
const activeTab = ref<GuideTab>('quickstart');
const selectedModule = ref<string>('governance');

const tabs: { key: GuideTab; label: string }[] = [
  { key: 'quickstart', label: '0→1 跑通' },
  { key: 'mcpb', label: 'MCP 离线包' },
  { key: 'modules', label: '模块速查' },
  { key: 'faq', label: '报错速查' },
];

interface QuickStep {
  title: string;
  path: string;
  adminOnly: boolean;
  action: string;
  fill?: string;
  ok: string;
  image?: string;
}

const quickSteps: QuickStep[] = [
  {
    title: '配好可用模型',
    path: '/governance',
    adminOnly: true,
    action: '进入「MCP 与模型治理 → Bifrost 模型与 Virtual Keys」点「配置模型」添加模型并保存。',
    fill: '模型名：deepseek-chat（按需点「签发 Virtual Key」限预算/RPM）',
    ok: '下方「已注册可用模型」出现模型标签。',
    image: '/guide/03-governance-bifrost.svg',
  },
  {
    title: '接入 MCP Server 并建隔离分组',
    path: '/governance',
    adminOnly: true,
    action: '在「MCPHub 服务与隔离分组」点「+ 新增 MCP Server」或「上传 MCP 安装包」（共用 Token 先点「平台默认注入」）；再在下方点「+ 新建隔离分组」勾选该 Server。',
    fill: '名称：k8s-mcp ｜ 协议：streamable-http ｜ 分组名：ops',
    ok: '状态变绿「已连接」、Tools > 0，且下方分组列表包含 ops。',
    image: '/guide/01-governance-mcp.svg',
  },
  {
    title: '在线调试跑通工具',
    path: '/governance',
    adminOnly: true,
    action: '点该行「详情与调试」→ 未连接先点右上角「重连并拉取工具」→ 在「工具与参数」挑只读工具点「去调试」→ 点「执行调用」。',
    ok: 'Playground 显示绿色「调用成功」并返回真实数据。',
    image: '/guide/02-mcp-playground.svg',
  },
  {
    title: '新建智能体（ops-agent）',
    path: '/agents',
    adminOnly: true,
    action: '进入「智能体管理」点「+ 新建隔离智能体」，选人工审批模式、填隔离 MCP Group、勾选 Skill，写好 AGENT.md 后保存即热生效。',
    fill: 'ID：ops-agent ｜ 模式：interactive ｜ MCP Group：ops',
    ok: '智能体卡片显示 interactive 与 MCP: ops。',
    image: '/guide/04-agents.svg',
  },
  {
    title: '对话实测 & 看链路',
    path: '/chat',
    adminOnly: false,
    action: '点卡片左下角「进入对话」，先发“列出你当前可用的工具”，再发业务指令；敏感操作在黄色卡片点「批准执行」，最后去「调用观测与审计」点「查看链路 >」。',
    ok: '消息上方出现工具「完成」胶囊，观测页能看到耗时、Tokens 与瀑布流。',
    image: '/guide/05-chat-traces.svg',
  },
];

const dirTreeSnippet = `cmdb-mcp/
├── manifest.json        # 必填，必须在压缩包根目录
├── package.json
├── server/
│   └── index.js         # MCP stdio 入口文件
└── node_modules/        # 离线环境必须自带完整生产依赖`;

const manifestSnippet = `{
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
      "args": ["\${__dirname}/server/index.js"],
      "env": {
        "CMDB_HOST": "\${user_config.cmdb_host}",
        "CMDB_TOKEN": "\${user_config.cmdb_token}"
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
}`;

const manifestParams = [
  { field: 'manifest_version', required: true, desc: '协议规范版本，固定填 "0.3"。' },
  { field: 'name', required: true, desc: '包唯一标识，上传后自动作为默认 Server 名称（建议小写字母+连字符，如 cmdb-mcp）。' },
  { field: 'display_name', required: false, desc: '人类可读的展示标题，上传解析后展示在顶部卡片。' },
  { field: 'version', required: true, desc: '语义化版本号（如 "1.0.0"），便于升级核对。' },
  { field: 'description', required: false, desc: '一句话功能说明，解析后展示给部署人员确认。' },
  { field: 'server.type', required: true, desc: '运行环境类型：填 "node" 或 "python"（缺省 command 时自动推断为 node / python3）。' },
  { field: 'server.entry_point', required: true, desc: '入口文件相对路径（如 "server/index.js"）；若未写 args 会自动拼成 ${__dirname}/<entry_point>。' },
  { field: 'server.mcp_config.command', required: true, desc: '启动子进程的可执行命令，如 "node" 或 "python3"。' },
  { field: 'server.mcp_config.args', required: false, desc: '启动参数数组，支持使用 ${__dirname} 引用解压目录绝对路径。' },
  { field: 'server.mcp_config.env', required: false, desc: '注入到子进程的环境变量对象，值可用 ${user_config.xxx} 绑定下方表单输入；会与平台默认注入合并（此处优先）。' },
  { field: 'user_config.<key>.type', required: true, desc: '表单控件类型："string"（输入框）、"number"（数字框）或 "boolean"（开关）。' },
  { field: 'user_config.<key>.title', required: false, desc: '上传部署表单里显示的字段中文标签（留空则显示 key 名）。' },
  { field: 'user_config.<key>.description', required: false, desc: '输入框占位提示文字（placeholder），说明填写格式。' },
  { field: 'user_config.<key>.required', required: false, desc: 'true 时为必填项，未填写将拦截部署。' },
  { field: 'user_config.<key>.sensitive', required: false, desc: 'true 时以密码框显示并支持切换明文，适合 Token / 密钥。' },
  { field: 'user_config.<key>.default', required: false, desc: '表单预填默认值，部署时可直接沿用或覆盖。' },
  { field: '${__dirname} / ${user_config.xxx}', required: false, desc: '内置模板变量：部署时分别自动替换为 MCPHub 实际解压目录与用户在表单中填写的值。' },
];

const packCmdSnippet = `# 1. 仅安装生产依赖（离线运行必需）
npm ci --omit=dev

# 2. 从目录内部打包（确保 manifest.json 在根路径）
zip -r ../cmdb-mcp.mcpb manifest.json package.json server/ node_modules/ \\
  -x "*.map" "*.log" "**/.DS_Store" "**/.env*"`;

const packCliSnippet = `# 1. 安装官方 CLI（也可直接 npx @anthropic-ai/mcpb）
npm install -g @anthropic-ai/mcpb

# 2. 安装生产依赖（CLI 只负责校验与压缩，不自动装依赖）
npm ci --omit=dev

# 3. 校验 manifest.json 并生成 .mcpb（自动排除 .git/.env* 等文件）
mcpb validate manifest.json
mcpb pack . ../cmdb-mcp.mcpb`;

interface GuideModule {
  key: string;
  shortTitle: string;
  title: string;
  path: string;
  adminOnly?: boolean;
  summary: string;
  actions: { k: string; v: string }[];
  image?: string;
  template?: { label: string; code: string };
}

const modules: GuideModule[] = [
  {
    key: 'governance',
    shortTitle: 'MCP 与治理',
    title: 'MCP 与模型治理',
    path: '/governance',
    adminOnly: true,
    summary: '管上游工具（MCPHub）与模型配额（Bifrost），顶部 4 引擎状态条实时监控健康。',
    actions: [
      { k: '在线接入', v: '点「+ 新增 MCP Server」，远程选 streamable-http/sse，本地子进程选 stdio。' },
      { k: '离线包部署', v: '点「上传 MCP 安装包」传 .mcpb/.dxt，参数含义与打包命令见「MCP 离线包」页签。' },
      { k: '公共鉴权', v: '点「平台默认注入」配公共 env/headers；单服务同名键优先级更高。' },
      { k: '调试与分组', v: '点「详情与调试」用 Playground 调通工具，再在下方建「隔离 MCP Group」才能给智能体用。' },
      { k: '模型与限流', v: '切到「Bifrost」页签点「配置模型」添加/同步模型，点「签发 Virtual Key」限制预算与 RPM。' },
    ],
    image: '/guide/01-governance-mcp.svg',
  },
  {
    key: 'agents',
    shortTitle: '智能体',
    title: '智能体管理',
    path: '/agents',
    adminOnly: true,
    summary: '把模型 + MCP 分组 + Skill + 系统指令组装成独立智能体，保存即热生效。',
    actions: [
      { k: '运行模式', v: 'interactive（高危工具先弹窗人工审批，推荐）/ autonomous（全自动执行）。' },
      { k: '工具隔离', v: '「隔离 MCP Group」必须填治理页建好的分组名；留空 = 禁用所有 MCP。' },
      { k: '技能挂载', v: '在「Skill 白名单」直接点标签勾选；右上角可切「卡片 / 列表」视图。' },
      { k: '一键测试', v: '保存后点卡片左下角「进入对话」，自动选中该智能体。' },
    ],
    image: '/guide/04-agents.svg',
    template: {
      label: 'AGENT.md 最小示例',
      code: `# Role\n你是企业 K8s 运维排障助手。\n\n## Rules\n- 优先调用只读 MCP 工具查询状态，禁止编造数据。\n- 涉及重启、删除或变更配置前，先说明影响范围。`,
    },
  },
  {
    key: 'skills',
    shortTitle: 'Skill',
    title: 'Skill 技能库',
    path: '/skills',
    adminOnly: true,
    summary: '以离线导入导出（.zip 目录包或单文件 .md）为主，同时支持在线查看文件树与热更新微调。',
    actions: [
      { k: '离线导入', v: '点击右上角「导入 Skill」，上传 .zip 目录包（支持 SKILL.md + references/ + scripts/）或单文件 .md；上限 20MB，支持同名冲突确认覆盖与原子替换。' },
      { k: '命名规则', v: '优先读取指定名称，其次自动提取 Frontmatter 的 name、单层顶层目录名或文件名；创建后标识名不可修改。' },
      { k: '微调与导出', v: '点「查看 / 编辑」可在左侧浏览文件树、增删辅助文本文件、右侧实时编辑预览 Markdown；点「导出」可打包为标准 .zip 跨环境迁移。' },
      { k: '示例参考', v: '仓库内置开箱即用的多文件示例包：docs/examples/skills/k8s-audit.zip。' },
      { k: '如何生效', v: '导入或保存后，到「智能体管理」的 Skill 白名单中勾选该 Skill 即可热生效。' },
    ],
    template: {
      label: '多文件 Skill 包标准目录（参考 docs/examples/skills/k8s-audit）',
      code: `k8s-audit/\n├── SKILL.md                    # 必填，含 name / description Frontmatter\n├── references/\n│   └── checklist.md            # 可选，参考规范与排查清单\n└── scripts/\n    └── collect-pod-info.sh     # 可选，辅助脚本或资源文件`,
    },
  },
  {
    key: 'chat',
    shortTitle: '对话台',
    title: '智能体对话台',
    path: '/chat',
    summary: '全员可用。流式对话、实时工具状态与人工审批（HITL）确认。',
    actions: [
      { k: '切换与重开', v: '左侧选智能体（切换自动开新会话）；右上角「新建会话」清空上下文。' },
      { k: '快捷发送', v: '⌘ + Enter（macOS）或 Ctrl + Enter 发送；生成中可点「停止生成」。' },
      { k: '工具与审批', v: '工具调用时显示黄色「执行中」→ 绿点「完成」；触发审批时核对 JSON 后点「批准执行 / 拒绝操作」。' },
    ],
    image: '/guide/05-chat-traces.svg',
  },
  {
    key: 'traces',
    shortTitle: '观测',
    title: '调用观测与审计',
    path: '/traces',
    summary: '全员可用。基于 PostgreSQL 记录每次调用的耗时、Tokens、费用与全链路瀑布流。',
    actions: [
      { k: '快速反查', v: '直接点击列表里的 Session ID，一键拉出同一会话的全部多轮链路。' },
      { k: '组合筛选', v: '支持关键词、标签（如 agent:ops-agent）、状态过滤。' },
      { k: '看瀑布流', v: '点击行或「查看链路 >」，在抽屉里逐层看推理、工具入参/出参与耗时。' },
    ],
    image: '/guide/05-chat-traces.svg',
  },
  {
    key: 'settings',
    shortTitle: 'SSO 设置',
    title: '系统与 SSO 设置',
    path: '/settings',
    adminOnly: true,
    summary: '热切换认证方式与 401 退出策略，保存即生效，无需重启服务。',
    actions: [
      { k: '内网直通', v: '本地/离线调试首选，无网关 Header 时自动使用下方配置的默认管理员身份。' },
      { k: 'OIDC 独立 SSO', v: '对接外部 Keycloak，填好 Issuer URL 后先点「测试 Discovery 连通性」再保存。' },
      { k: '401 策略', v: '网关模式选「退出并跳转指定地址」，OIDC 模式选「退出并跳转登录页」。' },
    ],
  },
];

const faqs = [
  {
    symptom: 'MCP 显示「未连接」或 0 Tools',
    fix: '点「详情与调试」看顶部红色报错；切到「配置与能力」查 env/headers 是否漏配；改完点右上角「重连并拉取工具」。',
  },
  {
    symptom: 'MCP 调试成功，但对话时智能体说没有工具',
    fix: '检查两处：① 该 MCP 是否已加入「隔离 MCP Groups」；② 智能体的「隔离 MCP Group」是否填对（留空会禁用 MCP）。',
  },
  {
    symptom: '上传 Skill .zip 提示找不到 SKILL.md',
    fix: '压缩包根路径（或单层顶层目录下）必须包含非空的 SKILL.md；可直接参考或上传 docs/examples/skills/k8s-audit.zip 测试。',
  },
  {
    symptom: '上传 .mcpb 提示找不到 manifest.json',
    fix: '打包时多套了一层外层文件夹。请 cd 进入项目目录内部再执行 zip，确保 manifest.json 在压缩包根路径。',
  },
  {
    symptom: '智能体「模型别名」下拉框为空',
    fix: '去「MCP 与模型治理 → Bifrost 模型与 Virtual Keys → 配置模型」手动添加模型名并保存。',
  },
  {
    symptom: '对话没弹人工审批（HITL）卡片',
    fix: '去「智能体管理」把运行模式从 autonomous 改为 interactive 并保存。',
  },
  {
    symptom: '「调用观测与审计」提示未配置或无数据',
    fix: '检查 .env.local / K8s ConfigMap 中 runtime 与 control-plane 的 TRACE_DATABASE_URL 是否一致且 PostgreSQL 可连。',
  },
];

const currentModule = computed(() => modules.find((m) => m.key === selectedModule.value));

async function copyCode(text: string) {
  await navigator.clipboard.writeText(text);
  ElMessage.success('已复制到剪贴板');
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    const pathKey = route.path.replace(/^\//, '');
    if (modules.some((m) => m.key === pathKey)) {
      selectedModule.value = pathKey;
    }
  },
);

function goTo(path: string) {
  visible.value = false;
  if (route.path !== path) {
    void router.push(path);
  }
}
</script>

<style scoped>
.guide-shell {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.guide-tabs {
  display: inline-flex;
  align-self: flex-start;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.guide-tab {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  padding: 5px 11px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.guide-tab:hover {
  color: var(--text-primary);
}

.guide-tab.active {
  background: #ffffff;
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--shadow-xs);
}

.guide-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.flow-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.flow-arrow {
  color: var(--text-muted);
  font-weight: 400;
}

.step-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.step-card {
  padding: 12px 14px;
  border-radius: 9px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.step-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.step-num {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: var(--brand-primary);
  color: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.step-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.role-tag {
  font-size: 11px;
  color: var(--text-muted);
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.step-rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.step-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-regular);
}

.row-k {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
}

.step-row.ok .row-k {
  background: #dcfce7;
  color: #166534;
}

.step-row.ok .row-v {
  color: #166534;
}

.mono-inline {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--text-secondary);
}

/* Annotated UI screenshots */
.shot-wrap {
  margin-top: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: #ffffff;
  padding: 6px;
  overflow: hidden;
}

.shot-img {
  width: 100%;
  display: block;
  border-radius: 5px;
  cursor: zoom-in;
}

.shot-caption {
  margin-top: 4px;
  text-align: right;
  font-size: 11px;
  color: var(--text-muted);
}

/* MCPB rules & code blocks */
.rule-strip {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 11px 13px;
  border-radius: 9px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-regular);
}

.rule-item code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.code-card {
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  overflow: hidden;
  background: #ffffff;
}

.code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 12px;
  background: #fafafa;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.copy-btn {
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  padding: 2px 8px;
  border-radius: 5px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.copy-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.code-pre {
  margin: 0;
  padding: 11px 13px;
  background: #18181b;
  color: #e4e4e7;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.55;
  overflow-x: auto;
}

/* Parameter meaning table */
.param-doc-card {
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  overflow: hidden;
  background: #ffffff;
}

.param-doc-head {
  padding: 8px 12px;
  background: #fafafa;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.param-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.param-table th,
.param-table td {
  padding: 7px 10px;
  text-align: left;
  border-bottom: 1px solid #f4f4f5;
  vertical-align: top;
  line-height: 1.5;
}

.param-table th {
  background: #fafafa;
  font-weight: 500;
  color: var(--text-muted);
  font-size: 11.5px;
}

.param-table tr:last-child td {
  border-bottom: none;
}

.param-table code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-primary);
  white-space: nowrap;
}

.req-pill {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  white-space: nowrap;
  background: var(--bg-subtle);
  color: var(--text-muted);
}

.req-pill.yes {
  background: #fef2f2;
  color: #dc2626;
  font-weight: 600;
}

.upload-steps {
  padding: 12px 14px;
  border-radius: 9px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
}

.upload-steps-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 6px;
}

.compact-ol {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-regular);
}

.compact-ol code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
}

/* Modules tab */
.module-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.module-pill {
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.module-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.module-pill.active {
  background: var(--brand-primary);
  border-color: var(--brand-primary);
  color: #ffffff;
}

.mod-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mod-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-hairline);
}

.mod-title {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.mod-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
}

.action-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-regular);
}

.mt-8 {
  margin-top: 4px;
}

/* FAQ */
.faq-row {
  padding: 11px 13px;
  border-radius: 9px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.faq-symptom {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.faq-fix {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.guide-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.guide-footer-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.guide-footer-hint code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--text-regular);
}
</style>
