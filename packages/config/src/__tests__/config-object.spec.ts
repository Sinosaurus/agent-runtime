import { asConfigObject, deepFreeze, deepMergeConfig, unflattenConfig } from '../config-object';

describe('configuration object utilities', () => {
  it('deep-merges objects while replacing arrays, scalars and nulls', () => {
    expect(
      deepMergeConfig(
        { database: { host: 'one', options: { timeout: 1000 } }, values: [1, 2], flag: true },
        { database: { host: 'two', options: { ssl: true } }, values: [3], flag: null },
      ),
    ).toEqual({
      database: { host: 'two', options: { ssl: true, timeout: 1000 } },
      values: [3],
      flag: null,
    });
  });

  it('unflattens dotted properties and detects scalar conflicts', () => {
    expect(unflattenConfig({ 'database.host': 'db', 'database.port': 5432 })).toEqual({
      database: { host: 'db', port: 5432 },
    });
    expect(() => unflattenConfig({ database: 'scalar', 'database.host': 'db' })).toThrow(
      'conflicts with scalar',
    );
    expect(() => unflattenConfig({ 'database..host': 'db' })).toThrow('Invalid configuration path');
  });

  it('rejects unsafe or non-JSON values', () => {
    const unsafe = Object.create(null) as Record<string, unknown>;
    unsafe.__proto__ = 'bad';
    expect(() => asConfigObject(unsafe)).toThrow('Unsafe configuration key');
    expect(() => asConfigObject({ createdAt: new Date() })).toThrow('not JSON-compatible');
    expect(() => asConfigObject([])).toThrow('must contain a JSON object');
  });

  it('recursively freezes validated snapshots', () => {
    const value = deepFreeze({ nested: { values: [1, 2] } });
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.nested)).toBe(true);
    expect(Object.isFrozen(value.nested.values)).toBe(true);
  });
});
