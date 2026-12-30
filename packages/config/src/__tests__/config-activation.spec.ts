import { APPLICATION_CONFIG_ACTIVATION, configActivation } from '../config-activation';
import { parseApplicationConfig } from '../application-config';

describe('application configuration activation policy', () => {
  it('classifies every runtime section so Apollo refresh behavior stays explicit', () => {
    const config = parseApplicationConfig({});

    expect(Object.keys(APPLICATION_CONFIG_ACTIVATION).toSorted()).toEqual(
      Object.keys(config).toSorted(),
    );
    expect(configActivation('database')).toMatchObject({ mode: 'restart-required' });
    expect(configActivation('auth')).toMatchObject({ mode: 'dynamic' });
  });

  it('freezes the top-level policy map against runtime mutation', () => {
    expect(() => {
      (APPLICATION_CONFIG_ACTIVATION as unknown as Record<string, unknown>).database = {
        mode: 'dynamic',
      };
    }).toThrow('Cannot assign');
  });
});
