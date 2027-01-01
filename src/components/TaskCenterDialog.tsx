import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { useEffect, useRef, useState } from 'react';
import { fetchTaskCenter, fetchTaskCenterDetail } from '../services/task-center-api';
import { retryArchivedImage, retryArchivedVideo } from '../services/media-api';
import VideoActions from './VideoActions';
import type { TaskArchiveState, TaskBillingState, TaskCenterDetail, TaskCenterFilters, TaskCenterLocateTarget, TaskCenterPage, TaskReferenceManifestEntry, TaskState } from '../types/tasks';

const states: Record<TaskState, string> = { submitting: '正在提交', queued: '排队中', running: '生成中', succeeded: '生成成功', failed: '生成失败', cancelled: '已取消', unknown: '状态未知', uncertain: '提交待确认', rejected: '未通过提交' };
const archiveStates: Record<TaskArchiveState, string> = { none: '尚无本地文件', pending: '等待保存', saving: '保存中', ready: '已存本机', failed: '保存失败', missing: '本地文件缺失' };
const billingStates: Record<TaskBillingState, string> = { unknown: '费用待核实', estimated: '按预估记录', pending: '预扣待结算', settled: '已按用量结算', refunded: '本地已全额退回' };
const billingSourceLabels: Record<string, string> = { 'zongheng-estimate': '纵横标价估算（非上游账单）', 'newtoken-usage': 'NewToken 用量结算', 'mediakit-calculated': '火山时长推算（非账单）', 'local-estimate': '本地估算', manual: '手动登记' };
const paramNames: Record<string, string> = { ratio: '画面比例', resolution: '清晰度', duration: '时长（秒）', durationSeconds: '时长（秒）', quality: '质量档', generateAudio: '生成音频', watermark: '保留水印' };
const yuan = (value?: number) => value === undefined ? '未确认' : `¥${value.toFixed(4)}`;
const yuanShort = (value?: number) => value === undefined ? '未确认' : `¥${value.toFixed(2)}`;
const date = (value: number | string) => new Date(value).toLocaleString('zh-CN');
const dateInput = (value?: number) => {
  if (value === undefined) return '';
  const local = new Date(value);
  return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
};

export function ReferenceManifest({ detail }: { detail: TaskCenterDetail }) {
  const references = detail.submission?.references;
  if (references === undefined) return null;
  const unavailable: Record<NonNullable<Extract<TaskReferenceManifestEntry['snapshot'], { status: 'unavailable' }>>['reason'], string> = {
    'remote-not-fetched': '仅保留地址指纹，未下载远程文件',
    'unsupported-source': '非内嵌素材，未建立文件备份',
    'invalid-inline': '内嵌数据无效，未备份',
    'unsupported-media': '非受支持的图片／音视频，未备份',
  };
  const ready = references.filter((reference) => reference.snapshot?.status === 'ready').length;
  return <details className="task-reference-manifest"><summary>提交时的参考清单（{references.length} 项，独立备份 {ready} 项）</summary>
    <p className="task-center-muted">编号和文件名固定于本次提交。独立备份不依赖当前画布，下载前会校验内容；旧记录不会凭现有素材补造，远程地址不会自动下载。</p>
    <ol>{references.map((reference) => <li key={`${reference.kind}-${reference.index}`}>
      <strong>{reference.marker} · {reference.name}</strong>
      <small>{reference.source === 'inline' ? '内嵌素材' : reference.source === 'local' ? '本机素材地址' : reference.source === 'remote' ? '远程素材地址' : '来源未确认'}{reference.byteLength !== undefined ? ` · ${reference.byteLength.toLocaleString()} 字节` : ''}{reference.duration !== undefined ? ` · ${reference.duration} 秒` : ''}</small>
      <code>{reference.contentHash ? `${reference.source === 'inline' ? '内容' : '地址'} SHA-256：${reference.contentHash}` : '未取得有效指纹'}</code>
      {reference.snapshot?.status === 'ready'
        ? <a className="btn small" href={`/api/tasks/${encodeURIComponent(detail.id)}/references/${reference.kind}/${reference.index}`} download={reference.name}>下载提交时的素材备份</a>
        : <small>{reference.snapshot?.status === 'unavailable' ? unavailable[reference.snapshot.reason] : '旧记录仅有清单／指纹，没有文件备份'}</small>}
    </li>)}</ol>
  </details>;
}

export default function TaskCenterDialog({ projectId, projectName, initialTaskId, onLocateTask, onClose }: {
  projectId?: string; projectName?: string; initialTaskId?: string;
  onLocateTask?: (target: TaskCenterLocateTarget) => Promise<boolean> | boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const member = useMemberPrice();
  const money = (value?: number) => memberPriceText(yuan(value), member);
  const moneyShort = (value?: number) => memberPriceText(yuanShort(value), member);
  const [filters, setFilters] = useState<TaskCenterFilters>({ kind: 'all', status: 'all', projectId, query: initialTaskId, page: 1, pageSize: 20 });
  const [query, setQuery] = useState(initialTaskId || '');
  const [page, setPage] = useState<TaskCenterPage | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskCenterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [locating, setLocating] = useState(false);
  const change = (next: Partial<TaskCenterFilters>) => setFilters((current) => ({ ...current, ...next, page: 1 }));

  useEffect(() => {
    const oldFocus = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.key !== 'Tab') return;
      const elements = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input, select, a[href], textarea, [tabindex="0"]') || [])];
      const first = elements[0]; const last = elements.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    return () => { document.body.style.overflow = oldOverflow; document.removeEventListener('keydown', keydown, true); oldFocus?.focus({ preventScroll: true }); };
  }, [onClose]);

  useEffect(() => { const timer = window.setTimeout(() => change({ query: query.trim() }), 300); return () => window.clearTimeout(timer); }, [query]);
  useEffect(() => { const timer = window.setInterval(() => { if (document.visibilityState === 'visible') setRefresh((current) => current + 1); }, 15_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetchTaskCenter(filters, controller.signal).then((next) => {
      setPage(next); setError('');
      setSelectedId((current) => next.items.some((item) => item.id === current) ? current : next.items[0]?.id || null);
    }).catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '读取任务失败'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, refresh]);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    const controller = new AbortController();
    setDetailLoading(true); setDetailError(''); setNotice('');
    setDetail((current) => current?.id === selectedId ? current : null);
    void fetchTaskCenterDetail(selectedId, controller.signal).then((next) => setDetail(next))
      .catch((reason: unknown) => { if (!controller.signal.aborted) setDetailError(reason instanceof Error ? reason.message : '详情读取失败'); })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
    return () => controller.abort();
  }, [selectedId, refresh]);

  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setNotice('已复制'); }
    catch { setNotice('自动复制不可用，请选中文字手动复制'); }
  };
  const retrySave = async () => {
    if (!detail?.archive.id) return;
    setRetrying(true); setDetailError('');
    try {
      await (detail.kind === 'image' ? retryArchivedImage(detail.archive.id) : retryArchivedVideo(detail.archive.id));
      setRefresh((current) => current + 1);
    } catch (reason) { setDetailError(reason instanceof Error ? reason.message : '重试保存失败'); }
    finally { setRetrying(false); }
  };
  const locateCanvasNode = async () => {
    if (!detail || !onLocateTask) return;
    if (!detail.projectId || !detail.nodeId) {
      setNotice('这条旧任务没有保存项目／节点编号，无法自动定位；可按提示词或任务 ID 在画布侧栏搜索。');
      return;
    }
    setLocating(true);
    try {
      const moved = await onLocateTask({ projectId: detail.projectId, nodeId: detail.nodeId, taskId: detail.taskId });
      if (moved) onClose();
      else setNotice('无法打开该任务所属项目，或节点已被删除。');
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : '定位画布节点失败');
    } finally { setLocating(false); }
  };
  const setDate = (key: 'from' | 'to', value: string) => change({ [key]: value ? new Date(`${value}T${key === 'from' ? '00:00:00.000' : '23:59:59.999'}`).getTime() : undefined });
  const pages = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;

  return <div className="task-center-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} className="task-center-dialog" role="dialog" aria-modal="true" aria-labelledby="task-center-heading" tabIndex={-1}>
      <header className="task-center-header">
        <div><span className="task-center-eyebrow">制作进度与花费</span><h2 id="task-center-heading">{projectName ? `${projectName} · 任务中心` : '任务中心'}</h2><p>图片、视频和待确认提交统一留档，每 15 秒读取本机记录。</p></div>
        <div><button type="button" className="btn ghost small" disabled={loading} onClick={() => setRefresh((current) => current + 1)}>{loading ? '正在读取…' : '刷新记录'}</button><button type="button" className="drawer-close" aria-label="关闭任务中心" onClick={onClose}>×</button></div>
      </header>
      <div className="task-center-filters">
        <label className="task-center-search">搜索<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="提示词、模型、项目、任务 ID" /></label>
        <label>类型<select value={filters.kind} onChange={(event) => change({ kind: event.target.value as TaskCenterFilters['kind'] })}><option value="all">全部</option><option value="video">视频</option><option value="image">图片</option></select></label>
        <label>状态<select value={filters.status} onChange={(event) => change({ status: event.target.value as TaskCenterFilters['status'] })}><option value="all">全部</option><option value="active">提交／生成中</option><option value="uncertain">待确认</option><option value="succeeded">成功</option><option value="failed">失败／未提交</option></select></label>
        <label>开始日期<input type="date" value={dateInput(filters.from)} onChange={(event) => setDate('from', event.target.value)} /></label>
        <label>结束日期<input type="date" value={dateInput(filters.to)} onChange={(event) => setDate('to', event.target.value)} /></label>
        {projectId && <label className="task-center-project-scope"><input type="checkbox" checked={!!filters.projectId} onChange={(event) => change({ projectId: event.target.checked ? projectId : undefined })} />只看此项目</label>}
        <button type="button" className="btn ghost small" onClick={() => { setQuery(''); setFilters({ kind: 'all', status: 'all', projectId, page: 1, pageSize: 20 }); }}>清空筛选</button>
      </div>
      {page && <div className="task-center-counts"><strong>{page.total} 条记录</strong><span>视频 {page.counts.video} · 图片 {page.counts.image}</span><span>进行中 {page.counts.active}</span><span>待确认 {page.counts.uncertain}</span><span>成功 {page.counts.succeeded}</span><small>按当前筛选统计，提交记录不等于成功产出数</small></div>}
      {page?.costSummary && (
        <div className="task-center-cost-summary">
          <div className="task-center-cost-total">
            <span>{filters.projectId ? '本项目总消费' : '当前筛选总消费'}</span>
            <strong>{moneyShort(page.costSummary.totalCost)}</strong>
          </div>
          <div className="task-center-cost-breakdown">
            <span>平台实扣 <b>{moneyShort(page.costSummary.platformSettledCost)}</b>（{page.costSummary.platformSettledCount} 条）</span>
            {page.costSummary.localOnlyCount > 0 && <span>本地记录 <b>{moneyShort(page.costSummary.localOnlyCost)}</b>（{page.costSummary.localOnlyCount} 条）</span>}
            {page.costSummary.unknownCostCount > 0 && <span className="is-warn">另有 {page.costSummary.unknownCostCount} 条待核实（未计入）</span>}
            <small>按全部 {page.total} 条筛选结果累计（优先采用 NewToken 平台实际结算额）</small>
          </div>
        </div>
      )}
      {error && <div role="alert" className="task-center-error">{error}</div>}
      <div className="task-center-content">
        <section className="task-center-list" aria-label="任务记录">
          <div className="task-center-rows" aria-busy={loading}>
            {loading && !page && <p className="task-center-empty">正在读取任务…</p>}
            {page?.items.length === 0 && <div className="task-center-empty">没有符合条件的记录<p>可调整日期、类型或搜索词。</p></div>}
            {page?.items.map((item) => <button key={item.id} type="button" className={`task-center-row${selectedId === item.id ? ' selected' : ''}`} onClick={() => setSelectedId(item.id)} aria-pressed={selectedId === item.id}>
              <span className="task-center-row-top"><span>{item.kind === 'video' ? '▶ 视频' : '▧ 图片'}</span><span className={`task-center-state ${item.status}`}>{states[item.status]}</span></span>
              <strong>{item.prompt}</strong><span className="task-center-model">{item.modelLabel}</span>
              <span className="task-center-row-bottom"><time>{date(item.createdAt)}</time><span>{(item.billing.effectiveCost ?? item.billing.netLocal) === undefined ? '费用待核实' : `${item.billing.costSource === 'platform' ? '实扣 ' : ''}${money(item.billing.effectiveCost ?? item.billing.netLocal)}`}</span></span>
              <span className="task-center-row-bottom"><span>{archiveStates[item.archive.status]}</span><span>{item.billing.costSource === 'platform' ? (item.billing.platformActual === 0 ? '平台已退回' : '平台实扣已核对') : billingStates[item.billing.status]}</span></span>
            </button>)}
          </div>
          <nav className="task-center-pagination" aria-label="任务分页"><button type="button" disabled={loading || !page || page.page <= 1} onClick={() => setFilters((current) => ({ ...current, page: (page?.page || 1) - 1 }))}>上一页</button><span>{page?.page || 1} / {pages}</span><button type="button" disabled={loading || !page || page.page >= pages} onClick={() => setFilters((current) => ({ ...current, page: (page?.page || 1) + 1 }))}>下一页</button></nav>
        </section>
        <section className="task-center-detail" aria-label="任务详情" aria-busy={detailLoading}>
          {detailError && <p className="task-center-error" role="alert">{detailError}</p>}
          {!detail && <div className="task-center-empty">{detailLoading ? '正在读取详情…' : '选择一条任务查看详情'}</div>}
          {detail && <>
            <div className="task-center-detail-title"><div><small>{detail.kind === 'video' ? '视频任务' : '图片任务'} · {date(detail.createdAt)}</small><h3>{detail.modelLabel}</h3>{detail.accountLabel && <p>{detail.accountLabel}</p>}</div><span className={`task-center-state ${detail.status}`}>{states[detail.status]}</span></div>
            <div className="task-center-progress"><span>生成<strong>{states[detail.status]}</strong></span><span>文件<strong>{archiveStates[detail.archive.status]}</strong></span><span>费用<strong>{billingStates[detail.billing.status]}</strong></span></div>
            {detail.queryError && <p className="task-center-warning">查询暂不可用：{detail.queryError}</p>}
            {detail.error && <p className="task-center-warning">{detail.error}</p>}
            {detail.status === 'uncertain' && <p className="task-center-warning">本页只核对原记录。请先在上游平台确认原任务及扣费，避免重新生成造成重复花费。</p>}
            {detail.status === 'succeeded' && detail.resultUrl && <div className="task-center-preview" data-video-surface>{detail.kind === 'video' ? <video src={detail.resultUrl} controls preload="none" /> : <img src={detail.resultUrl} alt="该任务的生成图片" loading="lazy" />}{detail.kind === 'video' && <VideoActions taskId={detail.taskId} archiveId={detail.archive.id} videoUrl={detail.resultUrl} label={detail.modelLabel} />}<a className="btn small" href={detail.resultUrl} target="_blank" rel="noreferrer" download>打开／下载{detail.archive.status !== 'ready' ? '（上游临时链接）' : ''}</a></div>}
            {onLocateTask && <button type="button" className="task-center-locate" disabled={locating || !detail.projectId || !detail.nodeId} onClick={() => void locateCanvasNode()}>{locating ? '正在打开画布…' : detail.projectId && detail.nodeId ? '⌖ 在无限画布中定位此节点' : '此任务没有画布节点编号'}</button>}
            {detail.archive.error && <p className="task-center-warning">本机保存：{detail.archive.error}</p>}
            {detail.archive.status === 'failed' && <button type="button" className="btn ghost small" disabled={retrying} onClick={() => void retrySave()}>{retrying ? '正在重试保存…' : '重试保存原文件'}</button>}
            {detail.archive.status === 'missing' && <p className="task-center-warning">备份记录存在，但本地文件已找不到；若上游链接仍可用，请及时下载留存。</p>}
            <section className="task-center-section"><h4>提交内容<button type="button" onClick={() => void copy(detail.prompt)}>复制提示词</button></h4><p className="task-center-prompt">{detail.prompt}</p>
              <dl className="task-center-parameters">{Object.entries(detail.parameters).map(([key, value]) => <div key={key}><dt>{paramNames[key] || key}</dt><dd>{typeof value === 'boolean' ? value ? '开启' : '关闭' : String(value)}</dd></div>)}</dl>
              <p className="task-center-muted">{detail.snapshotAvailable ? '内容来自提交时保存的摘要。' : '这条旧任务没有提交时摘要，展示已有历史信息。'}参考文件备份状态见下方清单，不把指纹当作已备份。</p>
              {detail.submission?.referenceCounts && <p className="task-center-muted">参考图片 {detail.submission.referenceCounts.images} · 音频 {detail.submission.referenceCounts.audios} · 视频 {detail.submission.referenceCounts.videos}</p>}
              <ReferenceManifest detail={detail} />
            </section>
            <section className="task-center-section"><h4>这次花费</h4><div className="task-center-money task-center-money-4"><span>平台实扣<strong>{detail.billing.platformActual !== undefined ? money(detail.billing.platformActual) : '未同步'}</strong></span><span>最初预估<strong>{money(detail.billing.estimated)}</strong></span><span>本地净支出<strong>{money(detail.billing.netLocal)}</strong></span><span>用量结算金额<strong>{money(detail.billing.actual)}</strong></span></div><p className="task-center-muted">{detail.billing.platformActual !== undefined ? `已与 NewToken 平台账单精确核对${detail.billing.platformGroup ? `（分组：${detail.billing.platformGroup}）` : ''}，总消费优先按平台实扣计入。` : '本地净支出＝关联扣费减关联退款。若平台账单尚未同步到本机日志，总消费暂按本地记录计入。'}</p>
              {!detail.billingEvents.length && <p className="task-center-muted">未找到精确关联的账目，不能据此认定免费。未按发生时间猜测合并其他消费。</p>}
              <ol className="task-center-events">{detail.billingEvents.map((event) => <li key={event.id}><div><strong>{event.type === 'expense' ? '扣费' : event.type === 'refund' ? '退回' : '待计价'}</strong><span>{event.type === 'expense' ? '−' : event.type === 'refund' ? '+' : ''}{money(event.amount)}</span></div>{event.source && <small className={`task-center-event-source ${event.source}`}>{billingSourceLabels[event.source] || event.source}</small>}<p>{memberPriceText(event.note || "", member)}</p><time>{date(event.createdAt)}</time></li>)}</ol>
            </section>
            <section className="task-center-section"><h4>归属与编号</h4><dl className="task-center-identifiers"><dt>项目</dt><dd>{detail.projectName || detail.projectId || '快速生成／历史未归属'}</dd><dt>节点</dt><dd>{detail.nodeId || '未记录'}</dd><dt>任务 ID</dt><dd>{detail.taskId || '尚未取得'}{detail.taskId && <button type="button" onClick={() => void copy(detail.taskId!)}>复制</button>}</dd><dt>提交编号</dt><dd>{detail.submissionId || '旧记录未保存'}</dd></dl></section>
            {notice && <p className="task-center-muted" role="status">{notice}</p>}
          </>}
        </section>
      </div>
    </div>
  </div>;
}
