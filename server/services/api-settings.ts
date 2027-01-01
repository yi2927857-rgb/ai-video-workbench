import fs from 'node:fs';
import path from 'node:path';
import { dataDirectory } from './data-directory.ts';

export interface RelayChannelSetting {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  preset?: 'recommended' | 'custom';
  enabled?: boolean;
}

export interface ApiSettings {
  relayChannels: RelayChannelSetting[];
  ark: {
    apiKey: string;
    baseUrl: string;
  };
}

export interface PublicRelayChannelSetting {
  id: string;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  keyPreview: string;
  preset: 'recommended' | 'custom';
  enabled: boolean;
}

export interface PublicApiSettings {
  relayChannels: PublicRelayChannelSetting[];
  ark: {
    hasKey: boolean;
    keyPreview: string;
    baseUrl: string;
  };
  envFallback: {
    hasRelayEnv: boolean;
    hasArkEnv: boolean;
  };
}

export const DEFAULT_ARK_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const SETTINGS_FILE = path.join(dataDirectory(), 'api-settings.json');

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function loadApiSettings(): ApiSettings {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<ApiSettings>;
    const relayChannels = Array.isArray(parsed.relayChannels)
      ? parsed.relayChannels
          .filter((item): item is RelayChannelSetting => !!item && typeof item === 'object')
          .map((item, index) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `relay_${index + 1}`,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `中转通道 ${index + 1}`,
            baseUrl: typeof item.baseUrl === 'string' ? normalizeBaseUrl(item.baseUrl) : '',
            apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : '',
            preset: item.preset === 'recommended' ? ('recommended' as const) : ('custom' as const),
            enabled: item.enabled !== false,
          }))
      : [];
    const ark = {
      apiKey: typeof parsed.ark?.apiKey === 'string' ? parsed.ark.apiKey.trim() : '',
      baseUrl: typeof parsed.ark?.baseUrl === 'string' ? normalizeBaseUrl(parsed.ark.baseUrl) : '',
    };
    return { relayChannels, ark };
  } catch {
    return { relayChannels: [], ark: { apiKey: '', baseUrl: '' } };
  }
}

export interface SaveRelayChannelInput {
  id?: string;
  name?: string;
  baseUrl?: string;
  /** Leave undefined or empty string to keep existing stored key; set clearKey: true to remove key. */
  apiKey?: string;
  clearKey?: boolean;
  preset?: 'recommended' | 'custom';
  enabled?: boolean;
}

export interface SaveApiSettingsInput {
  relayChannels?: SaveRelayChannelInput[];
  ark?: {
    apiKey?: string;
    clearKey?: boolean;
    baseUrl?: string;
  };
}

export function saveApiSettings(input: SaveApiSettingsInput): ApiSettings {
  const existing = loadApiSettings();
  const existingById = new Map(existing.relayChannels.map((item) => [item.id, item]));

  const nextChannels: RelayChannelSetting[] = Array.isArray(input.relayChannels)
    ? input.relayChannels.slice(0, 20).map((item, index) => {
        const id = typeof item.id === 'string' && item.id.trim()
          ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') || `relay_${index + 1}`
          : `relay_${index + 1}`;
        const prev = existingById.get(id);
        const name = typeof item.name === 'string' && item.name.trim()
          ? item.name.trim().slice(0, 80)
          : `中转通道 ${index + 1}`;
        const baseUrl = typeof item.baseUrl === 'string' ? normalizeBaseUrl(item.baseUrl) : '';
        if (baseUrl && !isValidHttpUrl(baseUrl)) {
          throw new Error(`通道「${name}」的 Base URL 格式无效，请以 http:// 或 https:// 开头`);
        }
        let apiKey = prev?.apiKey || '';
        if (item.clearKey) {
          apiKey = '';
        } else if (typeof item.apiKey === 'string' && item.apiKey.trim()) {
          apiKey = item.apiKey.trim();
        }
        return {
          id,
          name,
          baseUrl,
          apiKey,
          preset: item.preset === 'recommended' ? 'recommended' : 'custom',
          enabled: item.enabled !== false,
        };
      })
    : existing.relayChannels;

  let nextArkKey = existing.ark.apiKey;
  if (input.ark?.clearKey) {
    nextArkKey = '';
  } else if (typeof input.ark?.apiKey === 'string' && input.ark.apiKey.trim()) {
    nextArkKey = input.ark.apiKey.trim();
  }
  const nextArkBase = input.ark && typeof input.ark.baseUrl === 'string'
    ? normalizeBaseUrl(input.ark.baseUrl)
    : existing.ark.baseUrl;
  if (nextArkBase && !isValidHttpUrl(nextArkBase)) {
    throw new Error('火山方舟 Base URL 格式无效，请以 http:// 或 https:// 开头');
  }

  const saved: ApiSettings = {
    relayChannels: nextChannels,
    ark: {
      apiKey: nextArkKey,
      baseUrl: nextArkBase,
    },
  };

  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const temp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(saved, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, SETTINGS_FILE);
  return saved;
}

export function getEffectiveArkConfig(): { apiKey: string; baseUrl: string } {
  const settings = loadApiSettings();
  const apiKey = settings.ark.apiKey || process.env.ARK_API_KEY?.trim() || '';
  const baseUrl = normalizeBaseUrl(
    settings.ark.baseUrl || process.env.ARK_BASE_URL || DEFAULT_ARK_BASE_URL,
  );
  return { apiKey, baseUrl };
}

function hasRelayEnvKeys(): boolean {
  if (process.env.RELAY_API_KEY?.trim() && process.env.RELAY_BASE_URL?.trim()) return true;
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(RELAY|NEWTOKEN)_API_KEY(?:_\d+)?$/.test(name) && value?.trim()) return true;
  }
  return false;
}

export function getPublicApiSettings(): PublicApiSettings {
  const settings = loadApiSettings();
  return {
    relayChannels: settings.relayChannels.map((item) => ({
      id: item.id,
      name: item.name,
      baseUrl: item.baseUrl,
      hasKey: !!item.apiKey,
      keyPreview: maskSecret(item.apiKey),
      preset: item.preset === 'recommended' ? 'recommended' : 'custom',
      enabled: item.enabled !== false,
    })),
    ark: {
      hasKey: !!settings.ark.apiKey,
      keyPreview: maskSecret(settings.ark.apiKey),
      baseUrl: settings.ark.baseUrl || DEFAULT_ARK_BASE_URL,
    },
    envFallback: {
      hasRelayEnv: hasRelayEnvKeys(),
      hasArkEnv: !!process.env.ARK_API_KEY?.trim(),
    },
  };
}
