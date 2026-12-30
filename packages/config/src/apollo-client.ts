import { create, type AxiosInstance, type AxiosResponse } from 'axios';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { JSON_SCHEMA, load as loadYaml } from 'js-yaml';
import type { BootstrapConfig } from './bootstrap-config';
import {
  asConfigObject,
  deepMergeConfig,
  type ConfigObject,
  unflattenConfig,
} from './config-object';

interface ApolloResponse {
  configurations: Record<string, unknown>;
  releaseKey?: string;
}

interface ApolloNotification {
  namespaceName: string;
  notificationId: number;
}

interface NamespaceDocument {
  config: ConfigObject;
  releaseKey?: string;
}

interface CachePayload {
  appId: string;
  cluster: string;
  configUrl: string;
  documents: Record<string, ConfigObject>;
  namespaces: string[];
  releaseKeys: Record<string, string>;
  resolvedConfig: ConfigObject;
  savedAt: string;
  schemaVersion: number;
  version: 2;
}

interface CacheEnvelope {
  checksum: string;
  payload: CachePayload;
}

export type ApolloChangeHandler = (namespaces: string[]) => Promise<void> | void;
export type ApolloErrorHandler = (error: unknown) => void;
export type ApolloDocumentNormalizer = (document: ConfigObject) => ConfigObject;

export interface ApolloClientOptions {
  normalizeDocument?: ApolloDocumentNormalizer;
  schemaVersion?: number;
}

export class ApolloClient {
  private readonly http: AxiosInstance;
  private readonly namespaces: string[];
  private documents = new Map<string, ConfigObject>();
  private releaseKeys = new Map<string, string>();
  private notifications = new Map<string, number>();
  private readonly normalizeDocument: ApolloDocumentNormalizer;
  private readonly schemaVersion: number;
  private resolvedConfig?: ConfigObject;
  private pending?: { documents: Map<string, ConfigObject>; releaseKeys: Map<string, string> };
  private watchController?: AbortController;

  constructor(
    private readonly bootstrap: BootstrapConfig,
    options: ApolloClientOptions = {},
  ) {
    this.normalizeDocument = options.normalizeDocument ?? ((document) => document);
    this.schemaVersion = options.schemaVersion ?? 1;
    this.http = create({
      baseURL: bootstrap.APOLLO_CONFIG_URL.replace(/\/$/, ''),
      timeout: bootstrap.APOLLO_REQUEST_TIMEOUT_MS,
    });
    this.namespaces = [
      ...new Set(bootstrap.APOLLO_NAMESPACES.split(',').map((item) => item.trim())),
    ];
    for (const namespace of this.namespaces) this.notifications.set(namespace, -1);
  }

  /** 拉取候选快照；必须等应用 schema 与生产规则校验成功后才能 commit。 */
  async prepare(changedNamespaces: string[] = this.namespaces): Promise<ConfigObject> {
    const targets = [...new Set(changedNamespaces)].filter((namespace) =>
      this.namespaces.includes(namespace),
    );
    if (targets.length === 0) return this.mergeDocuments(this.documents);

    const documents = new Map(this.documents);
    const releaseKeys = new Map(this.releaseKeys);
    const loaded = await Promise.all(
      targets.map(async (namespace) => [namespace, await this.loadNamespace(namespace)] as const),
    );

    for (const [namespace, document] of loaded) {
      if (!document) {
        if (!documents.has(namespace))
          throw new Error(`Apollo returned no initial value for ${namespace}`);
        continue;
      }
      documents.set(namespace, document.config);
      if (document.releaseKey) releaseKeys.set(namespace, document.releaseKey);
    }

    const merged = this.mergeDocuments(documents);
    this.pending = { documents, releaseKeys };
    return merged;
  }

  commitPrepared(resolvedConfig: unknown): void {
    if (!this.pending) throw new Error('No prepared Apollo snapshot to commit');
    const resolved = asConfigObject(resolvedConfig, 'resolved application configuration');
    this.documents = this.pending.documents;
    this.releaseKeys = this.pending.releaseKeys;
    this.resolvedConfig = resolved;
    this.pending = undefined;
  }

  discardPrepared(): void {
    this.pending = undefined;
  }

  async loadCache(): Promise<ConfigObject | null> {
    try {
      const envelope = JSON.parse(await readFile(this.cachePath(), 'utf8')) as CacheEnvelope;
      const serializedPayload = JSON.stringify(envelope.payload);
      if (this.checksum(serializedPayload) !== envelope.checksum)
        throw new Error('checksum mismatch');

      const payload = envelope.payload;
      if (
        payload.version !== 2 ||
        payload.schemaVersion !== this.schemaVersion ||
        payload.appId !== this.bootstrap.APOLLO_APP_ID ||
        payload.cluster !== this.bootstrap.APOLLO_CLUSTER ||
        payload.configUrl !== this.bootstrap.APOLLO_CONFIG_URL ||
        JSON.stringify(payload.namespaces) !== JSON.stringify(this.namespaces)
      ) {
        throw new Error('cache identity mismatch');
      }

      const age = Date.now() - Date.parse(payload.savedAt);
      if (!Number.isFinite(age) || age < 0) throw new Error('invalid cache timestamp');
      if (
        this.bootstrap.APOLLO_CACHE_MAX_AGE_MS > 0 &&
        age > this.bootstrap.APOLLO_CACHE_MAX_AGE_MS
      ) {
        throw new Error('cache expired');
      }

      const documents = new Map<string, ConfigObject>();
      for (const namespace of this.namespaces) {
        const document = payload.documents[namespace];
        if (!document) throw new Error(`cache is missing namespace ${namespace}`);
        documents.set(namespace, asConfigObject(document, `cached namespace ${namespace}`));
      }
      const resolvedConfig = asConfigObject(
        payload.resolvedConfig,
        'cached resolved application configuration',
      );
      this.documents = documents;
      this.releaseKeys = new Map(Object.entries(payload.releaseKeys));
      this.resolvedConfig = resolvedConfig;
      return resolvedConfig;
    } catch {
      return null;
    }
  }

  async saveCache(): Promise<void> {
    if (this.documents.size !== this.namespaces.length) {
      throw new Error('Cannot cache an incomplete Apollo snapshot');
    }
    if (!this.resolvedConfig) throw new Error('Cannot cache without a resolved configuration');

    const documents: Record<string, ConfigObject> = Object.create(null) as Record<
      string,
      ConfigObject
    >;
    for (const namespace of this.namespaces) {
      const document = this.documents.get(namespace);
      if (!document) throw new Error(`Cannot cache missing namespace ${namespace}`);
      documents[namespace] = document;
    }

    const payload: CachePayload = {
      appId: this.bootstrap.APOLLO_APP_ID,
      cluster: this.bootstrap.APOLLO_CLUSTER,
      configUrl: this.bootstrap.APOLLO_CONFIG_URL,
      documents,
      namespaces: this.namespaces,
      releaseKeys: Object.fromEntries(this.releaseKeys),
      resolvedConfig: this.resolvedConfig,
      savedAt: new Date().toISOString(),
      schemaVersion: this.schemaVersion,
      version: 2,
    };
    const serializedPayload = JSON.stringify(payload);
    const envelope: CacheEnvelope = { checksum: this.checksum(serializedPayload), payload };

    // 临时文件与 rename 保证崩溃时不会留下被误认为有效的半写入快照。
    await mkdir(this.bootstrap.APOLLO_CACHE_DIR, { recursive: true, mode: 0o700 });
    const destination = this.cachePath();
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(envelope), { mode: 0o600, flag: 'wx' });
      await rename(temporary, destination);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  startWatching(onChange: ApolloChangeHandler, onError: ApolloErrorHandler): void {
    if (!this.bootstrap.APOLLO_LONG_POLL_ENABLED || this.watchController) return;
    this.watchController = new AbortController();
    void this.pollLoop(this.watchController.signal, onChange, onError);
  }

  stopWatching(): void {
    this.watchController?.abort();
    this.watchController = undefined;
  }

  get watching(): boolean {
    return this.watchController !== undefined;
  }

  private async loadNamespace(namespace: string): Promise<NamespaceDocument | null> {
    const path = this.configPath(namespace);
    const response = await this.get<ApolloResponse>(path, this.bootstrap.APOLLO_REQUEST_TIMEOUT_MS);
    if (response.status === 304) return null;
    if (!response.data || typeof response.data !== 'object') {
      throw new Error(`Apollo returned an invalid response for ${namespace}`);
    }
    return {
      config: this.parseNamespace(namespace, response.data.configurations),
      releaseKey: response.data.releaseKey,
    };
  }

  private parseNamespace(namespace: string, configurations: Record<string, unknown>): ConfigObject {
    const extension = namespace.toLowerCase().split('.').at(-1);
    if (extension === 'yml' || extension === 'yaml') {
      const content = configurations.content;
      if (typeof content !== 'string') throw new Error(`${namespace} has no YAML content`);
      return asConfigObject(
        content.trim() === '' ? {} : loadYaml(content, { schema: JSON_SCHEMA }),
        namespace,
      );
    }
    if (extension === 'json') {
      const content = configurations.content;
      if (typeof content !== 'string') throw new Error(`${namespace} has no JSON content`);
      return asConfigObject(content.trim() === '' ? {} : JSON.parse(content), namespace);
    }
    if (extension && ['txt', 'xml'].includes(extension)) {
      throw new Error(`Unsupported application configuration namespace format: ${namespace}`);
    }
    return unflattenConfig(configurations);
  }

  private mergeDocuments(documents: Map<string, ConfigObject>): ConfigObject {
    // namespace 声明顺序就是覆盖顺序：后面的文档覆盖前面的同名键。
    const ordered = this.namespaces.map((namespace) => {
      const document = documents.get(namespace);
      if (!document) throw new Error(`Apollo snapshot is missing namespace ${namespace}`);
      return this.normalizeDocument(document);
    });
    return deepMergeConfig(...ordered);
  }

  private configPath(namespace: string): string {
    const base = `/configs/${encodeURIComponent(this.bootstrap.APOLLO_APP_ID)}/${encodeURIComponent(
      this.bootstrap.APOLLO_CLUSTER,
    )}/${encodeURIComponent(namespace)}`;
    const query = new URLSearchParams();
    const releaseKey = this.releaseKeys.get(namespace);
    const notificationId = this.notifications.get(namespace);
    if (releaseKey) query.set('releaseKey', releaseKey);
    if (notificationId !== undefined && notificationId >= 0) {
      query.set(
        'messages',
        JSON.stringify({
          details: {
            [`${this.bootstrap.APOLLO_APP_ID}+${this.bootstrap.APOLLO_CLUSTER}+${namespace}`]:
              notificationId,
          },
        }),
      );
    }
    if (this.bootstrap.APOLLO_CLIENT_IP) query.set('ip', this.bootstrap.APOLLO_CLIENT_IP);
    if (this.bootstrap.APOLLO_LABEL) query.set('label', this.bootstrap.APOLLO_LABEL);
    return query.size === 0 ? base : `${base}?${query.toString()}`;
  }

  private async pollLoop(
    signal: AbortSignal,
    onChange: ApolloChangeHandler,
    onError: ApolloErrorHandler,
  ): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Apollo long polls must stay sequential.
        const changed = await this.pollOnce(signal);
        failures = 0;
        // oxlint-disable-next-line no-await-in-loop -- apply one notification before requesting the next.
        if (changed.length > 0) await onChange(changed);
      } catch (error) {
        if (signal.aborted || this.isCanceled(error)) break;
        onError(error);
        // 有上限的指数退避加抖动，避免 Apollo 恢复时所有 Pod 同时重连。
        const exponential = Math.min(
          this.bootstrap.APOLLO_RETRY_MAX_DELAY_MS,
          this.bootstrap.APOLLO_RETRY_MIN_DELAY_MS * 2 ** Math.min(failures, 10),
        );
        failures += 1;
        const jittered = Math.round(exponential * (0.8 + Math.random() * 0.4));
        // oxlint-disable-next-line no-await-in-loop -- backoff intentionally pauses this single poller.
        await this.delay(jittered, signal);
      }
    }
  }

  private async pollOnce(signal: AbortSignal): Promise<string[]> {
    const query = new URLSearchParams({
      appId: this.bootstrap.APOLLO_APP_ID,
      cluster: this.bootstrap.APOLLO_CLUSTER,
      notifications: JSON.stringify(
        this.namespaces.map((namespace) => ({
          namespaceName: namespace,
          notificationId: this.notifications.get(namespace) ?? -1,
        })),
      ),
    });
    if (this.bootstrap.APOLLO_CLIENT_IP) query.set('ip', this.bootstrap.APOLLO_CLIENT_IP);
    const response = await this.get<ApolloNotification[]>(
      `/notifications/v2?${query.toString()}`,
      this.bootstrap.APOLLO_LONG_POLL_TIMEOUT_MS,
      signal,
    );
    if (response.status === 304) return [];
    if (!Array.isArray(response.data)) throw new Error('Apollo returned invalid notifications');

    const changed: string[] = [];
    for (const notification of response.data) {
      if (!this.namespaces.includes(notification.namespaceName)) continue;
      const previous = this.notifications.get(notification.namespaceName) ?? -1;
      this.notifications.set(notification.namespaceName, notification.notificationId);
      if (previous !== notification.notificationId) changed.push(notification.namespaceName);
    }
    return changed;
  }

  private get<T>(path: string, timeout: number, signal?: AbortSignal): Promise<AxiosResponse<T>> {
    return this.http.get<T>(path, {
      headers: this.authHeaders(path),
      signal,
      timeout,
      validateStatus: (status) => status === 200 || status === 304,
    });
  }

  private authHeaders(path: string): Record<string, string> {
    if (!this.bootstrap.APOLLO_ACCESS_KEY) return {};
    const timestamp = Date.now().toString();
    const signature = createHmac('sha1', this.bootstrap.APOLLO_ACCESS_KEY)
      .update(`${timestamp}\n${path}`)
      .digest('base64');
    return {
      Authorization: `Apollo ${this.bootstrap.APOLLO_APP_ID}:${signature}`,
      Timestamp: timestamp,
    };
  }

  private cachePath(): string {
    const identity = [
      this.bootstrap.APOLLO_CONFIG_URL,
      this.bootstrap.APOLLO_APP_ID,
      this.bootstrap.APOLLO_CLUSTER,
      this.schemaVersion.toString(),
      ...this.namespaces,
    ].join('\0');
    const digest = createHash('sha256').update(identity).digest('hex').slice(0, 20);
    return join(this.bootstrap.APOLLO_CACHE_DIR, `apollo-${digest}.json`);
  }

  private checksum(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private isCanceled(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ERR_CANCELED'
    );
  }

  private async delay(milliseconds: number, signal: AbortSignal): Promise<void> {
    try {
      await sleep(milliseconds, undefined, { signal, ref: false });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
