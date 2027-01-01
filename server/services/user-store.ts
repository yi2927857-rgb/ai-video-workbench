import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** 工作台用户（邀请码登录）。管理员通过 ADMIN_CODE 登录，isAdmin 标记。 */
export interface WorkbenchUser {
  id: string;
  /** 邀请码/口令 */
  code: string;
  name: string;
  active: boolean;
  isAdmin?: boolean;
  teamMember?: boolean;
  createdAt: string;
}

interface UserStore {
  version: 1;
  users: WorkbenchUser[];
}

interface PersistedSession {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

interface SessionStore {
  version: 1;
  sessions: PersistedSession[];
}

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = path.join(projectDir, 'data');
const usersPath = path.join(dataDir, 'users.json');
const sessionsPath = path.join(dataDir, 'sessions.json');

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readUsers(): WorkbenchUser[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(usersPath, 'utf8')) as Partial<UserStore>;
    if (!Array.isArray(parsed.users)) throw new Error('用户文件格式损坏');
    return parsed.users as WorkbenchUser[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeUsers(users: WorkbenchUser[]): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const store: UserStore = { version: 1, users };
  const temp = `${usersPath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(temp, usersPath);
}

export function adminCode(): string {
  return (process.env.ADMIN_CODE || '').trim();
}

export function listUsers(): WorkbenchUser[] {
  return readUsers();
}

export function getUserById(id: string): WorkbenchUser | undefined {
  if (id === 'owner') {
    const code = adminCode();
    if (!code) return undefined;
    return { id: 'owner', code, name: '管理员', active: true, isAdmin: true, createdAt: 'admin' };
  }
  return readUsers().find((user) => user.id === id);
}

export function findUserByCode(code: string): WorkbenchUser | undefined {
  const trimmed = code.trim();
  if (!trimmed) return undefined;
  const configuredAdminCode = adminCode();
  if (configuredAdminCode && safeEqual(trimmed, configuredAdminCode)) {
    return { id: 'owner', code: trimmed, name: '管理员', active: true, isAdmin: true, createdAt: 'admin' };
  }
  return readUsers().find((user) => safeEqual(user.code, trimmed) && user.active);
}

/** 确保邀请码对应的用户存在；不存在则创建。 */
export function ensureUser(code: string, name?: string, teamMember = false): WorkbenchUser {
  const existing = readUsers().find((user) => user.code === code.trim());
  if (existing) return existing;
  const user: WorkbenchUser = {
    id: randomUUID(),
    code: code.trim(),
    name: (name || `用户-${code.trim()}`).trim(),
    active: true,
    teamMember,
    createdAt: new Date().toISOString(),
  };
  writeUsers([...readUsers(), user]);
  return user;
}

export function renameUser(id: string, name: string): WorkbenchUser | undefined {
  const users = readUsers();
  const target = users.find((user) => user.id === id);
  if (!target) return undefined;
  target.name = name.trim() || target.name;
  writeUsers(users);
  return target;
}

export function setUserActive(id: string, active: boolean): WorkbenchUser | undefined {
  const users = readUsers();
  const target = users.find((user) => user.id === id);
  if (!target) return undefined;
  target.active = active;
  writeUsers(users);
  return target;
}

/* ========== 登录会话（哈希后落盘，服务重启仍有效） ========== */

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 天

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function readSessions(): PersistedSession[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionsPath, 'utf8')) as Partial<SessionStore>;
    if (!Array.isArray(parsed.sessions)) throw new Error('会话文件格式损坏');
    return parsed.sessions.filter((item) =>
      typeof item?.tokenHash === 'string' &&
      typeof item?.userId === 'string' &&
      Number.isFinite(item?.expiresAt),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeSessions(sessions: PersistedSession[]): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const temp = `${sessionsPath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: 1, sessions } satisfies SessionStore, null, 2), 'utf8');
  fs.renameSync(temp, sessionsPath);
}

function activeSessions(): PersistedSession[] {
  const now = Date.now();
  const sessions = readSessions();
  const active = sessions.filter((session) => session.expiresAt > now);
  if (active.length !== sessions.length) writeSessions(active);
  return active;
}

export function createSession(userId: string): string {
  const token = randomBytes(24).toString('hex');
  const sessions = activeSessions();
  // 同一邀请码允许多台设备同时登录；只保留最近 10 个会话，防止长期堆积。
  const sameUser = sessions
    .filter((session) => session.userId === userId)
    .sort((a, b) => a.expiresAt - b.expiresAt);
  const removeCount = Math.max(0, sameUser.length - 9);
  if (removeCount > 0) {
    const expiredHashes = new Set(sameUser.slice(0, removeCount).map((session) => session.tokenHash));
    for (let index = sessions.length - 1; index >= 0; index -= 1) {
      if (expiredHashes.has(sessions[index].tokenHash)) sessions.splice(index, 1);
    }
  }
  sessions.push({ tokenHash: hashToken(token), userId, expiresAt: Date.now() + SESSION_TTL_MS });
  writeSessions(sessions);
  return token;
}

export function resolveSession(token: string): { userId: string } | undefined {
  const tokenHash = hashToken(token);
  const session = activeSessions().find((item) => safeEqual(item.tokenHash, tokenHash));
  if (!session) return undefined;
  return { userId: session.userId };
}

export function destroySession(token: string): void {
  const tokenHash = hashToken(token);
  writeSessions(activeSessions().filter((session) => !safeEqual(session.tokenHash, tokenHash)));
}
