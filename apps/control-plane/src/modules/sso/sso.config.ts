import {
  isOidcReady,
  loadSsoRuntimeSettings,
  saveSsoRuntimeSettings,
  type SsoRuntimeSettings,
} from '@nova-cbb/platform-http';

export type SsoClientConfig = SsoRuntimeSettings;

export function loadSsoClientConfig(): SsoClientConfig {
  return loadSsoRuntimeSettings();
}

export function updateSsoClientConfig(patch: Partial<SsoClientConfig>): SsoClientConfig {
  return saveSsoRuntimeSettings(patch);
}

export function isOidcConfigured(config: SsoClientConfig): boolean {
  return isOidcReady(config);
}
