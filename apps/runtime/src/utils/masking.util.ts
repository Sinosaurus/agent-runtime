/**
 * 企业级 LLM 可观测日志脱敏与防超大 Payload 截断工具
 * 复用并扩展自 llm-observability-kit/nestjs-integration/src/observability/masking.util.ts
 */

const MAX_PAYLOAD_LENGTH = Number(process.env.LLM_OBS_MAX_PAYLOAD_CHARS || 100_000);

const SENSITIVE_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // OpenAI / Anthropic / Langfuse API Key
  {
    pattern: /\b(?:sk|pk)-(?:proj-|ant-|lf-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[API_KEY_REDACTED]',
  },
  // Bearer Token
  {
    pattern: /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: '$1[TOKEN_REDACTED]',
  },
  // JWT Token
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[JWT_REDACTED]',
  },
  // 数据库连接串中的密码
  {
    pattern: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]*:)([^@\s/]+)(@)/gi,
    replacement: '$1[DB_PASS_REDACTED]$3',
  },
  // 中国大陆 18 位身份证号
  {
    pattern: /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g,
    replacement: '[ID_CARD_REDACTED]',
  },
  // 中国大陆 11 位手机号（保留前 3 后 4 位便于排障）
  {
    pattern: /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g,
    replacement: '$1****$2',
  },
  // 邮箱地址
  {
    pattern: /\b([A-Za-z0-9._%+-]{1,3})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    replacement: '$1***@$2',
  },
  // 超长 Base64 数据
  {
    pattern: /(data:[a-zA-Z0-9/+.-]+;base64,)[A-Za-z0-9+/=]{256,}/g,
    replacement: '$1[BASE64_TRUNCATED]',
  },
];

export function maskString(input: string): string {
  if (!input) return input;
  let result = input;
  for (const { pattern, replacement } of SENSITIVE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  if (result.length > MAX_PAYLOAD_LENGTH) {
    result =
      result.slice(0, MAX_PAYLOAD_LENGTH) +
      `... [TRUNCATED: original length ${input.length} chars]`;
  }
  return result;
}

export function maskPayload<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskString(value) as T;
  if (Array.isArray(value)) return value.map((item) => maskPayload(item)) as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskPayload(v);
    }
    return out as T;
  }
  return value;
}
