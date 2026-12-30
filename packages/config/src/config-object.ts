export type ConfigObject = Record<string, unknown>;

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);

function isPlainObject(value: unknown): value is ConfigObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function assertSafeKey(key: string): void {
  if (forbiddenKeys.has(key)) throw new Error(`Unsafe configuration key: ${key}`);
}

function cloneValue(value: unknown, path: string): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value))
    return value.map((item, index) => cloneValue(item, `${path}[${index}]`));
  if (!isPlainObject(value))
    throw new Error(`Configuration value at ${path} is not JSON-compatible`);

  const result: ConfigObject = Object.create(null) as ConfigObject;
  for (const [key, child] of Object.entries(value)) {
    assertSafeKey(key);
    result[key] = cloneValue(child, path ? `${path}.${key}` : key);
  }
  return result;
}

export function asConfigObject(value: unknown, source = 'configuration'): ConfigObject {
  if (!isPlainObject(value)) throw new Error(`${source} must contain a JSON object at its root`);
  return cloneValue(value, source) as ConfigObject;
}

function mergeInto(target: ConfigObject, source: ConfigObject): ConfigObject {
  for (const [key, value] of Object.entries(source)) {
    assertSafeKey(key);
    const current = target[key];
    target[key] =
      isPlainObject(current) && isPlainObject(value)
        ? mergeInto(asConfigObject(current), asConfigObject(value))
        : cloneValue(value, key);
  }
  return target;
}

/** Objects merge recursively; arrays and scalar values are replaced by the later source. */
export function deepMergeConfig(...sources: ConfigObject[]): ConfigObject {
  return sources.reduce(
    (result, source) => mergeInto(result, asConfigObject(source)),
    Object.create(null) as ConfigObject,
  );
}

export function unflattenConfig(properties: Record<string, unknown>): ConfigObject {
  const root: ConfigObject = Object.create(null) as ConfigObject;

  for (const [path, value] of Object.entries(properties)) {
    const parts = path.split('.');
    if (parts.some((part) => part.length === 0))
      throw new Error(`Invalid configuration path: ${path}`);
    let current = root;

    for (const [index, part] of parts.entries()) {
      assertSafeKey(part);
      if (index === parts.length - 1) {
        current[part] = cloneValue(value, path);
        continue;
      }

      const existing = current[part];
      if (existing !== undefined && !isPlainObject(existing)) {
        throw new Error(`Configuration path conflicts with scalar value: ${path}`);
      }
      current[part] = existing ?? (Object.create(null) as ConfigObject);
      current = current[part] as ConfigObject;
    }
  }

  return root;
}

export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
