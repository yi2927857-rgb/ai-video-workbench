import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { PersonAssetStatus, VirtualPersonAsset } from '../types/video';

/** 状态 → 中文标签 */
export const PERSON_STATUS_LABEL: Record<PersonAssetStatus, string> = {
  idle: '未提交',
  submitting: '提交中…',
  processing: '处理中…',
  active: '✓ 已认证',
  failed: '失败',
};

interface PersonLibraryProps {
  persons: VirtualPersonAsset[];
  setPersons: Dispatch<SetStateAction<VirtualPersonAsset[]>>;
  /** 把 @人物N 插入 Prompt 当前光标位置（仅 Active 可插入） */
  onInsert: (displayName: string) => void;
  /** 本地移除（含 Prompt 引用安全改写），由父组件执行 */
  onRemove: (id: string) => void;
  /** 资产 API 是否真实模式 */
  apiReal: boolean;
}

const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 20; // 最多约 60 秒

/**
 * AI 人物库：
 * - 添加 AI 虚拟人物（本地预览 + 名称 + AI 声明确认）→ 提交 CreateAsset → 轮询 GetAsset 至 Active/Failed
 * - 状态机：idle → submitting → processing → active / failed
 * - mock 模式响应带 mock:true，UI 明确标注「模拟」，不代表真实认证
 */
export default function PersonLibrary({ persons, setPersons, onInsert, onRemove, apiReal }: PersonLibraryProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => stopPolling(), []);

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const patchPerson = (id: string, patch: Partial<VirtualPersonAsset>) => {
    setPersons((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p)));
  };

  const startPolling = (personId: string) => {
    stopPolling();
    let polls = 0;
    const tick = async () => {
      polls += 1;
      try {
        const person = personsRef.current.find((p) => p.id === personId);
        if (!person?.assetId) {
          stopPolling();
          return;
        }
        const res = await fetch(`/api/assets/persons/${encodeURIComponent(person.assetId)}`);
        const data = await res.json();
        if (data.status === 'Active') {
          patchPerson(personId, { status: 'active', arkStatus: 'Active', error: undefined, mock: data.mock });
          stopPolling();
          return;
        }
        if (data.status === 'Failed' || (data.error && !data.assetId)) {
          patchPerson(personId, {
            status: 'failed',
            arkStatus: 'Failed',
            error: data.error || '素材处理失败',
            requestId: data.requestId,
            mock: data.mock,
          });
          stopPolling();
          return;
        }
        if (polls >= MAX_POLLS) {
          patchPerson(personId, {
            status: 'processing',
            error: '状态查询超时（约 60 秒），可点击「刷新状态」继续查询',
          });
          stopPolling();
          return;
        }
      } catch {
        // 单次查询失败不中断
      }
    };
    void tick();
    pollRef.current = setInterval(tick, POLL_INTERVAL_MS);
  };

  // 供轮询回调读取最新 persons
  const personsRef = useRef(persons);
  useEffect(() => {
    personsRef.current = persons;
  }, [persons]);

  const handleSubmit = async () => {
    const personName = name.trim();
    if (!personName) {
      setFileError('请填写人物名称');
      return;
    }
    if (!preview) {
      setFileError('请上传 AI 生成的虚拟人物图片');
      return;
    }
    if (!confirmed) {
      setFileError('请先确认该素材为 AI 生成 / 合法虚拟人物素材');
      return;
    }
    setFileError(null);
    setBusy(true);
    try {
      // 先创建本地记录（submitting）
      const localId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      setPersons((prev) => {
        const seq = prev.reduce((m, p) => Math.max(m, p.seq), 0) + 1;
        const now = Date.now();
        return [
          ...prev,
          {
            id: localId,
            seq,
            displayName: `人物${seq}`,
            name: personName,
            preview,
            assetId: null,
            status: 'submitting' as const,
            createdAt: now,
            updatedAt: now,
          },
        ];
      });
      const res = await fetch('/api/assets/persons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 真实模式：本地图片交给本地服务上传到 TOS（Bucket 私有，绝不把 Key 发给前端）
        body: JSON.stringify(
          apiReal ? { name: personName, image: preview } : { name: personName, url: null },
        ),
      });
      const data = await res.json();
      if (!res.ok || !data.assetId) {
        patchPerson(localId, {
          status: 'failed',
          error: data.error || `提交失败（HTTP ${res.status}）`,
          requestId: data.requestId,
          mock: data.mock,
        });
        return;
      }
      patchPerson(localId, {
        assetId: data.assetId,
        status: data.status === 'Active' ? 'active' : data.status === 'Failed' ? 'failed' : 'processing',
        arkStatus: data.status,
        requestId: data.requestId,
        mock: data.mock,
        error: data.error,
      });
      setOpen(false);
      resetForm();
      if (data.status !== 'Active' && data.status !== 'Failed') {
        startPolling(localId);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async (person: VirtualPersonAsset) => {
    if (!person.assetId) return;
    patchPerson(person.id, { status: 'processing' });
    try {
      const res = await fetch(`/api/assets/persons/${encodeURIComponent(person.assetId)}`);
      const data = await res.json();
      if (data.status === 'Active') {
        patchPerson(person.id, { status: 'active', arkStatus: 'Active', error: undefined, mock: data.mock });
      } else if (data.status === 'Failed' || (data.error && !data.assetId)) {
        patchPerson(person.id, {
          status: 'failed',
          arkStatus: 'Failed',
          error: data.error || '素材处理失败',
          requestId: data.requestId,
          mock: data.mock,
        });
      } else {
        patchPerson(person.id, { status: 'processing', arkStatus: data.status, mock: data.mock });
      }
    } catch {
      patchPerson(person.id, { status: 'processing', error: '状态查询失败，请稍后重试' });
    }
  };

  const resetForm = () => {
    setName('');
    setPreview(null);
    setConfirmed(false);
    setFileError(null);
  };

  const handleFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setFileError('该文件格式暂不支持，请上传 PNG / JPG / WebP');
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      setFileError('图片过大（单张 <30MB）');
      return;
    }
    setFileError(null);
    const reader = new FileReader();
    reader.onload = () => setPreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const activeCount = persons.filter((p) => p.status === 'active').length;

  return (
    <div className="person-library">
      <div className="field-head">
        <label>AI 人物库（{activeCount}/{persons.length} 已认证）</label>
        {!apiReal && (
          <span className="person-mock-badge" title="未配置真实素材资产端点，当前为本地模拟">
            模拟模式
          </span>
        )}
      </div>
      <div className="person-grid">
        {persons.map((p) => {
          const active = p.status === 'active';
          return (
            <div key={p.id} className={`person-card ${p.status}`}>
              <div className="person-avatar">
                {p.preview ? <img src={p.preview} alt={p.name} /> : <span>🧑</span>}
              </div>
              <div className="person-name" title={p.name}>
                {p.name}
              </div>
              <div className="person-seq">{p.displayName}</div>
              <div className={`person-status ${p.status}`}>{PERSON_STATUS_LABEL[p.status]}</div>
              {p.mock && <div className="person-mock-tag">模拟</div>}
              <div className="person-actions">
                <button
                  type="button"
                  className="person-btn insert"
                  disabled={!active}
                  title={active ? `把 @${p.displayName} 插入 Prompt 光标处` : '未认证，不可引用'}
                  onClick={() => onInsert(p.displayName)}
                >
                  @
                </button>
                <button
                  type="button"
                  className="person-btn"
                  title="刷新状态"
                  onClick={() => handleRefresh(p)}
                  disabled={!p.assetId || busy}
                >
                  刷新
                </button>
                <button
                  type="button"
                  className="person-btn"
                  onClick={() => setDetailId(detailId === p.id ? null : p.id)}
                  title="详情"
                >
                  详情
                </button>
                <button type="button" className="person-btn remove" title="从本地移除" onClick={() => onRemove(p.id)}>
                  ✕
                </button>
              </div>
              {detailId === p.id && (
                <div className="person-detail">
                  <div>Asset ID：{p.assetId ?? '（未创建）'}</div>
                  <div>方舟状态：{p.arkStatus ?? '—'}</div>
                  {p.requestId && <div>Request ID：{p.requestId}</div>}
                  {p.error && <div className="person-error">{p.error}</div>}
                  {p.mock && <div className="person-detail-note">该结果为本地模拟，不代表真实认证。</div>}
                </div>
              )}
            </div>
          );
        })}
        <button type="button" className="person-add-btn" onClick={() => setOpen(true)}>
          <span className="ref-add-icon">＋</span>
          <span>添加 AI 人物</span>
        </button>
      </div>

      {!apiReal && (
        <div className="person-mock-note">
          当前为模拟模式（未配置真实素材资产端点）：提交为本地模拟，结果不代表火山方舟真实认证。
        </div>
      )}

      {open && (
        <div className="modal-overlay" onClick={() => !busy && setOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>添加 AI 虚拟人物</h3>
            <div className="modal-note">
              <b>此入口仅用于 AI 生成 / 虚拟人物素材。</b>
              真实人物照片请勿通过本入口提交；真人素材将走火山方舟官方真人认证体系（后续功能）。
            </div>
            <div className="field">
              <label>人物名称</label>
              <input
                type="text"
                value={name}
                maxLength={50}
                placeholder="例如：小雨"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="field">
              <label>AI 虚拟人物图片</label>
              <div className="person-uploader" onClick={() => (document.getElementById('person-file') as HTMLInputElement)?.click()}>
                {preview ? (
                  <img src={preview} alt="预览" />
                ) : (
                  <div className="person-uploader-hint">
                    <span>🖼️</span>
                    <span>点击上传 AI 生成的虚拟人物图（PNG/JPG/WebP，≤30MB）</span>
                  </div>
                )}
                <input
                  id="person-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => {
                    handleFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>
            <label className="check modal-check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              我确认该素材为 AI 生成或合法虚拟人物素材，不是真实人物照片。
            </label>
            {fileError && <div className="form-error">{fileError}</div>}
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={busy} onClick={() => !busy && setOpen(false)}>
                取消
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleSubmit()}>
                {busy ? '正在提交…' : '提交虚拟人物认证'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
