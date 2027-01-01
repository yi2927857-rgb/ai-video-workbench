export interface AuthUser {
  id: string;
  name: string;
  isAdmin: boolean;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
  } catch {
    throw new Error('无法连接本地 API 服务');
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { /* 非 JSON */ }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || `请求失败 (HTTP ${res.status})`);
  }
  return data as T;
}

/** POST /api/auth/login —— 邀请码登录 */
export async function login(code: string): Promise<AuthUser> {
  const r = await req<{ user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  return r.user;
}

/** GET /api/auth/me —— 当前登录用户；未登录返回 null */
export async function fetchMe(): Promise<AuthUser | null> {
  try {
    const r = await req<{ user: AuthUser }>('/api/auth/me');
    return r.user;
  } catch {
    return null;
  }
}

/** POST /api/auth/logout —— 退出登录 */
export async function logout(): Promise<void> {
  await req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}
