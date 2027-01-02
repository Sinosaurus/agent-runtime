<template>
  <div class="page-shell">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">MCP 与模型治理</h1>
        <p class="page-hero-sub">
          统一纳管内部无头 MCPHub 隔离分组与 Bifrost 大模型网关 Virtual Key，按智能体精细分配工具与预算。
        </p>
      </div>
      <div class="page-hero-actions">
        <el-button @click="reloadAll">
          <el-icon style="margin-right: 4px"><Refresh /></el-icon>
          刷新全部状态
        </el-button>
      </div>
    </div>

    <!-- Unified 4-Engine Health Strip -->
    <div class="engine-grid">
      <div v-for="(svc, key) in overviewServices" :key="key" class="engine-card">
        <div class="engine-top">
          <span class="engine-label">{{ serviceLabels[key] || key }}</span>
          <span class="status-dot" :class="svc.ok ? 'online' : 'offline'" />
        </div>
        <div class="engine-bottom">
          <span class="engine-state" :class="svc.ok ? 'ok' : 'down'">
            {{ svc.ok ? '运行正常' : '未接入 / 离线' }}
          </span>
          <span class="engine-sub">{{ serviceRoles[key] || 'ClusterIP:8080' }}</span>
        </div>
      </div>
    </div>

    <el-card shadow="never">
      <el-tabs v-model="activeTab">
        <!-- Tab 1: MCPHub -->
        <el-tab-pane label="MCPHub 服务与隔离分组" name="mcp">
          <div class="section-head">
            <div>
              <div class="section-title">MCP Servers（上游工具服务）</div>
              <div class="section-sub">
                支持 streamable-http / sse / stdio 注册，以及离线 .mcpb / .dxt 安装包上传部署
              </div>
            </div>
            <div class="section-actions">
              <el-button size="small" @click="loadMcp">刷新</el-button>
              <el-button size="small" @click="openDefaultsDialog">
                <el-icon style="margin-right: 4px"><Setting /></el-icon>
                平台默认注入
                <span v-if="platformDefaultCount > 0" class="btn-count">{{ platformDefaultCount }}</span>
              </el-button>
              <el-button size="small" @click="openUploadDialog">
                <el-icon style="margin-right: 4px"><UploadFilled /></el-icon>
                上传 MCP 安装包
              </el-button>
              <el-button type="primary" size="small" @click="openServerDialog">
                <el-icon style="margin-right: 4px"><Plus /></el-icon>
                新增 MCP Server
              </el-button>
            </div>
          </div>

          <el-alert
            v-if="mcpLoadError"
            type="warning"
            :closable="false"
            show-icon
            class="mb-16"
            :title="`MCPHub 数据加载失败：${mcpLoadError}`"
          />

          <el-table :data="mcpServerList" v-loading="loadingMcp" class="mb-24">
            <el-table-column label="Server 名称" width="180">
              <template #default="{ row }">
                <el-button link type="primary" @click="openServerInspector(row)">
                  <span class="mono-chip">{{ row.name }}</span>
                </el-button>
              </template>
            </el-table-column>
            <el-table-column prop="type" label="协议类型" width="168">
              <template #default="{ row }">
                <el-tag size="small" type="info" effect="plain">{{ row.type || 'streamable-http' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="接入地址 / 命令" min-width="220">
              <template #default="{ row }">
                <code class="endpoint-code">
                  {{ row.url || [row.command, ...(row.args || [])].filter(Boolean).join(' ') || '-' }}
                </code>
              </template>
            </el-table-column>
            <el-table-column label="工具 / 能力" width="145">
              <template #default="{ row }">
                <el-button link type="primary" size="small" @click="openServerInspector(row)">
                  <span class="mono-chip">{{ row.tools.length }} Tools</span>
                </el-button>
                <span v-if="row.prompts.length || row.resources.length" class="muted" style="margin-left: 4px">
                  +{{ row.prompts.length + row.resources.length }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="连接与状态" width="150">
              <template #default="{ row }">
                <div class="tag-wrap">
                  <el-tooltip v-if="row.error" :content="row.error" placement="top">
                    <el-tag size="small" :type="mcpConnTagType(row)" effect="light">
                      {{ mcpConnLabel(row) }}
                    </el-tag>
                  </el-tooltip>
                  <el-tag v-else size="small" :type="mcpConnTagType(row)" effect="light">
                    {{ mcpConnLabel(row) }}
                  </el-tag>
                  <el-tag v-if="row.enabled === false" size="small" type="info" effect="plain">
                    已禁用
                  </el-tag>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="280" align="right" fixed="right">
              <template #default="{ row }">
                <div class="row-actions">
                  <el-button link type="primary" @click="openServerInspector(row)">详情与调试</el-button>
                  <el-button link type="primary" @click="openExternalAccess('servers', row.name)">对外接入</el-button>
                  <el-button link type="primary" @click="openEditServerDialog(row)">编辑</el-button>
                  <el-button link type="danger" @click="handleDeleteServer(row.name)">删除</el-button>
                </div>
              </template>
            </el-table-column>
            <template #empty>
              <el-empty description="暂无已注册 MCP Server" :image-size="56" />
            </template>
          </el-table>

          <div class="section-head">
            <div>
              <div class="section-title">隔离 MCP Groups</div>
              <div class="section-sub">对应智能体配置中的 mcpGroup 字段，实现跨智能体工具隔离</div>
            </div>
            <div class="section-actions">
              <el-button type="primary" size="small" @click="openGroupDialog">
                <el-icon style="margin-right: 4px"><Plus /></el-icon>
                新建隔离分组
              </el-button>
            </div>
          </div>

          <el-table :data="mcpGroupList" v-loading="loadingMcp">
            <el-table-column label="分组名称 (mcpGroup)" width="190">
              <template #default="{ row }">
                <span class="mono-chip">{{ row.name || row.id }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="description" label="用途说明" min-width="180" />
            <el-table-column label="包含 MCP Servers" min-width="180">
              <template #default="{ row }">
                <div class="tag-wrap">
                  <el-tag
                    v-for="srv in row.servers || []"
                    :key="typeof srv === 'string' ? srv : srv.name"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    {{ typeof srv === 'string' ? srv : srv.name }}
                  </el-tag>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="对外接入端点" min-width="230">
              <template #default="{ row }">
                <div class="external-url-cell">
                  <code class="endpoint-code">/api/mcp/hub/groups/{{ row.name || row.id }}</code>
                  <el-button
                    link
                    type="primary"
                    size="small"
                    @click="copyText(buildExternalMcpUrl('groups', row.name || row.id))"
                  >
                    复制
                  </el-button>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="140" align="right" fixed="right">
              <template #default="{ row }">
                <div class="row-actions">
                  <el-button link type="primary" @click="openExternalAccess('groups', row.name || row.id)">
                    接入
                  </el-button>
                  <el-button link type="danger" @click="handleDeleteGroup(row.id || row.name)">删除</el-button>
                </div>
              </template>
            </el-table-column>
            <template #empty>
              <el-empty description="暂无隔离分组" :image-size="56" />
            </template>
          </el-table>
        </el-tab-pane>

        <!-- Tab 2: Bifrost -->
        <el-tab-pane label="Bifrost 模型与 Virtual Keys" name="bifrost">
          <div class="section-head">
            <div>
              <div class="section-title">Virtual Keys（独立限流与预算）</div>
              <div class="section-sub">可为不同业务智能体签发专属 Key 并限制可用模型与 RPM</div>
            </div>
            <div class="section-actions">
              <el-button size="small" @click="loadBifrost">刷新</el-button>
              <el-button type="primary" size="small" @click="openVkDialog">
                <el-icon style="margin-right: 4px"><Plus /></el-icon>
                签发 Virtual Key
              </el-button>
            </div>
          </div>

          <el-table :data="virtualKeyList" v-loading="loadingBifrost" class="mb-24">
            <el-table-column prop="name" label="Key 名称" width="180" />
            <el-table-column label="Key 值" min-width="230">
              <template #default="{ row }">
                <span class="mono-chip">{{ maskKey(row.value || row.key || row.id) }}</span>
                <el-button
                  v-if="row.value || row.key"
                  link
                  type="primary"
                  size="small"
                  style="margin-left: 8px"
                  @click="copyText(String(row.value || row.key))"
                >
                  复制
                </el-button>
              </template>
            </el-table-column>
            <el-table-column label="允许模型" min-width="200">
              <template #default="{ row }">
                <div v-if="row.allowed_models?.length || row.models?.length" class="tag-wrap">
                  <el-tag
                    v-for="m in row.allowed_models || row.models || []"
                    :key="m"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    {{ m }}
                  </el-tag>
                </div>
                <span v-else class="muted">全部模型</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag size="small" :type="row.is_active === false ? 'info' : 'success'" effect="light">
                  {{ row.is_active === false ? '停用' : '生效中' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="90" align="right" fixed="right">
              <template #default="{ row }">
                <el-button link type="danger" @click="handleDeleteVk(row.id || row.value)">删除</el-button>
              </template>
            </el-table-column>
            <template #empty>
              <el-empty description="暂无 Virtual Key（若未部署 Bifrost，可忽略此页）" :image-size="56" />
            </template>
          </el-table>

          <div class="section-head">
            <div>
              <div class="section-title">已注册可用模型（Bifrost Gateway）</div>
              <div class="section-sub">
                支持通过 .env（BIFROST_DEFAULT_MODELS / BIFROST_DEFAULT_PROVIDERS_JSON）默认注入与线上热配置，自动与 Bifrost 实时模型合并
              </div>
            </div>
            <div class="section-actions">
              <el-button size="small" @click="loadBifrost">刷新</el-button>
              <el-button size="small" @click="openModelConfigDialog">
                <el-icon style="margin-right: 4px"><Setting /></el-icon>
                配置模型
                <span v-if="configuredModelCount > 0" class="btn-count">{{ configuredModelCount }}</span>
              </el-button>
            </div>
          </div>
          <div class="model-chips">
            <span v-for="item in modelItems" :key="item.id" class="mono-chip model-chip-item">
              <span>{{ item.id }}</span>
              <span
                v-if="item.sources.includes('bifrost') && item.sources.includes('configured')"
                class="model-source-badge both"
                title="来自 Bifrost 实时注册 & 平台配置"
              >
                已同步
              </span>
              <span
                v-else-if="item.sources.includes('configured')"
                class="model-source-badge configured"
                :title="item.providers.length ? `平台配置（${item.providers.join(', ')}）` : '平台配置'"
              >
                配置
              </span>
              <span
                v-else
                class="model-source-badge bifrost"
                title="来自 Bifrost Gateway 实时接口"
              >
                Bifrost
              </span>
            </span>
            <span v-if="modelItems.length === 0" class="muted">
              暂无可用模型，可点击右上角「配置模型」在线添加或通过 .env 注入
            </span>
          </div>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- Dialog 1: 新增 / 编辑 MCP Server -->
    <el-dialog
      v-model="serverDialogVisible"
      :title="isEditingServer ? `编辑 MCP Server：${serverForm.name}` : '新增 MCP Server'"
      width="580px"
    >
      <el-form :model="serverForm" label-position="top" class="form-stack">
        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">基础标识</div>
            <div class="form-section-sub">名称将作为 MCPHub 内部路由键与工具前缀</div>
          </div>

          <el-form-item label="Server 名称" required>
            <el-input
              v-model="serverForm.name"
              :disabled="isEditingServer"
              placeholder="例如 k8s-mcp 或 cmdb-mcp"
            />
          </el-form-item>

          <div class="toggle-row">
            <div>
              <div class="toggle-title">启用此 MCP Server</div>
              <div class="toggle-desc">禁用后将暂停连接并从所属分组的工具列表中隐藏</div>
            </div>
            <el-switch v-model="serverForm.enabled" />
          </div>
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">传输与接入配置</div>
            <div class="form-section-sub">按协议填写远程端点或本地 stdio 子进程启动命令</div>
          </div>

          <el-form-item label="协议类型" required>
            <el-radio-group v-model="serverForm.type">
              <el-radio-button value="streamable-http">streamable-http</el-radio-button>
              <el-radio-button value="sse">sse</el-radio-button>
              <el-radio-button value="stdio">stdio</el-radio-button>
            </el-radio-group>
          </el-form-item>

          <template v-if="serverForm.type !== 'stdio'">
            <el-form-item label="服务 URL" required>
              <el-input
                v-model="serverForm.url"
                placeholder="例如 http://cmdb-mcp.default.svc.cluster.local:8080/mcp"
              />
            </el-form-item>
            <el-form-item label="请求头 JSON">
              <el-input
                v-model="serverForm.headersJson"
                type="textarea"
                :rows="3"
                class="mono-textarea"
                placeholder='{"Authorization": "Bearer xxx"}'
              />
              <div class="field-hint">可选；同名键会覆盖平台默认请求头</div>
            </el-form-item>
          </template>

          <template v-else>
            <el-row :gutter="12">
              <el-col :span="9">
                <el-form-item label="执行命令" required>
                  <el-input v-model="serverForm.command" placeholder="node / python3" />
                </el-form-item>
              </el-col>
              <el-col :span="15">
                <el-form-item label="命令参数">
                  <el-input
                    v-model="serverForm.argsText"
                    placeholder="空格分隔，例如 /app/data/uploads/mcpb/cmdb/server/index.js"
                  />
                </el-form-item>
              </el-col>
            </el-row>
            <el-form-item label="环境变量 JSON">
              <el-input
                v-model="serverForm.envJson"
                type="textarea"
                :rows="4"
                class="mono-textarea"
                placeholder='{"HOST": "http://internal-api:8080", "TOKEN": "xxx"}'
              />
              <div class="field-hint">可选；同名键会覆盖平台默认环境变量</div>
            </el-form-item>
          </template>

          <div v-if="activeDefaultKeysForServerForm.length > 0" class="defaults-hint">
            <span>
              已开启平台自动注入：<code>{{ activeDefaultKeysForServerForm.join(', ') }}</code>
            </span>
            <el-checkbox v-model="serverForm.skipPlatformDefaults" size="small">
              本次跳过默认注入
            </el-checkbox>
          </div>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="serverDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleSaveServer">
          {{ isEditingServer ? '保存并热更新' : '创建' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- Dialog 2: 新建隔离 MCP Group -->
    <el-dialog v-model="groupDialogVisible" title="新建隔离 MCP Group" width="520px">
      <el-form :model="groupForm" label-position="top" class="form-stack">
        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">隔离分组信息</div>
            <div class="form-section-sub">智能体绑定分组后，仅可发现与调用该组内的 MCP 工具</div>
          </div>

          <el-form-item label="分组名称" required>
            <el-input v-model="groupForm.name" placeholder="例如 ops（将映射到 /mcp-hub/mcp/ops）" />
          </el-form-item>
          <el-form-item label="说明">
            <el-input v-model="groupForm.description" placeholder="例如 运维排障智能体专属只读 MCP 组" />
          </el-form-item>
          <el-form-item label="绑定 Servers" required>
            <el-select
              v-model="groupForm.servers"
              multiple
              filterable
              style="width: 100%"
              placeholder="选择纳入此隔离组的 MCP Server"
            >
              <el-option v-for="s in mcpServerList" :key="s.name" :label="s.name" :value="s.name" />
            </el-select>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="groupDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleCreateGroup">创建分组</el-button>
      </template>
    </el-dialog>

    <!-- Dialog 3: 签发 Bifrost Virtual Key -->
    <el-dialog v-model="vkDialogVisible" title="签发 Bifrost Virtual Key" width="540px">
      <el-form :model="vkForm" label-position="top" class="form-stack">
        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">凭证与模型白名单</div>
            <div class="form-section-sub">为单个智能体或业务线签发独立 Key，便于成本归因与权限隔离</div>
          </div>

          <el-form-item label="Key 名称" required>
            <el-input v-model="vkForm.name" placeholder="例如 ops-agent-vk" />
          </el-form-item>
          <el-form-item label="允许模型">
            <el-select
              v-model="vkForm.allowedModels"
              multiple
              filterable
              allow-create
              style="width: 100%"
              placeholder="留空表示不限模型"
            >
              <el-option v-for="m in modelNames" :key="m" :label="m" :value="m" />
            </el-select>
          </el-form-item>
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">预算与限流配额</div>
            <div class="form-section-sub">填 0 表示不限制；周期预算按月重置，限流按分钟窗口计算</div>
          </div>

          <el-row :gutter="14">
            <el-col :span="12">
              <el-form-item label="周期预算 (USD)">
                <el-input-number v-model="vkForm.budgetMaxLimit" :min="0" :step="10" style="width: 100%" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="限流 (RPM)">
                <el-input-number v-model="vkForm.rateLimitRpm" :min="0" :step="10" style="width: 100%" />
              </el-form-item>
            </el-col>
          </el-row>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="vkDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleCreateVk">签发</el-button>
      </template>
    </el-dialog>

    <!-- Dialog 4: 上传并部署离线 MCP 安装包 (.mcpb / .dxt) -->
    <el-dialog v-model="uploadDialogVisible" title="上传离线 MCP 安装包 (.mcpb / .dxt)" width="620px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        class="mb-16"
        title="离线内网环境请上传自包含包（含 manifest.json 及完整 node_modules / Python 依赖），上传后将由 MCPHub 解压落盘并以 stdio 子进程运行。"
      />

      <el-upload
        v-if="!parsedBundle"
        drag
        :auto-upload="false"
        :limit="1"
        accept=".mcpb,.dxt,.zip"
        :on-change="handleBundleFileChange"
        :on-remove="handleBundleFileRemove"
        :file-list="bundleFileList"
      >
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">将 .mcpb / .dxt 安装包拖到此处，或 <em>点击选择文件</em></div>
        <template #tip>
          <div class="el-upload__tip">支持最大 500MB 的 MCPB / DXT 压缩包</div>
        </template>
      </el-upload>

      <template v-else>
        <div class="bundle-meta">
          <div class="bundle-meta-row">
            <strong>{{ parsedBundle.displayName || parsedBundle.name }}</strong>
            <el-tag size="small" type="success" effect="light">v{{ parsedBundle.version }}</el-tag>
            <el-tag size="small" type="info" effect="plain">{{ parsedBundle.serverType }}</el-tag>
          </div>
          <div v-if="parsedBundle.description" class="bundle-meta-desc">
            {{ parsedBundle.description }}
          </div>
          <div v-if="parsedBundle.extractDir" class="bundle-meta-path">
            解压目录：<code>{{ parsedBundle.extractDir }}</code>
          </div>
        </div>

        <el-form :model="deployForm" label-position="top" class="form-stack">
          <div class="form-section">
            <div class="form-section-head">
              <div class="form-section-title">部署与启动参数</div>
            </div>

            <el-form-item label="Server 名称" required>
              <el-input v-model="deployForm.name" placeholder="例如 cmdb-mcp" />
            </el-form-item>

            <template v-if="bundleUserConfigFields.length > 0">
              <div class="sub-form-title">安装包运行参数（user_config）</div>
              <el-form-item
                v-for="field in bundleUserConfigFields"
                :key="field.key"
                :label="field.title || field.key"
                :required="field.required"
              >
                <el-switch
                  v-if="field.type === 'boolean'"
                  v-model="deployForm.userConfig[field.key]"
                />
                <el-input-number
                  v-else-if="field.type === 'number'"
                  v-model="deployForm.userConfig[field.key]"
                  style="width: 100%"
                />
                <el-input
                  v-else
                  v-model="deployForm.userConfig[field.key]"
                  :type="field.sensitive ? 'password' : 'text'"
                  :show-password="field.sensitive"
                  :placeholder="field.description || `请输入 ${field.key}`"
                />
              </el-form-item>
            </template>

            <el-row :gutter="12">
              <el-col :span="8">
                <el-form-item label="执行命令 (command)" required>
                  <el-input v-model="deployForm.command" placeholder="node / python3" />
                </el-form-item>
              </el-col>
              <el-col :span="16">
                <el-form-item label="命令参数 (args，空格分隔)">
                  <el-input v-model="deployForm.argsText" placeholder="${__dirname}/server/index.js" />
                </el-form-item>
              </el-col>
            </el-row>

            <el-form-item label="环境变量 JSON（可选，支持 ${__dirname} 与 ${user_config.xxx}）">
              <el-input
                v-model="deployForm.envJson"
                type="textarea"
                :rows="3"
                class="mono-textarea"
                placeholder='{"API_KEY": "..."}'
              />
            </el-form-item>

            <el-form-item label="部署后自动加入隔离分组（可选）">
              <el-select
                v-model="deployForm.targetGroupId"
                clearable
                filterable
                style="width: 100%"
                placeholder="留空则仅注册 Server，稍后手动分组"
              >
                <el-option
                  v-for="g in mcpGroupList"
                  :key="g.id"
                  :label="g.name"
                  :value="g.id"
                />
              </el-select>
            </el-form-item>

            <div v-if="activeDefaultEnvKeys.length > 0" class="defaults-hint">
              <span>
                部署时将自动注入平台默认环境变量：<code>{{ activeDefaultEnvKeys.join(', ') }}</code>
                （上方环境变量 JSON 中同名键优先）
              </span>
            </div>
          </div>
        </el-form>
      </template>

      <template #footer>
        <el-button @click="uploadDialogVisible = false">取消</el-button>
        <el-button v-if="parsedBundle" @click="resetUploadState">重新选择文件</el-button>
        <el-button
          v-if="!parsedBundle"
          type="primary"
          :loading="uploadingBundle"
          :disabled="!selectedBundleFile"
          @click="handleUploadBundle"
        >
          上传并解析安装包
        </el-button>
        <el-button
          v-else
          type="primary"
          :loading="submitting"
          @click="handleDeployBundle"
        >
          确认部署并启动
        </el-button>
      </template>
    </el-dialog>

    <!-- Dialog 5: 平台级 MCP 默认注入参数 (Host / Token) -->
    <el-dialog v-model="defaultsDialogVisible" title="平台级 MCP 默认注入参数" width="680px">
      <el-form label-position="top" class="form-stack">
        <div class="toggle-row">
          <div>
            <div class="toggle-title">启用平台级自动注入</div>
            <div class="toggle-desc">
              新增、上传或编辑 MCP Server 时自动合并下方公共参数；单个 MCP 手动配置的同名键优先级更高
            </div>
          </div>
          <el-switch v-model="defaultsForm.enabled" />
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">Stdio / 离线安装包默认环境变量（defaultEnv）</div>
            <div class="form-section-sub">自动注入到所有 stdio / .mcpb 子进程的 process.env</div>
          </div>

          <div class="kv-table">
            <div class="kv-table-head">
              <span>变量名 (Key)</span>
              <span>默认值 (Value)</span>
              <span />
            </div>
            <div v-for="(row, idx) in defaultsForm.envRows" :key="`env-${idx}`" class="kv-table-row">
              <el-input v-model="row.key" size="small" placeholder="PLATFORM_HOST / API_TOKEN" />
              <el-input
                v-model="row.value"
                size="small"
                :type="isSensitiveKey(row.key) ? 'password' : 'text'"
                :show-password="isSensitiveKey(row.key)"
                placeholder="默认值"
              />
              <el-button link type="danger" @click="defaultsForm.envRows.splice(idx, 1)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
            <div v-if="defaultsForm.envRows.length === 0" class="kv-table-empty">
              暂无默认环境变量，点击下方按钮添加（如 HOST、TOKEN）
            </div>
            <button type="button" class="kv-table-add" @click="addKvRow(defaultsForm.envRows)">
              <el-icon><Plus /></el-icon>
              <span>添加环境变量</span>
            </button>
          </div>
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">HTTP / SSE 默认请求头（defaultHeaders）</div>
            <div class="form-section-sub">自动注入到所有 streamable-http / sse 远程 MCP 的 HTTP Headers</div>
          </div>

          <div class="kv-table">
            <div class="kv-table-head">
              <span>Header 名</span>
              <span>默认 Header 值</span>
              <span />
            </div>
            <div v-for="(row, idx) in defaultsForm.headerRows" :key="`hdr-${idx}`" class="kv-table-row">
              <el-input v-model="row.key" size="small" placeholder="Authorization / X-Host" />
              <el-input
                v-model="row.value"
                size="small"
                :type="isSensitiveKey(row.key) ? 'password' : 'text'"
                :show-password="isSensitiveKey(row.key)"
                placeholder="默认 Header 值"
              />
              <el-button link type="danger" @click="defaultsForm.headerRows.splice(idx, 1)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
            <div v-if="defaultsForm.headerRows.length === 0" class="kv-table-empty">
              暂无默认请求头，点击下方按钮添加
            </div>
            <button type="button" class="kv-table-add" @click="addKvRow(defaultsForm.headerRows)">
              <el-icon><Plus /></el-icon>
              <span>添加请求头</span>
            </button>
          </div>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-title">同步到已有 Server 时覆盖同名键</div>
            <div class="toggle-desc">关闭状态下执行全量同步时，仅补齐缺失键而不覆盖已有自定义值</div>
          </div>
          <el-switch v-model="defaultsForm.overwriteOnSync" />
        </div>
      </el-form>

      <template #footer>
        <el-button @click="defaultsDialogVisible = false">取消</el-button>
        <el-button :loading="savingDefaults" @click="handleSaveDefaults">仅保存配置</el-button>
        <el-button type="primary" :loading="savingDefaults" @click="handleSaveAndSyncDefaults">
          保存并同步到已有 Server
        </el-button>
      </template>
    </el-dialog>

    <!-- Dialog 6: 平台级可用模型与 Bifrost 上游供应商配置 -->
    <el-dialog v-model="modelConfigDialogVisible" title="配置可用模型与上游供应商" width="720px">
      <el-form label-position="top" class="form-stack">
        <div class="toggle-row">
          <div>
            <div class="toggle-title">启用平台模型目录并合并到可用列表</div>
            <div class="toggle-desc">
              首次启动从 .env 自动种子注入；保存后将持久化覆盖，并支持一键热同步到 Bifrost Gateway
            </div>
          </div>
          <el-switch v-model="modelConfigForm.enabled" />
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">自定义可用模型列表</div>
            <div class="form-section-sub">
              输入模型名后回车或点击添加（支持逗号分隔批量添加），将立即可用于 Virtual Key 与智能体选择
            </div>
          </div>

          <div class="kv-row mb-12">
            <el-input
              v-model="newModelInput"
              placeholder="例如 deepseek-chat, deepseek-reasoner, qwen3-coder"
              @keyup.enter="addCustomModelTags"
            />
            <el-button @click="addCustomModelTags">
              <el-icon style="margin-right: 4px"><Plus /></el-icon>
              添加
            </el-button>
          </div>
          <div class="tag-wrap">
            <el-tag
              v-for="m in modelConfigForm.models"
              :key="m"
              closable
              effect="plain"
              @close="removeCustomModelTag(m)"
            >
              {{ m }}
            </el-tag>
            <span v-if="modelConfigForm.models.length === 0" class="muted">
              暂无自定义模型，可在上方输入添加或在下方向 Bifrost 供应商中声明模型。
            </span>
          </div>
        </div>

        <div class="form-section">
          <div class="kv-header">
            <div>
              <div class="form-section-title">上游模型供应商（支持同步至 Bifrost Gateway）</div>
              <div class="form-section-sub">
                API Key 支持明文密钥或 Bifrost 环境变量引用（如 env.DEEPSEEK_API_KEY）
              </div>
            </div>
            <el-button size="small" @click="addProviderRow">
              <el-icon style="margin-right: 4px"><Plus /></el-icon>
              添加供应商
            </el-button>
          </div>

          <div class="provider-list">
            <div
              v-for="(prov, idx) in modelConfigForm.providers"
              :key="`prov-${idx}`"
              class="provider-card"
            >
              <div class="provider-card-head">
                <div class="provider-card-title">
                  <el-select
                    v-model="prov.provider"
                    filterable
                    allow-create
                    default-first-option
                    size="small"
                    placeholder="Provider（如 openai）"
                    style="width: 150px"
                  >
                    <el-option v-for="opt in providerPresets" :key="opt" :label="opt" :value="opt" />
                  </el-select>
                  <el-input
                    v-model="prov.name"
                    size="small"
                    placeholder="Key 名称，如 deepseek-default"
                    style="width: 190px"
                  />
                </div>
                <div class="provider-card-actions">
                  <el-switch v-model="prov.enabled" size="small" />
                  <el-button link type="danger" @click="modelConfigForm.providers.splice(idx, 1)">
                    <el-icon><Delete /></el-icon>
                  </el-button>
                </div>
              </div>
              <el-row :gutter="10" class="mt-8">
                <el-col :span="12">
                  <el-input
                    v-model="prov.baseUrl"
                    size="small"
                    placeholder="Base URL（可选），如 https://api.deepseek.com"
                  />
                </el-col>
                <el-col :span="12">
                  <el-input
                    v-model="prov.apiKey"
                    size="small"
                    type="password"
                    show-password
                    placeholder="API Key 或 env.DEEPSEEK_API_KEY"
                  />
                </el-col>
              </el-row>
              <div class="mt-8">
                <el-input
                  v-model="prov.modelsText"
                  size="small"
                  placeholder="暴露模型列表（逗号分隔），如 deepseek-chat, deepseek-reasoner"
                />
              </div>
            </div>
            <div v-if="modelConfigForm.providers.length === 0" class="muted">
              暂无上游供应商配置。若只需维护模型名称清单，可仅使用上方「自定义可用模型列表」。
            </div>
          </div>
        </div>
      </el-form>

      <template #footer>
        <div class="dialog-footer-split">
          <el-button link type="warning" :loading="savingModelConfig" @click="handleResetModelConfig">
            重置为 .env 默认
          </el-button>
          <div>
            <el-button @click="modelConfigDialogVisible = false">取消</el-button>
            <el-button :loading="savingModelConfig" @click="handleSaveModelConfig">
              仅保存配置
            </el-button>
            <el-button
              type="primary"
              :loading="savingModelConfig"
              @click="handleSaveAndSyncModelConfig"
            >
              保存并同步到 Bifrost
            </el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- Dialog 7: 对外 MCP 代理接入配置 -->
    <el-dialog
      v-model="externalAccessDialogVisible"
      :title="`对外 MCP 接入 · ${externalAccessTarget.name}`"
      width="620px"
    >
      <div class="form-stack">
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="通过 control-plane 统一代理对外暴露（Streamable HTTP），外部调用将自动记录到 PG Trace（mode = mcp-proxy）。"
        />

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">接入 URL（Streamable HTTP）</div>
            <el-button link type="primary" size="small" @click="copyText(externalAccessUrl)">
              复制 URL
            </el-button>
          </div>
          <div class="endpoint-box">
            <code class="endpoint-code">{{ externalAccessUrl }}</code>
          </div>
        </div>

        <div class="form-section">
          <div class="form-section-head">
            <div class="form-section-title">MCP 客户端 JSON 配置片段</div>
            <el-button link type="primary" size="small" @click="copyText(externalAccessJsonSnippet)">
              一键复制配置
            </el-button>
          </div>
          <pre class="snippet-pre"><code>{{ externalAccessJsonSnippet }}</code></pre>
          <div class="field-hint">
            将 <code>&lt;YOUR_MCP_PROXY_API_KEY&gt;</code> 替换为服务端环境变量
            <code>MCP_HUB_PROXY_KEY_RULES_JSON</code>（推荐，按分组/服务最小授权）或
            <code>MCP_HUB_PROXY_API_KEYS</code> 中配置的密钥；也支持具备 <code>admin</code> /
            <code>operator</code> 角色的平台网关或 SSO 认证令牌。
          </div>
        </div>
      </div>

      <template #footer>
        <el-button @click="externalAccessDialogVisible = false">关闭</el-button>
        <el-button type="primary" @click="copyText(externalAccessJsonSnippet)">
          复制客户端配置
        </el-button>
      </template>
    </el-dialog>

    <!-- Drawer: MCP Server 详情、参数文档与在线调试台 -->
    <McpServerInspectorDrawer
      v-model="inspectorVisible"
      :server="inspectingServer"
      :groups="mcpGroupList"
      @reloaded="loadMcp"
    />
  </div>
</template>

<script setup lang="ts">
import { Delete, Plus, Refresh, Setting, UploadFilled } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox, type UploadFile, type UploadUserFile } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { apiRequest } from '@/api/http';
import McpServerInspectorDrawer, {
  type McpServerRow,
} from '@/components/McpServerInspectorDrawer.vue';

const serviceLabels: Record<string, string> = {
  agentRuntime: 'Agent Runtime',
  mcpHub: 'MCPHub',
  bifrost: 'Bifrost Gateway',
  traceStore: 'PG Trace 观测',
};

const serviceRoles: Record<string, string> = {
  agentRuntime: '多智能体执行内核',
  mcpHub: 'Headless 工具隔离网关',
  bifrost: '私有模型与 Virtual Key',
  traceStore: 'PostgreSQL 全链路审计',
};

const activeTab = ref('mcp');
const loadingMcp = ref(false);
const loadingBifrost = ref(false);
const submitting = ref(false);

const overviewServices = ref<Record<string, { ok: boolean }>>({});
const mcpLoadError = ref('');
const rawServers = ref<unknown>([]);
const rawGroups = ref<unknown>([]);
const rawModels = ref<unknown>([]);
const rawVirtualKeys = ref<unknown>([]);

function extractArray(input: unknown, keys: string[], depth = 0): Record<string, unknown>[] {
  if (depth > 4 || input === null || input === undefined) return [];
  if (Array.isArray(input)) return input as Record<string, unknown>[];
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(obj[k])) return obj[k] as Record<string, unknown>[];
    }
    if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
      return Object.entries(obj.mcpServers as Record<string, unknown>)
        .filter(([, cfg]) => Boolean(cfg) && typeof cfg === 'object' && !Array.isArray(cfg))
        .map(([name, cfg]) => ({ name, ...(cfg as Record<string, unknown>) }));
    }
    for (const nestedKey of ['data', 'result']) {
      const nested = obj[nestedKey];
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        const found = extractArray(nested, keys, depth + 1);
        if (found.length > 0) return found;
      }
    }
  }
  return [];
}

interface McpDefaultsState {
  enabled: boolean;
  defaultEnv: Record<string, string>;
  defaultHeaders: Record<string, string>;
  updatedAt?: string;
}

const mcpDefaults = ref<McpDefaultsState>({
  enabled: true,
  defaultEnv: {},
  defaultHeaders: {},
});

const platformDefaultCount = computed(
  () =>
    Object.keys(mcpDefaults.value.defaultEnv).length +
    Object.keys(mcpDefaults.value.defaultHeaders).length,
);

const activeDefaultEnvKeys = computed(() =>
  mcpDefaults.value.enabled ? Object.keys(mcpDefaults.value.defaultEnv) : [],
);

const activeDefaultHeaderKeys = computed(() =>
  mcpDefaults.value.enabled ? Object.keys(mcpDefaults.value.defaultHeaders) : [],
);

const mcpServerList = computed(() =>
  extractArray(rawServers.value, ['allServers', 'data', 'servers', 'items']).map((s) => {
    const cfg = (s.config && typeof s.config === 'object' ? s.config : s) as Record<
      string,
      unknown
    >;
    const url = typeof cfg.url === 'string' ? cfg.url : typeof s.url === 'string' ? s.url : undefined;
    const command =
      typeof cfg.command === 'string'
        ? cfg.command
        : typeof s.command === 'string'
          ? s.command
          : undefined;
    const args = Array.isArray(cfg.args)
      ? (cfg.args as string[])
      : Array.isArray(s.args)
        ? (s.args as string[])
        : [];
    const env =
      cfg.env && typeof cfg.env === 'object'
        ? (cfg.env as Record<string, string>)
        : s.env && typeof s.env === 'object'
          ? (s.env as Record<string, string>)
          : undefined;
    const headers =
      cfg.headers && typeof cfg.headers === 'object'
        ? (cfg.headers as Record<string, string>)
        : s.headers && typeof s.headers === 'object'
          ? (s.headers as Record<string, string>)
          : undefined;
    return {
      name: String(s.name ?? s.id ?? ''),
      type: String(cfg.type ?? s.type ?? (url ? 'streamable-http' : 'stdio')),
      url,
      command,
      args,
      env,
      headers,
      enabled: cfg.enabled !== false && s.enabled !== false,
      status: typeof s.status === 'string' ? s.status : undefined,
      error: typeof s.error === 'string' ? s.error : undefined,
      tools: Array.isArray(s.tools) ? s.tools : [],
      prompts: Array.isArray(s.prompts) ? s.prompts : [],
      resources: Array.isArray(s.resources) ? s.resources : [],
    } satisfies McpServerRow;
  }),
);

const inspectorVisible = ref(false);
const inspectingServer = ref<McpServerRow | null>(null);

function openServerInspector(row: McpServerRow) {
  inspectingServer.value = row;
  inspectorVisible.value = true;
}

function mcpConnLabel(row: McpServerRow): string {
  const st = (row.status ?? '').toLowerCase();
  if (st === 'connected' || st === 'online' || st === 'ready') return '已连接';
  if (st === 'connecting' || st === 'initializing') return '连接中';
  if (st === 'disconnected' || st === 'error' || st === 'failed') return '未连接';
  return row.enabled === false ? '已禁用' : '已启用';
}

function mcpConnTagType(row: McpServerRow): 'success' | 'warning' | 'danger' | 'info' {
  const st = (row.status ?? '').toLowerCase();
  if (st === 'connected' || st === 'online' || st === 'ready') return 'success';
  if (st === 'connecting' || st === 'initializing') return 'warning';
  if (st === 'disconnected' || st === 'error' || st === 'failed') return 'danger';
  return row.enabled === false ? 'info' : 'success';
}

const mcpGroupList = computed(() =>
  extractArray(rawGroups.value, ['data', 'groups', 'items']).map((g) => ({
    id: String(g.id ?? g.name ?? ''),
    name: String(g.name ?? g.id ?? ''),
    description: typeof g.description === 'string' ? g.description : '',
    servers: Array.isArray(g.servers) ? g.servers : [],
  })),
);

const virtualKeyList = computed(() =>
  extractArray(rawVirtualKeys.value, ['virtual_keys', 'data', 'keys', 'items']),
);

interface ModelProviderItem {
  provider: string;
  name: string;
  baseUrl?: string;
  apiKey?: string;
  models: string[];
  weight?: number;
  timeoutSeconds?: number;
  maxRetries?: number;
  enabled: boolean;
}

interface ModelCatalogState {
  enabled: boolean;
  models: string[];
  providers: ModelProviderItem[];
  updatedAt?: string;
  hasPersistedOverride?: boolean;
  envSeedCount?: number;
}

interface MergedModelViewItem {
  id: string;
  sources: Array<'bifrost' | 'configured'>;
  providers: string[];
}

const modelConfig = ref<ModelCatalogState>({
  enabled: true,
  models: [],
  providers: [],
});

const configuredModelCount = computed(() => {
  const set = new Set<string>(modelConfig.value.models);
  for (const p of modelConfig.value.providers) {
    if (!p.enabled) continue;
    for (const m of p.models) set.add(m);
  }
  return set.size;
});

const modelItems = computed<MergedModelViewItem[]>(() => {
  const raw = rawModels.value;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.items)) {
      return (obj.items as Array<Record<string, unknown>>)
        .map((item) => ({
          id: String(item.id ?? item.name ?? item.model ?? '').trim(),
          sources: Array.isArray(item.sources)
            ? (item.sources as Array<'bifrost' | 'configured'>)
            : (['bifrost'] as Array<'bifrost' | 'configured'>),
          providers: Array.isArray(item.providers) ? (item.providers as string[]) : [],
        }))
        .filter((i) => Boolean(i.id));
    }
  }
  const arr = extractArray(raw, ['models', 'data', 'items']);
  return arr
    .map((item) => ({
      id: typeof item === 'string' ? item : String(item.id ?? item.name ?? item.model ?? ''),
      sources: ['bifrost'] as Array<'bifrost' | 'configured'>,
      providers: [],
    }))
    .filter((i) => Boolean(i.id));
});

const modelNames = computed(() => modelItems.value.map((i) => i.id));

function maskKey(val: unknown): string {
  const str = String(val ?? '');
  if (str.length <= 12) return str || '-';
  return `${str.slice(0, 8)}...****...${str.slice(-4)}`;
}

async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
  ElMessage.success('已复制到剪贴板');
}

const externalAccessDialogVisible = ref(false);
const externalAccessTarget = reactive<{ kind: 'groups' | 'servers'; name: string }>({
  kind: 'groups',
  name: '',
});

function buildExternalMcpUrl(kind: 'groups' | 'servers', target: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://<your-host>';
  return `${origin}/api/mcp/hub/${kind}/${encodeURIComponent(target)}`;
}

const externalAccessUrl = computed(() =>
  externalAccessTarget.name
    ? buildExternalMcpUrl(externalAccessTarget.kind, externalAccessTarget.name)
    : '',
);

const externalAccessJsonSnippet = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        [externalAccessTarget.name || 'mcp-service']: {
          type: 'http',
          url: externalAccessUrl.value,
          headers: {
            Authorization: 'Bearer <YOUR_MCP_PROXY_API_KEY>',
          },
        },
      },
    },
    null,
    2,
  ),
);

function openExternalAccess(kind: 'groups' | 'servers', name: string) {
  externalAccessTarget.kind = kind;
  externalAccessTarget.name = name;
  externalAccessDialogVisible.value = true;
}

async function loadOverview() {
  try {
    const res = await apiRequest<{ services: Record<string, { ok: boolean }> }>(
      '/api/platform/overview',
    );
    overviewServices.value = res.services ?? {};
  } catch {
    overviewServices.value = {};
  }
}

async function loadMcp() {
  loadingMcp.value = true;
  mcpLoadError.value = '';
  try {
    const errors: string[] = [];
    const [servers, groups, defaults] = await Promise.all([
      apiRequest('/api/platform/mcp/servers').catch((err: unknown) => {
        errors.push(err instanceof Error ? err.message : String(err));
        return [];
      }),
      apiRequest('/api/platform/mcp/groups').catch((err: unknown) => {
        errors.push(err instanceof Error ? err.message : String(err));
        return [];
      }),
      apiRequest<McpDefaultsState>('/api/platform/mcp/defaults').catch(
        (): McpDefaultsState => ({
          enabled: true,
          defaultEnv: {},
          defaultHeaders: {},
        }),
      ),
    ]);
    if (errors.length > 0) {
      mcpLoadError.value = errors[0];
    }
    rawServers.value = servers;
    rawGroups.value = groups;
    mcpDefaults.value = {
      enabled: defaults?.enabled !== false,
      defaultEnv: defaults?.defaultEnv ?? {},
      defaultHeaders: defaults?.defaultHeaders ?? {},
      updatedAt: defaults?.updatedAt,
    };
  } finally {
    loadingMcp.value = false;
  }
}

async function loadBifrost() {
  loadingBifrost.value = true;
  try {
    const [m, vk, cfg] = await Promise.all([
      apiRequest('/api/platform/models').catch(() => []),
      apiRequest('/api/platform/models/virtual-keys').catch(() => []),
      apiRequest<ModelCatalogState>('/api/platform/models/config').catch(
        (): ModelCatalogState => ({
          enabled: true,
          models: [],
          providers: [],
        }),
      ),
    ]);
    rawModels.value = m;
    rawVirtualKeys.value = vk;
    modelConfig.value = {
      enabled: cfg?.enabled !== false,
      models: Array.isArray(cfg?.models) ? cfg.models : [],
      providers: Array.isArray(cfg?.providers) ? cfg.providers : [],
      updatedAt: cfg?.updatedAt,
      hasPersistedOverride: cfg?.hasPersistedOverride,
      envSeedCount: cfg?.envSeedCount,
    };
  } finally {
    loadingBifrost.value = false;
  }
}

async function reloadAll() {
  await Promise.all([loadOverview(), loadMcp(), loadBifrost()]);
}

const serverDialogVisible = ref(false);
const isEditingServer = ref(false);
const serverForm = reactive({
  name: '',
  type: 'streamable-http',
  enabled: true,
  url: '',
  headersJson: '',
  command: '',
  argsText: '',
  envJson: '',
  skipPlatformDefaults: false,
});

const activeDefaultKeysForServerForm = computed(() =>
  serverForm.type === 'stdio' ? activeDefaultEnvKeys.value : activeDefaultHeaderKeys.value,
);

function openServerDialog() {
  isEditingServer.value = false;
  Object.assign(serverForm, {
    name: '',
    type: 'streamable-http',
    enabled: true,
    url: '',
    headersJson: '',
    command: '',
    argsText: '',
    envJson: '',
    skipPlatformDefaults: false,
  });
  serverDialogVisible.value = true;
}

function openEditServerDialog(row: {
  name: string;
  type: string;
  enabled: boolean;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
}) {
  isEditingServer.value = true;
  Object.assign(serverForm, {
    name: row.name,
    type: row.type || (row.url ? 'streamable-http' : 'stdio'),
    enabled: row.enabled !== false,
    url: row.url ?? '',
    headersJson:
      row.headers && Object.keys(row.headers).length > 0
        ? JSON.stringify(row.headers, null, 2)
        : '',
    command: row.command ?? '',
    argsText: (row.args ?? []).join(' '),
    envJson:
      row.env && Object.keys(row.env).length > 0 ? JSON.stringify(row.env, null, 2) : '',
    skipPlatformDefaults: false,
  });
  serverDialogVisible.value = true;
}

async function handleSaveServer() {
  if (!serverForm.name.trim()) {
    ElMessage.warning('请输入 Server 名称');
    return;
  }
  const config: Record<string, unknown> = {
    type: serverForm.type,
    enabled: serverForm.enabled,
  };
  if (serverForm.type === 'stdio') {
    if (!serverForm.command.trim()) {
      ElMessage.warning('请输入执行命令');
      return;
    }
    config.command = serverForm.command.trim();
    config.args = serverForm.argsText.trim() ? serverForm.argsText.trim().split(/\s+/) : [];
    if (serverForm.envJson.trim()) {
      try {
        config.env = JSON.parse(serverForm.envJson);
      } catch {
        ElMessage.error('环境变量 JSON 格式不合法');
        return;
      }
    }
  } else {
    if (!serverForm.url.trim()) {
      ElMessage.warning('请输入服务 URL');
      return;
    }
    config.url = serverForm.url.trim();
    if (serverForm.headersJson.trim()) {
      try {
        config.headers = JSON.parse(serverForm.headersJson);
      } catch {
        ElMessage.error('请求头 JSON 格式不合法');
        return;
      }
    }
  }

  submitting.value = true;
  try {
    const serverName = serverForm.name.trim();
    if (isEditingServer.value) {
      await apiRequest(`/api/platform/mcp/servers/${encodeURIComponent(serverName)}`, {
        method: 'PUT',
        body: {
          config,
          skipPlatformDefaults: serverForm.skipPlatformDefaults,
        },
      });
      ElMessage.success(`MCP Server "${serverName}" 配置已热更新`);
    } else {
      await apiRequest('/api/platform/mcp/servers', {
        method: 'POST',
        body: {
          name: serverName,
          config,
          skipPlatformDefaults: serverForm.skipPlatformDefaults,
        },
      });
      ElMessage.success('MCP Server 创建成功');
    }
    serverDialogVisible.value = false;
    await loadMcp();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    submitting.value = false;
  }
}

// ==================== 平台级 MCP 默认注入参数 (Host / Token) ====================

interface KvRow {
  key: string;
  value: string;
}

const defaultsDialogVisible = ref(false);
const savingDefaults = ref(false);
const defaultsForm = reactive({
  enabled: true,
  envRows: [] as KvRow[],
  headerRows: [] as KvRow[],
  overwriteOnSync: false,
});

function isSensitiveKey(key: string): boolean {
  return /(token|secret|password|passwd|apikey|api_key|auth|credential)/i.test(key);
}

function addKvRow(rows: KvRow[]) {
  rows.push({ key: '', value: '' });
}

function recordToRows(rec: Record<string, string>): KvRow[] {
  return Object.entries(rec).map(([key, value]) => ({ key, value }));
}

function rowsToRecord(rows: KvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    out[k] = r.value;
  }
  return out;
}

function openDefaultsDialog() {
  defaultsForm.enabled = mcpDefaults.value.enabled;
  defaultsForm.envRows = recordToRows(mcpDefaults.value.defaultEnv);
  defaultsForm.headerRows = recordToRows(mcpDefaults.value.defaultHeaders);
  defaultsForm.overwriteOnSync = false;
  defaultsDialogVisible.value = true;
}

async function persistDefaults(): Promise<void> {
  const saved = await apiRequest<McpDefaultsState>('/api/platform/mcp/defaults', {
    method: 'PUT',
    body: {
      enabled: defaultsForm.enabled,
      defaultEnv: rowsToRecord(defaultsForm.envRows),
      defaultHeaders: rowsToRecord(defaultsForm.headerRows),
    },
  });
  mcpDefaults.value = {
    enabled: saved?.enabled !== false,
    defaultEnv: saved?.defaultEnv ?? {},
    defaultHeaders: saved?.defaultHeaders ?? {},
    updatedAt: saved?.updatedAt,
  };
}

async function handleSaveDefaults() {
  savingDefaults.value = true;
  try {
    await persistDefaults();
    ElMessage.success('平台级默认注入参数已保存（后续新建/部署/编辑自动生效）');
    defaultsDialogVisible.value = false;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    savingDefaults.value = false;
  }
}

async function handleSaveAndSyncDefaults() {
  savingDefaults.value = true;
  try {
    await persistDefaults();
    const res = await apiRequest<{
      total: number;
      updated: string[];
      failed: Array<{ name: string; error: string }>;
    }>('/api/platform/mcp/defaults/sync-all', {
      method: 'POST',
      body: { overwriteExisting: defaultsForm.overwriteOnSync },
    });
    defaultsDialogVisible.value = false;
    await loadMcp();
    if (res.failed.length > 0) {
      ElMessage.warning(
        `已保存默认配置，同步完成：成功 ${res.updated.length}/${res.total}，失败 ${res.failed.length} 项`,
      );
    } else {
      ElMessage.success(`已保存默认配置，并同步更新 ${res.updated.length} 个 MCP Server`);
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存或同步失败');
  } finally {
    savingDefaults.value = false;
  }
}

async function handleDeleteServer(name: string) {
  await ElMessageBox.confirm(`确认删除 MCP Server "${name}" 吗？`, '确认删除', { type: 'warning' });
  await apiRequest(`/api/platform/mcp/servers/${encodeURIComponent(name)}`, { method: 'DELETE' });
  ElMessage.success('已删除');
  await loadMcp();
}

const groupDialogVisible = ref(false);
const groupForm = reactive({
  name: '',
  description: '',
  servers: [] as string[],
});

function openGroupDialog() {
  Object.assign(groupForm, { name: '', description: '', servers: [] });
  groupDialogVisible.value = true;
}

async function handleCreateGroup() {
  if (!groupForm.name.trim() || groupForm.servers.length === 0) {
    ElMessage.warning('请填写分组名称并至少选择一个 MCP Server');
    return;
  }
  submitting.value = true;
  try {
    await apiRequest('/api/platform/mcp/groups', {
      method: 'POST',
      body: {
        name: groupForm.name.trim(),
        description: groupForm.description.trim() || undefined,
        servers: groupForm.servers,
      },
    });
    ElMessage.success('隔离分组创建成功');
    groupDialogVisible.value = false;
    await loadMcp();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '创建失败');
  } finally {
    submitting.value = false;
  }
}

async function handleDeleteGroup(id: string) {
  await ElMessageBox.confirm(`确认删除隔离分组 "${id}" 吗？`, '确认删除', { type: 'warning' });
  await apiRequest(`/api/platform/mcp/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
  ElMessage.success('已删除');
  await loadMcp();
}

const vkDialogVisible = ref(false);
const vkForm = reactive({
  name: '',
  allowedModels: [] as string[],
  budgetMaxLimit: 0,
  rateLimitRpm: 0,
});

function openVkDialog() {
  Object.assign(vkForm, { name: '', allowedModels: [], budgetMaxLimit: 0, rateLimitRpm: 0 });
  vkDialogVisible.value = true;
}

async function handleCreateVk() {
  if (!vkForm.name.trim()) {
    ElMessage.warning('请输入 Virtual Key 名称');
    return;
  }
  const body: Record<string, unknown> = {
    name: vkForm.name.trim(),
    is_active: true,
  };
  if (vkForm.allowedModels.length > 0) {
    body.allowed_models = vkForm.allowedModels;
  }
  if (vkForm.budgetMaxLimit > 0) {
    body.budget = { max_limit: vkForm.budgetMaxLimit, reset_duration: '1M' };
  }
  if (vkForm.rateLimitRpm > 0) {
    body.rate_limit = { request_max_limit: vkForm.rateLimitRpm, request_reset_duration: '1m' };
  }

  submitting.value = true;
  try {
    const created = await apiRequest<Record<string, unknown>>('/api/platform/models/virtual-keys', {
      method: 'POST',
      body,
    });
    const newKey = String(created.value ?? created.key ?? '');
    vkDialogVisible.value = false;
    if (newKey) {
      await ElMessageBox.alert(
        `新签发的 Virtual Key：${newKey}（可复制到智能体配置中的 Bifrost Virtual Key 字段）`,
        '签发成功',
        { confirmButtonText: '复制并关闭' },
      );
      await navigator.clipboard.writeText(newKey).catch(() => undefined);
    } else {
      ElMessage.success('Virtual Key 签发成功');
    }
    await loadBifrost();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '签发失败');
  } finally {
    submitting.value = false;
  }
}

async function handleDeleteVk(id: string) {
  await ElMessageBox.confirm(`确认删除 Virtual Key "${id}" 吗？`, '确认删除', { type: 'warning' });
  await apiRequest(`/api/platform/models/virtual-keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  ElMessage.success('已删除');
  await loadBifrost();
}

// ==================== 离线 MCP 安装包 (.mcpb / .dxt) 上传与部署 ====================

interface BundleUserConfigField {
  key: string;
  type: 'string' | 'number' | 'boolean';
  title?: string;
  description?: string;
  required?: boolean;
  sensitive?: boolean;
  default?: unknown;
}

interface ParsedMcpbBundle {
  name: string;
  displayName?: string;
  version: string;
  description?: string;
  serverType: string;
  extractDir: string;
  userConfigFields: BundleUserConfigField[];
}

const uploadDialogVisible = ref(false);
const uploadingBundle = ref(false);
const selectedBundleFile = ref<File | null>(null);
const bundleFileList = ref<UploadUserFile[]>([]);
const parsedBundle = ref<ParsedMcpbBundle | null>(null);

const deployForm = reactive({
  name: '',
  command: '',
  argsText: '',
  envJson: '',
  targetGroupId: '',
  userConfig: {} as Record<string, unknown>,
});

const bundleUserConfigFields = computed(() => parsedBundle.value?.userConfigFields ?? []);

function resetUploadState() {
  selectedBundleFile.value = null;
  bundleFileList.value = [];
  parsedBundle.value = null;
  Object.assign(deployForm, {
    name: '',
    command: '',
    argsText: '',
    envJson: '',
    targetGroupId: '',
    userConfig: {},
  });
}

function openUploadDialog() {
  resetUploadState();
  uploadDialogVisible.value = true;
}

function handleBundleFileChange(uploadFile: UploadFile) {
  selectedBundleFile.value = uploadFile.raw ?? null;
  bundleFileList.value = uploadFile.raw ? [uploadFile] : [];
}

function handleBundleFileRemove() {
  selectedBundleFile.value = null;
  bundleFileList.value = [];
}

function substituteTemplateVars(
  value: string,
  extractDir: string,
  userConfig: Record<string, unknown>,
): string {
  let out = value.replaceAll('${__dirname}', extractDir);
  for (const [k, v] of Object.entries(userConfig)) {
    if (v !== undefined && v !== null) {
      out = out.replaceAll('${user_config.' + k + '}', String(v));
    }
  }
  return out;
}

async function handleUploadBundle() {
  if (!selectedBundleFile.value) {
    ElMessage.warning('请先选择 .mcpb 或 .dxt 安装包');
    return;
  }
  const formData = new FormData();
  formData.append('mcpbFile', selectedBundleFile.value);

  uploadingBundle.value = true;
  try {
    const raw = await apiRequest<Record<string, unknown>>('/api/platform/mcp/packages/upload', {
      method: 'POST',
      body: formData,
    });
    const payload = (raw?.data && typeof raw.data === 'object' ? raw.data : raw) as Record<
      string,
      unknown
    >;
    const manifest = (payload?.manifest ?? payload ?? {}) as Record<string, unknown>;
    const extractDir = String(
      payload?.extractDir ?? payload?.extractedDir ?? payload?.extractPath ?? payload?.path ?? '',
    );

    const serverMeta = (manifest.server ?? {}) as Record<string, unknown>;
    const mcpConfig = (serverMeta.mcp_config ?? {}) as Record<string, unknown>;
    const serverType = String(serverMeta.type ?? 'node');
    const entryPoint = typeof serverMeta.entry_point === 'string' ? serverMeta.entry_point : '';

    const rawUserConfig = (manifest.user_config ?? {}) as Record<string, Record<string, unknown>>;
    const userConfigFields: BundleUserConfigField[] = Object.entries(rawUserConfig).map(
      ([key, spec]) => ({
        key,
        type: spec?.type === 'boolean' ? 'boolean' : spec?.type === 'number' ? 'number' : 'string',
        title: typeof spec?.title === 'string' ? spec.title : undefined,
        description: typeof spec?.description === 'string' ? spec.description : undefined,
        required: Boolean(spec?.required),
        sensitive: Boolean(spec?.sensitive),
        default: spec?.default,
      }),
    );

    const initialUserConfig: Record<string, unknown> = {};
    for (const f of userConfigFields) {
      if (f.default !== undefined) {
        initialUserConfig[f.key] = f.default;
      } else if (f.type === 'boolean') {
        initialUserConfig[f.key] = false;
      } else if (f.type === 'number') {
        initialUserConfig[f.key] = 0;
      } else {
        initialUserConfig[f.key] = '';
      }
    }

    const pkgName = String(
      manifest.name ?? selectedBundleFile.value.name.replace(/\.(mcpb|dxt|zip)$/i, ''),
    );
    const defaultCommand =
      typeof mcpConfig.command === 'string' && mcpConfig.command.trim()
        ? mcpConfig.command.trim()
        : serverType === 'python'
          ? 'python3'
          : 'node';
    const defaultArgs = Array.isArray(mcpConfig.args)
      ? (mcpConfig.args as unknown[]).map((a) => String(a))
      : entryPoint
        ? ['${__dirname}/' + entryPoint.replace(/^\.?\//, '')]
        : [];
    const defaultEnv =
      mcpConfig.env && typeof mcpConfig.env === 'object' ? mcpConfig.env : undefined;

    parsedBundle.value = {
      name: pkgName,
      displayName: typeof manifest.display_name === 'string' ? manifest.display_name : undefined,
      version: String(manifest.version ?? '0.0.0'),
      description: typeof manifest.description === 'string' ? manifest.description : undefined,
      serverType,
      extractDir,
      userConfigFields,
    };

    Object.assign(deployForm, {
      name: pkgName,
      command: defaultCommand,
      argsText: defaultArgs.join(' '),
      envJson: defaultEnv ? JSON.stringify(defaultEnv, null, 2) : '',
      targetGroupId: '',
      userConfig: initialUserConfig,
    });

    ElMessage.success('安装包已上传并解析完成，请确认配置后点击部署');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '上传或解析安装包失败');
  } finally {
    uploadingBundle.value = false;
  }
}

async function handleDeployBundle() {
  if (!parsedBundle.value) return;
  if (!deployForm.name.trim() || !deployForm.command.trim()) {
    ElMessage.warning('请填写 Server 名称与执行命令');
    return;
  }
  for (const field of bundleUserConfigFields.value) {
    const val = deployForm.userConfig[field.key];
    if (field.required && (val === undefined || val === null || val === '')) {
      ElMessage.warning(`请填写必填运行参数：${field.title || field.key}`);
      return;
    }
  }

  const extractDir = parsedBundle.value.extractDir;
  const command = substituteTemplateVars(deployForm.command.trim(), extractDir, deployForm.userConfig);
  const args = deployForm.argsText.trim()
    ? deployForm.argsText
        .trim()
        .split(/\s+/)
        .map((a) => substituteTemplateVars(a, extractDir, deployForm.userConfig))
    : [];

  let env: Record<string, string> | undefined;
  if (deployForm.envJson.trim()) {
    try {
      const parsedEnv = JSON.parse(deployForm.envJson) as Record<string, unknown>;
      env = {};
      for (const [k, v] of Object.entries(parsedEnv)) {
        env[k] = substituteTemplateVars(String(v ?? ''), extractDir, deployForm.userConfig);
      }
    } catch {
      ElMessage.error('环境变量 JSON 格式不合法');
      return;
    }
  }

  const serverName = deployForm.name.trim();
  const config: Record<string, unknown> = {
    type: 'stdio',
    command,
    args,
    enabled: true,
  };
  if (env && Object.keys(env).length > 0) {
    config.env = env;
  }

  submitting.value = true;
  try {
    await apiRequest('/api/platform/mcp/servers', {
      method: 'POST',
      body: { name: serverName, config },
    });

    if (deployForm.targetGroupId) {
      const group = mcpGroupList.value.find((g) => g.id === deployForm.targetGroupId);
      if (group) {
        const existingNames = (group.servers || [])
          .map((s) => (typeof s === 'string' ? s : String((s as Record<string, unknown>).name ?? '')))
          .filter(Boolean);
        const mergedServers = Array.from(new Set([...existingNames, serverName]));
        await apiRequest(`/api/platform/mcp/groups/${encodeURIComponent(group.id)}`, {
          method: 'PUT',
          body: {
            name: group.name,
            description: group.description || undefined,
            servers: mergedServers,
          },
        });
      }
    }

    ElMessage.success(`MCP 安装包 "${serverName}" 已部署并启动`);
    uploadDialogVisible.value = false;
    await loadMcp();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '部署失败');
  } finally {
    submitting.value = false;
  }
}

// ==================== 平台级可用模型与 Bifrost 上游供应商配置 ====================

interface ProviderFormRow {
  provider: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  modelsText: string;
  enabled: boolean;
}

const providerPresets = ['openai', 'anthropic', 'deepseek', 'ollama', 'vllm', 'azure', 'gemini'];
const modelConfigDialogVisible = ref(false);
const savingModelConfig = ref(false);
const newModelInput = ref('');
const modelConfigForm = reactive({
  enabled: true,
  models: [] as string[],
  providers: [] as ProviderFormRow[],
});

function splitModelInput(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\n,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function openModelConfigDialog() {
  modelConfigForm.enabled = modelConfig.value.enabled;
  modelConfigForm.models = [...modelConfig.value.models];
  modelConfigForm.providers = modelConfig.value.providers.map((p) => ({
    provider: p.provider,
    name: p.name,
    baseUrl: p.baseUrl ?? '',
    apiKey: p.apiKey ?? '',
    modelsText: (p.models ?? []).join(', '),
    enabled: p.enabled !== false,
  }));
  newModelInput.value = '';
  modelConfigDialogVisible.value = true;
}

function addCustomModelTags() {
  const additions = splitModelInput(newModelInput.value);
  if (additions.length === 0) return;
  for (const m of additions) {
    if (!modelConfigForm.models.includes(m)) {
      modelConfigForm.models.push(m);
    }
  }
  newModelInput.value = '';
}

function removeCustomModelTag(model: string) {
  modelConfigForm.models = modelConfigForm.models.filter((m) => m !== model);
}

function addProviderRow() {
  modelConfigForm.providers.push({
    provider: 'openai',
    name: `provider-${modelConfigForm.providers.length + 1}`,
    baseUrl: '',
    apiKey: '',
    modelsText: '',
    enabled: true,
  });
}

function buildModelConfigPayload(syncToBifrost: boolean) {
  if (newModelInput.value.trim()) {
    addCustomModelTags();
  }
  return {
    enabled: modelConfigForm.enabled,
    models: [...modelConfigForm.models],
    providers: modelConfigForm.providers
      .filter((p) => p.provider.trim())
      .map((p) => ({
        provider: p.provider.trim(),
        name: p.name.trim() || `${p.provider.trim()}-default`,
        baseUrl: p.baseUrl.trim() || undefined,
        apiKey: p.apiKey.trim() || undefined,
        models: splitModelInput(p.modelsText),
        enabled: p.enabled,
      })),
    syncToBifrost,
  };
}

async function handleSaveModelConfig() {
  savingModelConfig.value = true;
  try {
    await apiRequest('/api/platform/models/config', {
      method: 'PUT',
      body: buildModelConfigPayload(false),
    });
    ElMessage.success('可用模型配置已保存并生效');
    modelConfigDialogVisible.value = false;
    await loadBifrost();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存模型配置失败');
  } finally {
    savingModelConfig.value = false;
  }
}

async function handleSaveAndSyncModelConfig() {
  savingModelConfig.value = true;
  try {
    const res = await apiRequest<{
      config: ModelCatalogState;
      bifrostSync?: {
        total: number;
        synced: string[];
        failed: Array<{ provider: string; error: string }>;
      };
    }>('/api/platform/models/config', {
      method: 'PUT',
      body: buildModelConfigPayload(true),
    });
    modelConfigDialogVisible.value = false;
    await loadBifrost();
    const sync = res.bifrostSync;
    if (!sync || sync.total === 0) {
      ElMessage.success('模型配置已保存（未配置上游供应商，跳过 Bifrost 同步）');
    } else if (sync.failed.length > 0) {
      ElMessage.warning(
        `模型配置已保存；同步 Bifrost：成功 ${sync.synced.length}/${sync.total}，失败 ${sync.failed.length} 项（${sync.failed[0]?.error ?? ''}）`,
      );
    } else {
      ElMessage.success(`模型配置已保存，并成功同步 ${sync.synced.length} 个供应商到 Bifrost`);
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存或同步失败');
  } finally {
    savingModelConfig.value = false;
  }
}

async function handleResetModelConfig() {
  await ElMessageBox.confirm(
    '确认清除线上覆盖配置并恢复为 .env 默认注入的模型种子吗？',
    '重置为 .env 默认',
    { type: 'warning' },
  );
  savingModelConfig.value = true;
  try {
    await apiRequest('/api/platform/models/config/reset', { method: 'POST' });
    ElMessage.success('已恢复为 .env 默认注入的模型配置');
    modelConfigDialogVisible.value = false;
    await loadBifrost();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '重置失败');
  } finally {
    savingModelConfig.value = false;
  }
}

onMounted(reloadAll);
</script>

<style scoped>
/* Unified 4-Engine Health Strip */
.engine-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
}

@media (max-width: 960px) {
  .engine-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.engine-card {
  padding: 15px 18px;
  border-right: 1px solid var(--border-subtle);
  transition: background 0.14s ease;
}

.engine-card:last-child {
  border-right: none;
}

.engine-card:hover {
  background: var(--bg-canvas);
}

.engine-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.engine-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.engine-bottom {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.engine-state {
  font-size: 12.5px;
  font-weight: 600;
}
.engine-state.ok {
  color: var(--success);
}
.engine-state.down {
  color: var(--text-muted);
}

.engine-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.btn-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  margin-left: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.mb-24 {
  margin-bottom: 24px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.section-sub {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.section-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}

.row-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.tag-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.endpoint-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--text-regular);
}

.model-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 0;
}

.muted {
  color: var(--text-muted);
  font-size: 12.5px;
}

.mb-16 {
  margin-bottom: 16px;
}

.bundle-meta {
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  margin-bottom: 14px;
}

.bundle-meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.bundle-meta-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  margin-top: 4px;
}

.bundle-meta-path {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 6px;
  word-break: break-all;
}

.sub-form-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 8px 0 10px;
}

.defaults-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 4px;
}

.kv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.kv-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mb-12 {
  margin-bottom: 12px;
}

.mt-8 {
  margin-top: 8px;
}

.model-chip-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.model-source-badge {
  font-size: 10.5px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
  font-family: inherit;
}

.model-source-badge.bifrost {
  background: #f0fdf4;
  color: #15803d;
}

.model-source-badge.configured {
  background: var(--bg-subtle);
  color: var(--text-secondary);
}

.model-source-badge.both {
  background: #f0fdf4;
  color: #15803d;
}

.provider-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.provider-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 12px;
  background: var(--bg-surface);
}

.provider-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.provider-card-title,
.provider-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dialog-footer-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.external-url-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.external-url-cell .endpoint-code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.endpoint-box {
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  word-break: break-all;
}

.snippet-pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: #18181b;
  color: #e4e4e7;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
  overflow-x: auto;
  border: 1px solid #27272a;
}

.snippet-pre code {
  background: transparent;
  border: none;
  padding: 0;
  color: inherit;
  font-size: inherit;
}
</style>
