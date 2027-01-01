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

export interface SaveRelayChannelInput {
  id?: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  clearKey?: boolean;
  preset?: 'recommended' | 'custom';
  enabled?: boolean;
}

export interface SaveApiSettingsInput {
  relayChannels: SaveRelayChannelInput[];
  ark: {
    apiKey?: string;
    clearKey?: boolean;
    baseUrl: string;
  };
}

export interface TestChannelResult {
  ok: boolean;
  status?: number;
  modelCount?: number;
  sampleModels?: string[];
  error?: string;
}

async function parseJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export async function fetchApiSettings(): Promise<PublicApiSettings> {
  const res = await fetch('/api/settings', { cache: 'no-store' });
  return parseJson<PublicApiSettings>(res);
}

export async function saveApiSettings(payload: SaveApiSettingsInput): Promise<PublicApiSettings> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson<PublicApiSettings>(res);
}

export async function testRelayChannel(payload: {
  baseUrl: string;
  apiKey?: string;
  channelId?: string;
}): Promise<TestChannelResult> {
  const res = await fetch('/api/settings/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return (await res.json().catch(() => ({ ok: false, error: '无法解析返回结果' }))) as TestChannelResult;
}
