import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { createContext, memo, useContext, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  addEdge,
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Node,
  type NodeProps,
  type OnConnectStart,
  type OnConnectEnd,
  Position,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useReactFlow,
  type EdgeProps,
  type Edge,
  ConnectionLineType,
  SelectionMode,
  PanOnScrollMode,
  type ReactFlowInstance,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { CreateVideoTaskRequest, HistoryEntry, VideoMode, VideoModelInfo, VideoParams } from '../types/video';
import type { CreateImageRequest, ImageModelInfo } from '../types/image';
import type { CanvasVideoRun } from '../hooks/use-canvas-video-tasks';
import { useImageTask } from '../hooks/use-image-task';
import { fetchImageModels } from '../services/image-api';
import { useStableTextarea } from '../hooks/use-stable-textarea';
import { useNodePrompt } from '../hooks/use-node-prompt';
import { measureAudioDuration } from '../utils/assets';
import { resolveCanvasMedia, uploadCanvasAsset } from '../utils/canvas-media';
import { prepareImageReference } from '../utils/prepare-image-reference';
import { displayVideoChannel, modelComparablePrice } from '../utils/video-model-display';
import { getAudioUnsupportedReason, isGenerateAudioEnabled } from '../utils/video-audio';
import { buildCanvasMentionItems } from '../utils/canvas-mentions';
import PromptPillEditor from './PromptPillEditor';
import CanvasFocusPromptDialog from './CanvasFocusPromptDialog';
import { loadCanvasSnapshot, saveCanvasSnapshot, type CanvasSnapshot } from '../utils/canvas-storage';
import { rewriteRemovedCanvasReference } from '../utils/canvas-references';
import './InfiniteCanvas.css';
import TaskCenter from './TaskCenter';
import type { TaskCenterOpenRequest } from './TaskCenter';
import type { TaskCenterCostSummary, TaskCenterLocateTarget } from '../types/tasks';
import { fetchTaskCenter } from '../services/task-center-api';
import VideoActions from './VideoActions';
import ImageAnnotateButton from './ImageAnnotateButton';
import { clampDuration } from '../utils/duration';
import VideoCatalogRefresh from './VideoCatalogRefresh';
import type { VideoToolOutput } from '../types/video-tools';

type CanvasKind = 'text' | 'image' | 'audio' | 'video';
type CanvasMode = VideoMode | 'first-last' | 'image-reference';

const CanvasTaskContext = createContext<{ generations: CanvasVideoRun[]; history: HistoryEntry[]; openTaskCenter: (taskId: string) => void; setHoveredEdge: (next: { targetId: string; sourceId?: string } | null) => void }>({ generations: [], history: [], openTaskCenter: () => undefined, setHoveredEdge: () => undefined });

interface CanvasAssetData {
  [key: string]: unknown;
  kind: CanvasKind;
  label: string;
  content?: string;
  src?: string;
  data?: string;
  duration?: number;
  nodeId?: string;
  taskId?: string;
  onRename?: (id: string, label: string) => void;
  onTextChange?: (id: string, value: string) => void;
  onDraftDirty?: (id: string, dirty: boolean) => void;
  onDelete?: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onCreateVideo?: (id: string) => void;
  onDownload?: (src: string, label: string) => void;
  onAudioCreated?: (id: string, output: VideoToolOutput) => Promise<void>;
  onAnnotateImage?: (id: string, file: File) => Promise<void>;
}

interface CanvasVideoData {
  [key: string]: unknown;
  kind: 'video-generator';
  label: string;
  models: VideoModelInfo[];
  modelId: string;
  mode: CanvasMode;
  prompt: string;
  params: VideoParams;
  references: { images: CanvasAssetData[]; audios: CanvasAssetData[]; videos: CanvasAssetData[] };
  onRename?: (id: string, label: string) => void;
  onDelete?: (id: string) => void;
  onVideoChange?: (id: string, patch: Partial<CanvasVideoData>) => void;
  onDuplicate?: (id: string, prompt: string) => void;
  onAudioCreated?: (id: string, output: VideoToolOutput) => Promise<void>;
  onDraftDirty?: (id: string, dirty: boolean) => void;
  taskId?: string;
  onGenerate?: (payload: CreateVideoTaskRequest, nodeId: string) => void;
  getAvailableAssets?: () => CanvasAssetData[];
  onReferenceAsset?: (targetId: string, sourceId: string) => void;
  onRemoveReference?: (targetId: string, kind: CanvasKind, key: string) => void;
}

interface CanvasImageData {
  [key: string]: unknown;
  kind: 'image-generator';
  label: string;
  models: ImageModelInfo[];
  modelId: string;
  prompt: string;
  ratio: string;
  resolution: string;
  quality: 'auto' | 'low' | 'medium' | 'high';
  references: CanvasAssetData[];
  resultUrl?: string;
  taskId?: string;
  projectId?: string;
  projectName?: string;
  onRename?: (id: string, label: string) => void;
  onDelete?: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onImageChange?: (id: string, patch: Partial<CanvasImageData>) => void;
  onDraftDirty?: (id: string, dirty: boolean) => void;
  getAvailableAssets?: () => CanvasAssetData[];
  onReferenceAsset?: (targetId: string, sourceId: string) => void;
  onRemoveReference?: (targetId: string, key: string) => void;
}

type CanvasNodeData = CanvasAssetData | CanvasVideoData | CanvasImageData;
type CanvasNode = Node<CanvasNodeData>;

/** Opt-in diagnostic: ?canvasPerf=1 exposes per-node render counts without paid requests. */
function traceCanvasRender(id: string) {
  if (typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('canvasPerf')) return;
  const diagnostic = window as Window & { __canvasRenderCounts?: Map<string, number> };
  const counts = diagnostic.__canvasRenderCounts || (diagnostic.__canvasRenderCounts = new Map());
  counts.set(id, (counts.get(id) || 0) + 1);
}

function cleanNumber(value: number) {
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function priceText(model: VideoModelInfo, resolution = model.capabilities.resolutions[0], referenceVideo = false) {
  if (model.billingMode === 'per-request' && model.priceCnyPerRequest !== undefined) return `¥${cleanNumber(model.priceCnyPerRequest)}/条`;
  const price = (referenceVideo ? model.priceCnyPerMillionTokensWithVideoRefByResolution?.[resolution] : undefined)
    ?? model.priceCnyPerMillionTokensByResolution?.[resolution]
    ?? model.priceCnyPerMillionTokens;
  const density = model.estimatedTokensPerSecondByResolution?.[resolution] ?? model.estimatedTokensPerSecond;
  if (model.billingMode === 'per-million-tokens' && price !== undefined) {
    const second = density === undefined
      ? ''
      : ` · 约 ¥${cleanNumber(price * density / 1_000_000)}/秒`;
    return `${model.priceConfidence === 'unverified' ? '旧估·' : model.priceConfidence === 'stale' ? '旧账·' : model.priceConfidence === 'group-estimate' ? '组估·' : ''}¥${cleanNumber(price)}/百万Token${second}`;
  }
  return model.priceCnyPerSecond === undefined ? '价格未公布' : `¥${cleanNumber(model.priceCnyPerSecond)}/秒`;
}

function channelLabel(model: VideoModelInfo, models: VideoModelInfo[]) {
  const success = model.successRate === undefined ? '成功率未知' : `成功率 ${model.successRate}%`;
  return `${model.familyLabel || model.label} · ${displayVideoChannel(model, models)} · ${priceText(model)} · ${success}${model.configured ? '' : ' · 暂不可选，请刷新模型'}`;
}

function familyOptions(models: VideoModelInfo[] = []) {
  const groups = new Map<string, VideoModelInfo[]>();
  for (const model of models.filter((item) => item.configured || item.provider === 'zongheng')) {
    const key = model.familyId || model.id;
    groups.set(key, [...(groups.get(key) || []), model]);
  }
  return [...groups.values()].map((group) => group[0]?.provider === 'zongheng'
    ? [...group].sort((a, b) => modelComparablePrice(a) - modelComparablePrice(b) || a.id.localeCompare(b.id))
    : group);
}

function findModel(models: VideoModelInfo[] = [], id: string) {
  return id ? models.find((model) => model.id === id) : models.find((model) => model.configured) || models[0];
}

function assetKey(asset: CanvasAssetData): string {
  return `${asset.kind}:${asset.nodeId || asset.src || asset.data || asset.label}`;
}

function EditableNodeTitle({ id, label, onRename }: { id: string; label: string; onRename?: (id: string, label: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(label);
  useEffect(() => { if (!editing) setDraft(label); }, [editing, label]);
  const commit = () => {
    const next = draft.trim();
    if (next && next !== label) onRename?.(id, next);
    else setDraft(label);
    setEditing(false);
  };
  return <div className="canvas-node-title-row nodrag">
    {editing ? <input autoFocus aria-label={`重命名：${label}`} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } if (event.key === 'Escape') { event.preventDefault(); setDraft(label); setEditing(false); } }} /> : <strong title={`${label}（双击改名）`} onDoubleClick={() => setEditing(true)}>{label}</strong>}
    <button type="button" className="canvas-node-rename" title={editing ? '完成改名' : '重命名节点'} aria-label={editing ? '完成改名' : `重命名：${label}`} onMouseDown={(event) => event.preventDefault()} onClick={() => editing ? commit() : setEditing(true)}>{editing ? '✓' : '✎'}</button>
  </div>;
}

function AssetNode({ id, data }: NodeProps<CanvasNode>) {
  traceCanvasRender(id);
  const asset = data as CanvasAssetData;
  const { draft: text, update: updateText, flush: flushText, composingRef, onCompositionStart, onCompositionEnd } = useNodePrompt(asset.content || '', (next) => asset.onTextChange?.(id, next), 450, (dirty) => asset.onDraftDirty?.(id, dirty));
  const { ref: textRef, capture: captureText, beginPointerSelect } = useStableTextarea(text, () => composingRef.current);
  const connectStart = useRef({ x: 0, y: 0 });

  return (
    <div className={`canvas-asset-node ${asset.kind}`} data-video-surface>
      <Handle type="target" position={Position.Left} className="canvas-target-handle" />
      <div className="canvas-asset-head">
        <span className="asset-node-label">{asset.kind === 'text' ? '文本 / 大纲' : `${asset.kind === 'image' ? '图片' : asset.kind === 'audio' ? '音频' : '视频'}素材`}</span>
        <button type="button" className="canvas-node-delete" title="删除节点" onClick={() => asset.onDelete?.(id)}>×</button>
      </div>
      <EditableNodeTitle id={id} label={asset.label} onRename={asset.onRename} />
      {asset.kind === 'text' && <textarea ref={textRef} className="nodrag nowheel" value={text} aria-label="大纲与脚本" placeholder="输入整个故事大纲、分镜或脚本…" onPointerDown={beginPointerSelect} onCompositionStart={onCompositionStart} onCompositionEnd={(event) => { onCompositionEnd(event.currentTarget.value); captureText(event.currentTarget); }} onSelect={(event) => captureText(event.currentTarget)} onScroll={(event) => captureText(event.currentTarget)} onBlur={() => flushText()} onChange={(event) => { captureText(event.currentTarget); updateText(event.target.value); }} />}
      {asset.kind === 'image' && asset.src && <img src={asset.src} alt={asset.label} loading="lazy" decoding="async" />}
      {asset.kind === 'image' && asset.src && asset.onAnnotateImage && <div className="video-node-actions nodrag"><ImageAnnotateButton src={asset.src} name={asset.label} onSave={file => asset.onAnnotateImage!(id, file)} /></div>}
      {asset.kind === 'audio' && asset.src && <audio className="nodrag" controls preload="none" src={asset.src} />}
      {asset.kind === 'video' && asset.src && <><video className="nodrag" controls preload="none" src={asset.src} /><VideoActions taskId={asset.taskId} videoUrl={asset.src} label={asset.label} onAudioCreated={asset.onAudioCreated ? (output) => asset.onAudioCreated!(id, output) : undefined} /><div className="video-node-actions nodrag"><button type="button" onClick={() => asset.onDownload?.(asset.src!, asset.label)}>下载视频</button></div></>}
      <div className="canvas-asset-connect" title="拖动连接到视频节点">
        <Handle type="source" position={Position.Right} id="source" className="canvas-source-handle nodrag" title="拖动连线；单击创建视频节点" onPointerDownCapture={(event) => { connectStart.current = { x: event.clientX, y: event.clientY }; }} onClick={(event) => { event.stopPropagation(); if (Math.hypot(event.clientX - connectStart.current.x, event.clientY - connectStart.current.y) < 5) asset.onCreateVideo?.(id); }}><span>＋</span></Handle>
      </div>
    </div>
  );
}

function VideoGeneratorNode({ id, data }: NodeProps<CanvasNode>) {
  traceCanvasRender(id);
  const video = data as CanvasVideoData;
  const member = useMemberPrice();
  const [modelProvider, setModelProvider] = useState('all');
  const { draft: prompt, update: updatePrompt, flush: flushPrompt, composingRef, onCompositionStart } = useNodePrompt(video.prompt, (next) => video.onVideoChange?.(id, { prompt: next }), 450, (dirty) => video.onDraftDirty?.(id, dirty));
  const { generations, history, openTaskCenter, setHoveredEdge } = useContext(CanvasTaskContext);
  const nodeRuns = generations.filter((run) => run.nodeId === id);
  const live = nodeRuns[0];
  const nodeHistoryVersions = useMemo(() => history
    .filter((entry) => entry.nodeId === id)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt), [history, id]);
  const [selectedVersionTaskId, setSelectedVersionTaskId] = useState('');
  useEffect(() => {
    if (live?.status === 'creating') setSelectedVersionTaskId('');
  }, [live?.status]);
  const selectedHistoryEntry = selectedVersionTaskId
    ? nodeHistoryVersions.find((entry) => entry.taskId === selectedVersionTaskId)
    : undefined;
  const viewingLive = !selectedHistoryEntry || (live?.task?.id === selectedHistoryEntry.taskId);
  const activeLive = viewingLive ? live : undefined;
  const recorded = selectedHistoryEntry
    || (video.taskId && live?.status !== 'creating' && (!live?.task || live.task.id === video.taskId) ? history.find((entry) => entry.taskId === video.taskId) : undefined);
  const currentTask = activeLive?.task || undefined;
  const taskStatus = currentTask?.status || recorded?.status;
  const archivedVideoUrl = recorded?.videoUrl?.startsWith('/api/media/archive/') ? recorded.videoUrl : undefined;
  const resultUrl = currentTask?.content?.localVideoUrl || archivedVideoUrl || currentTask?.content?.videoUrlHd || currentTask?.content?.videoUrl || recorded?.videoUrl;
  const taskCenterTaskId = selectedHistoryEntry?.taskId || video.taskId || currentTask?.id;
  const [previewImage, setPreviewImage] = useState<CanvasAssetData | null>(null);
  const [focusEditorOpen, setFocusEditorOpen] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previewCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!previewImage) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPreviewImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    previewCloseButtonRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previewTriggerRef.current?.focus();
    };
  }, [previewImage]);
  const [resolving, setResolving] = useState(false);
  const [resolveProgress, setResolveProgress] = useState({ done: 0, total: 0 });
  const resolvingRef = useRef(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!live?.cooldownUntil || live.cooldownUntil <= Date.now()) return;
    setClock(Date.now());
    const timer = window.setInterval(() => { const now = Date.now(); setClock(now); if (now >= live.cooldownUntil) window.clearInterval(timer); }, 500);
    return () => window.clearInterval(timer);
  }, [live?.cooldownUntil]);
  const cooldownSeconds = Math.max(0, Math.ceil(((live?.cooldownUntil || 0) - clock) / 1000));
  const busy = resolving || live?.status === 'creating' || (live?.status === 'waiting' && !live.task);
  const nodePending = live?.status === 'creating' || live?.status === 'polling' || taskStatus === 'queued' || taskStatus === 'running' || taskStatus === 'unknown';
  // The original submission may later be reconciled to a known failed task.
  // Its terminal history error is authoritative for that same task; do not
  // keep showing the earlier ambiguous submission message over the result.
  const taskError = (taskStatus === 'failed' || taskStatus === 'cancelled')
    ? recorded?.error || currentTask?.error?.message || activeLive?.error
    : currentTask?.error?.message || activeLive?.error || recorded?.error;
  const taskLabel = resultUrl ? '生成成功' : taskStatus === 'failed' || taskStatus === 'cancelled' ? '生成失败' : activeLive?.status === 'waiting' && activeLive.submissionPending ? '原提交待确认' : activeLive?.status === 'waiting' ? '查询暂时中断，任务可能仍在生成' : activeLive?.status === 'failed' && nodePending ? '查询暂时中断，任务可能仍在生成' : activeLive?.status === 'failed' ? '生成失败' : nodePending ? (activeLive?.status === 'creating' ? '正在提交任务…' : taskStatus === 'queued' ? '排队中…' : '正在生成…') : null;
  const pendingCaretRef = useRef<{ value: string; caret: number } | null>(null);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const pickingMention = useRef(false);
  const [mentionPosition, setMentionPosition] = useState({ left: 0, top: 88, width: 320 });
  const [activeMention, setActiveMention] = useState(0);
  const [modelQuery, setModelQuery] = useState('');
  const updateMentionFromEditor = (value: string, cursor: number, caretRect: { left: number; top: number; height: number } | null) => {
    const match = /@([^@\n\s]*)$/.exec(value.slice(0, cursor));
    setMention(match ? { start: cursor - match[0].length, end: cursor, query: match[1] } : null);
    if (match) {
      const menuWidth = 320;
      const left = Math.max(0, Math.min(caretRect?.left ?? 0, 440 - menuWidth));
      const top = (caretRect?.top ?? 24) + (caretRect?.height ?? 18) + 6;
      setMentionPosition({ left, top, width: menuWidth });
    }
    setActiveMention(0);
  };
  const mentionItems = useMemo(() => (mention
    ? buildCanvasMentionItems({
        availableAssets: video.getAvailableAssets?.() || [...video.references.images, ...video.references.audios, ...video.references.videos],
        references: video.references,
        query: mention.query,
        getKey: assetKey,
      })
    : []), [mention?.query, !!mention, video.getAvailableAssets, video.references]);
  const linkedMentionCount = useMemo(() => mentionItems.filter((item) => item.linked).length, [mentionItems]);
  const unlinkedMentionCount = mentionItems.length - linkedMentionCount;
  const activeMentionRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (mention) activeMentionRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeMention, mention]);
  const selectMention = (item: typeof mentionItems[number]) => {
    if (!mention) return;
    const references = { images: [...video.references.images], audios: [...video.references.audios], videos: [...video.references.videos] };
    const bucket = item.asset.kind === 'image' ? references.images : item.asset.kind === 'audio' ? references.audios : references.videos;
    if (!item.linked) bucket.push(item.asset);
    const inserted = `${item.token} `;
    const nextPrompt = prompt.slice(0, mention.start) + inserted + prompt.slice(mention.end);
    const cursor = mention.start + inserted.length;
    pendingCaretRef.current = { value: nextPrompt, caret: cursor };
    flushPrompt(nextPrompt);
    video.onVideoChange?.(id, { references });
    if (item.asset.nodeId) video.onReferenceAsset?.(id, item.asset.nodeId);
    setMention(null);
  };
  const model = findModel(video.models, video.modelId);
  const caps = model?.capabilities;
  const audioEnabled = isGenerateAudioEnabled(model, video.params.generateAudio);
  const audioReason = getAudioUnsupportedReason(model);
  const groups = useMemo(() => familyOptions(video.models), [video.models]);
  const normalizedModelQuery = modelQuery.trim().toLocaleLowerCase();
  const filteredGroups = useMemo(() => groups.map((group) => group.filter((item) => (modelProvider === 'all' || item.provider === modelProvider) && (!normalizedModelQuery || `${item.provider === 'zongheng' ? '纵横科技' : item.provider === 'newtoken' ? 'NewToken' : '火山直连'} ${item.familyLabel || item.label} ${item.channelLabel || ''} ${priceText(item)} ${item.successRate ?? ''}`.toLocaleLowerCase().includes(normalizedModelQuery)))).filter((group) => group.length > 0), [groups, normalizedModelQuery, modelProvider]);
  const visibleModelIds = useMemo(() => new Set(filteredGroups.flat().map((item) => item.id)), [filteredGroups]);
  const groupedOptions = useMemo(() => filteredGroups.map((group) => <optgroup key={group[0].familyId || group[0].id} label={group[0].familyLabel || group[0].label}>{group.map((item) => <option key={item.id} value={item.id} disabled={!item.configured}>{memberPriceText(channelLabel(item, video.models), member)}</option>)}</optgroup>), [filteredGroups, video.models, member]);
  const visibleModelCount = visibleModelIds.size;
  const imageCount = video.references.images.length;
  const hasAudio = video.references.audios.length > 0;
  const hasVideo = video.references.videos.length > 0;
  const mediaCount = imageCount + video.references.audios.length + video.references.videos.length;
  const modeValid = video.mode === 'text2video'
    ? mediaCount === 0
    : video.mode === 'first-last'
      ? imageCount === 2 && !hasAudio && !hasVideo
      : video.mode === 'image2video' || video.mode === 'image-reference'
        ? imageCount > 0 && !hasAudio && !hasVideo
        : imageCount > 0 || hasVideo;
  const hasRemovedReference = /【已移除(图片|音频|视频)\d+】/.test(prompt);
  const referenceLimitReason = caps ? (() => {
    const issues = [
      imageCount > caps.maxReferenceImages ? `图片 ${imageCount}/${caps.maxReferenceImages} 张` : '',
      video.references.audios.length > caps.maxReferenceAudios ? `音频 ${video.references.audios.length}/${caps.maxReferenceAudios} 段` : '',
      video.references.videos.length > (caps.maxReferenceVideos ?? 0) ? `视频 ${video.references.videos.length}/${caps.maxReferenceVideos ?? 0} 段` : '',
      model?.provider === 'newtoken' && model.apiProtocol !== 'official-tasks' && video.references.audios.length > 0 && caps.maxReferenceAudios === 0 ? '该 NewToken 兼容渠道不支持参考音频' : '',
      model?.provider === 'zongheng' && mediaCount > 50 ? `素材合计 ${mediaCount}/50 项` : '',
    ].filter(Boolean);
    if (!issues.length) return '';
    return `参考素材超出当前渠道上限：${[...new Set(issues)].join('、')}。请减少对应素材或切换支持更多素材的渠道；素材不会自动删除。`;
  })() : '';
  const canGenerate = !!model?.configured && prompt.trim().length > 0 && modeValid && !hasRemovedReference && !referenceLimitReason && !busy && cooldownSeconds === 0;
  const checkingOriginal = live?.nodeId === id && live.status === 'waiting' && live.submissionPending === true;
  const patch = (next: Partial<CanvasVideoData>) => video.onVideoChange?.(id, next);
  const updateParams = (next: Partial<VideoParams>) => patch({ params: { ...video.params, ...next } });
  const submit = async () => {
    if (!model || !canGenerate || resolvingRef.current) return;
    resolvingRef.current = true;
    setResolving(true);
    const total = video.references.images.length + video.references.audios.length + video.references.videos.length;
    let done = 0;
    setResolveProgress({ done, total });
    const prepare = async (value: string) => {
      const result = await resolveCanvasMedia(value);
      setResolveProgress({ done: ++done, total });
      return result;
    };
    flushPrompt();
    const mappedMode: VideoMode = video.mode === 'full-reference' ? 'full-reference' : video.mode === 'text2video' ? 'text2video' : 'image2video';
    try {
      const [images, audios, videos] = await Promise.all([
        Promise.all(video.references.images.map((item) => prepare(item.data || item.src || ''))),
        Promise.all(video.references.audios.map(async (item) => ({ dataUrl: await prepare(item.data || item.src || ''), duration: item.duration }))),
        Promise.all(video.references.videos.map((item) => prepare(item.data || item.src || ''))),
      ]);
      video.onGenerate?.({
      model: model.id,
      mode: mappedMode,
      prompt: prompt.trim(),
      images: images.filter(Boolean),
      referenceMetadata: {
        images: video.references.images.filter((_, index) => !!images[index]).map((item) => ({ id: item.nodeId, name: item.label })),
        audios: video.references.audios.map((item) => ({ id: item.nodeId, name: item.label })),
        videos: video.references.videos.filter((_, index) => !!videos[index]).map((item) => ({ id: item.nodeId, name: item.label })),
      },
      audios,
      videos: videos.filter(Boolean),
      persons: [],
      parameters: {
        ...video.params,
        generateAudio: audioEnabled,
      },
      }, id);
    } catch (error) {
      window.alert(`读取画布素材失败，未提交生成任务：${error instanceof Error ? error.message : '未知错误'}`);
    } finally {
      resolvingRef.current = false;
      setResolving(false);
    }
  };

  return (
    <>
    <div className="canvas-video-node" data-video-surface>
      <Handle type="target" position={Position.Left} className="canvas-target-handle" />
      <div className="canvas-video-head"><div><span className="asset-node-label">视频生成节点</span><EditableNodeTitle id={id} label={video.label} onRename={video.onRename} /></div><div className="canvas-video-head-actions"><button type="button" className="canvas-node-duplicate nodrag" onClick={() => { flushPrompt(); video.onDuplicate?.(id, prompt); }}>创建副本</button><button type="button" className="canvas-node-delete" title="删除节点" onClick={() => video.onDelete?.(id)}>×</button></div></div>
      {taskLabel && <div className={`canvas-task-status nodrag nowheel ${resultUrl ? 'succeeded' : taskLabel === '生成失败' ? 'failed' : 'pending'}`} role="status" aria-live="polite">
        <div className="canvas-task-status-head">
          <strong>{resultUrl ? '✓' : taskLabel === '生成失败' ? '⚠' : '◷'} {taskLabel}</strong>
          {nodeHistoryVersions.length > 1 && (
            <div className="canvas-version-tabs" role="tablist" aria-label="节点生成版本">
              {nodeHistoryVersions.map((entry, idx) => {
                const isActive = (selectedHistoryEntry?.taskId || (viewingLive && currentTask?.id) || nodeHistoryVersions.at(-1)?.taskId) === entry.taskId;
                return (
                  <button
                    key={entry.taskId}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`canvas-version-tab${isActive ? ' active' : ''}`}
                    title={`${entry.modelLabel} · ${new Date(entry.createdAt).toLocaleString('zh-CN')}`}
                    onClick={() => setSelectedVersionTaskId(entry.taskId)}
                  >
                    V{idx + 1}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {nodePending && <div className="enhancement-progress-track is-active" role="progressbar" aria-label="生成任务处理中（平台未提供百分比）"><span /></div>}
        {(currentTask?.id || selectedHistoryEntry?.taskId || video.taskId) && <small>任务 ID：{selectedHistoryEntry?.taskId || currentTask?.id || video.taskId}</small>}
        {taskError && !resultUrl && <span>{taskError}</span>}
        {checkingOriginal && <button type="button" className="btn ghost small nodrag" onClick={() => activeLive?.onCheckSubmission?.()}>核对原提交</button>}
        {resultUrl && <><video controls preload="metadata" src={resultUrl} /><VideoActions taskId={selectedHistoryEntry?.taskId || currentTask?.id || video.taskId} videoUrl={resultUrl} label={video.label} onAudioCreated={video.onAudioCreated ? (output) => video.onAudioCreated!(id, output) : undefined} /><a href={resultUrl} download target="_blank" rel="noreferrer">下载视频</a></>}
      </div>}
      {mediaCount > 0 && (
        <div className="canvas-reference-summary">
          已关联 {mediaCount} 项（{[
            imageCount ? `${imageCount} 图` : '',
            video.references.audios.length ? `${video.references.audios.length} 音` : '',
            video.references.videos.length ? `${video.references.videos.length} 视频` : '',
          ].filter(Boolean).join(' · ')}）
        </div>
      )}
      <div className="canvas-reference-strip">
        {(['images', 'audios', 'videos'] as const).flatMap((bucket) => video.references[bucket].map((item, index) => {
          const refLabel = `${item.kind === 'image' ? '图片' : item.kind === 'audio' ? '音频' : '视频'}${index + 1}`;
          const isUsedInPrompt = new RegExp(`@?${refLabel}(?!\\d)`).test(prompt);
          return <span key={assetKey(item)} className={`reference-chip ${item.kind}${isUsedInPrompt ? ' is-referenced' : ''}`} title={`${item.label}${isUsedInPrompt ? '（已在提示词中引用）' : '（尚未在提示词中引用）'}`} onMouseEnter={() => { if (item.nodeId) setHoveredEdge({ targetId: id, sourceId: item.nodeId }); }} onMouseLeave={() => setHoveredEdge(null)}>
          {item.kind === 'image' && (item.data || item.src) && <button type="button" className="reference-thumbnail-open nodrag" title={`点击放大查看：${item.label}`} aria-label={`放大查看参考图片：${item.label}`} onClick={(event) => { previewTriggerRef.current = event.currentTarget; setPreviewImage(item); }}><img src={item.data || item.src} alt="" /></button>}<span>{refLabel} · {item.label}</span>{isUsedInPrompt && <i className="reference-used-badge">已引用</i>}
          <button type="button" className="reference-remove-button nodrag" title="移除引用（保留原素材）" aria-label={`移除引用：${item.label}`} onClick={() => { flushPrompt(); setHoveredEdge(null); video.onRemoveReference?.(id, item.kind, assetKey(item)); }}>×</button>
        </span>;
        }))}
        {imageCount === 0 && !hasAudio && !hasVideo && <span className="reference-empty">从素材节点右侧 ＋ 拖线到这里</span>}
      </div>
      {hasRemovedReference && <div className="canvas-reference-warning">已移除的素材仍被提示词引用，请修改【已移除…】后再生成。</div>}
      <div className="canvas-prompt-toolbar nodrag nopan">
        <span>提示词{prompt.length > 0 ? ` · ${prompt.length} 字` : ''}</span>
        <div className="canvas-prompt-toolbar-actions">
          {prompt.length > 0 && (
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(prompt).then(() => { setPromptCopied(true); window.setTimeout(() => setPromptCopied(false), 1400); }); }}>
              {promptCopied ? '✓ 已复制' : '复制'}
            </button>
          )}
          <button type="button" onClick={() => setFocusEditorOpen(true)} title="宽屏专注编写长分镜提示词">⤢ 大屏编辑</button>
        </div>
      </div>
      <div className="canvas-prompt-editor nodrag nowheel">
        <PromptPillEditor
          value={prompt}
          counts={{ images: imageCount, audios: video.references.audios.length, videos: video.references.videos.length }}
          className="canvas-video-prompt canvas-pill-editor nodrag nowheel"
          placeholder="描述画面，输入 @ 按文件名和缩略图引用素材…"
          ariaLabel="视频提示词"
          ariaExpanded={!!mention}
          ariaControls={mention ? `canvas-mentions-${id}` : undefined}
          pendingCaretRef={pendingCaretRef}
          onCompositionStateChange={(isComposing) => {
            if (isComposing) onCompositionStart();
          }}
          onChange={(next) => {
            composingRef.current = false;
            updatePrompt(next);
          }}
          onCursorActivity={(val, cursor, caretRect) => updateMentionFromEditor(val, cursor, caretRect)}
          onBlur={(event) => {
            if (pickingMention.current || (event.relatedTarget && event.currentTarget.parentElement?.contains(event.relatedTarget))) return;
            flushPrompt();
            setMention(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (!mention) return;
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMention(null); }
            if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && mentionItems.length) { event.preventDefault(); setActiveMention((current) => (current + (event.key === 'ArrowDown' ? 1 : -1) + mentionItems.length) % mentionItems.length); }
            if ((event.key === 'Enter' || event.key === 'Tab') && mentionItems.length) { event.preventDefault(); selectMention(mentionItems[Math.min(activeMention, mentionItems.length - 1)]); }
          }}
        />
        {mention && <div id={`canvas-mentions-${id}`} className="canvas-mention-menu nodrag nowheel" style={mentionPosition} role="listbox" aria-label="引用画布素材" onPointerDownCapture={() => { pickingMention.current = true; }} onPointerCancel={() => { pickingMention.current = false; }}>
          <div className="canvas-mention-heading">引用素材 · 已关联优先，未关联选中后自动连接</div>
          {mentionItems.length === 0 && <div className="canvas-mention-empty">没有匹配素材，请先上传或换一个文件名搜索</div>}
          {mentionItems.map((item, index) => {
            const showSection = index === 0 || mentionItems[index - 1].linked !== item.linked;
            return (
              <div key={assetKey(item.asset)}>
                {showSection && (
                  <div className="canvas-mention-section">
                    {item.linked ? `已关联到本节点（${linkedMentionCount}）` : `画布其他素材 · 选中后关联（${unlinkedMentionCount}）`}
                  </div>
                )}
                <button ref={index === activeMention ? activeMentionRef : undefined} type="button" role="option" aria-selected={index === activeMention} className={`canvas-mention-item${item.linked ? ' is-linked' : ''}${index === activeMention ? ' active' : ''}`} onMouseEnter={() => setActiveMention(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { pickingMention.current = false; selectMention(item); }}>
                  {item.asset.kind === 'image' ? <img src={item.asset.data || item.asset.src} alt={item.asset.label} /> : <span className="canvas-mention-icon">{item.asset.kind === 'audio' ? '♫' : '▶'}</span>}
                  <span className="canvas-mention-info"><span title={item.asset.label}>{item.asset.label}</span><small>{item.token} · {item.linked ? '已关联' : '选中后关联'}</small></span>
                </button>
              </div>
            );
          })}
        </div>}
      </div>
      <div className="canvas-video-controls">
        <div className="canvas-provider-picker nodrag nopan" role="group" aria-label="视频模型来源">
          {([['all', '全部'], ['newtoken', '中转通道'], ['ark', '火山直连']] as const).map(([provider, label]) => <button key={provider} type="button" aria-pressed={modelProvider === provider} onClick={() => { setModelProvider(provider); setModelQuery(''); }}>{label}</button>)}
        </div>
        <VideoCatalogRefresh models={video.models} />
        <label className="canvas-model-search"><span>搜索模型 / 渠道{normalizedModelQuery ? ` · ${visibleModelCount} 个匹配` : ''}</span><input className="nodrag" value={modelQuery} onChange={(event) => setModelQuery(event.target.value)} placeholder="输入 2.5、便宜、API 5、成功率…" /></label>
        <label><span>模型 / 渠道</span><select className="nodrag" value={video.modelId} onChange={(event) => patch({ modelId: event.target.value })}>{model && !visibleModelIds.has(model.id) && <optgroup label="当前选择（不属于当前筛选）"><option value={model.id} disabled={!model.configured}>{memberPriceText(channelLabel(model, video.models), member)}</option></optgroup>}{!model && <option value={video.modelId} disabled>所选渠道暂未加载，请刷新模型</option>}{groupedOptions}</select></label>
        {visibleModelCount === 0 && <small role="status">没有匹配的渠道，请清空搜索或刷新模型。</small>}
        <label><span>生成模式</span><select className="nodrag" value={video.mode} onChange={(event) => patch({ mode: event.target.value as CanvasMode })}><option value="full-reference">全能参考 · 图片 / 音频 / 视频</option><option value="image2video">图生视频 · 图片</option><option value="first-last" disabled={model?.provider === 'zongheng'}>首帧 / 尾帧 · 两张图片{model?.provider === 'zongheng' ? '（该渠道未确认）' : ''}</option><option value="image-reference">图片参考 · 图片</option><option value="text2video">文生视频 · 仅提示词</option></select></label>
        <div className="canvas-control-row"><label><span>比例</span><select className="nodrag" value={video.params.ratio} onChange={(event) => updateParams({ ratio: event.target.value })}>{(caps?.ratios || ['16:9']).map((ratio) => <option key={ratio} value={ratio}>{ratio === 'auto' ? '自动（上游默认）' : ratio}</option>)}</select></label><label><span>清晰度</span><select className="nodrag" value={video.params.resolution} onChange={(event) => updateParams({ resolution: event.target.value })}>{(caps?.resolutions || ['720p']).map((resolution) => <option key={resolution}>{resolution}</option>)}</select></label></div>
        <div className="canvas-control-row"><label className="canvas-duration"><span>视频时长</span>{caps?.durationOptions && caps.durationOptions.length > 1 ? <><input className="nodrag" type="range" min={0} max={caps.durationOptions.length - 1} step={1} value={Math.max(0, caps.durationOptions.indexOf(video.params.duration))} aria-label="视频时长（秒）" aria-valuetext={`${video.params.duration} 秒`} onChange={(event) => updateParams({ duration: caps.durationOptions![Number(event.target.value)] })} /><em>{video.params.duration}s</em></> : caps && caps.duration.min === caps.duration.max ? <em>固定 {caps.duration.min}s</em> : <><input className="nodrag" type="range" min={caps?.duration.min || 4} max={caps?.duration.max || 30} step={caps?.duration.step || 1} value={video.params.duration} onChange={(event) => updateParams({ duration: Number(event.target.value) })} /><em>{video.params.duration}s</em></>}</label><div className="canvas-audio-control nodrag nopan"><label className={`canvas-check nodrag nopan${caps?.audio ? '' : ' is-disabled'}`} title={audioReason || undefined}><input className="nodrag nopan" type="checkbox" checked={audioEnabled} disabled={!caps?.audio} aria-describedby={audioReason ? `canvas-audio-reason-${id}` : undefined} onChange={(event) => updateParams({ generateAudio: event.target.checked })} /><span>生成音频</span></label>{audioReason && <small id={`canvas-audio-reason-${id}`} className="canvas-audio-reason">{audioReason}</small>}</div></div>
        {referenceLimitReason && <small className="form-error" role="alert">{referenceLimitReason}</small>}
      </div>
      {nodeRuns.length > 1 && <div className="panel-note">本节点已有 {nodeRuns.length} 条任务；每条的进度和结果可在任务中心查看。</div>}
      {resolving && <div className="panel-note" role="status" aria-live="polite">正在读取参考素材 {resolveProgress.done}/{resolveProgress.total}，素材较大时需要等待；尚未提交生成任务。</div>}
      <div className="canvas-video-footer"><span>{model ? memberPriceText(priceText(model, video.params.resolution, video.references.videos.length > 0), member) : '价格待确认'} · {model?.successRate === undefined ? '成功率未知' : `成功率 ${model.successRate}%`}</span><div className="canvas-video-footer-actions">{taskCenterTaskId && <button type="button" className="canvas-task-center-link nodrag" onClick={() => openTaskCenter(taskCenterTaskId)}>任务详情</button>}<button type="button" className="canvas-generate-button" disabled={checkingOriginal ? false : !canGenerate} onClick={() => checkingOriginal ? live?.onCheckSubmission?.() : void submit()}>{checkingOriginal ? '核对原提交' : referenceLimitReason ? '参考素材超限' : cooldownSeconds > 0 ? `${cooldownSeconds} 秒后可再生成` : busy ? '正在提交…' : canGenerate ? taskLabel === '生成失败' ? '重新生成 ↑' : '生成视频 ↑' : '检查提示词与素材'}</button></div></div>
      <Handle type="source" position={Position.Right} id="source" className="canvas-source-handle" />
    </div>
    {previewImage && createPortal(<div className="canvas-image-lightbox" role="dialog" aria-modal="true" aria-label={`参考图片：${previewImage.label}`} onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewImage(null); }}>
      <button ref={previewCloseButtonRef} type="button" className="canvas-image-lightbox-close" aria-label="关闭图片预览" onClick={() => setPreviewImage(null)}>×</button>
      <figure><img src={previewImage.data || previewImage.src} alt={previewImage.label} /><figcaption>{previewImage.label}</figcaption></figure>
    </div>, document.body)}
    {focusEditorOpen && (
      <CanvasFocusPromptDialog
        nodeTitle={video.label}
        value={prompt}
        counts={{ images: imageCount, audios: video.references.audios.length, videos: video.references.videos.length }}
        chips={[
          ...video.references.images.map((item, i) => ({ token: `图片${i + 1}`, label: item.label, kind: 'image' as const, thumb: item.data || item.src })),
          ...video.references.audios.map((item, i) => ({ token: `音频${i + 1}`, label: item.label, kind: 'audio' as const })),
          ...video.references.videos.map((item, i) => ({ token: `视频${i + 1}`, label: item.label, kind: 'video' as const })),
        ]}
        onChange={(next) => updatePrompt(next)}
        onClose={() => { flushPrompt(); setFocusEditorOpen(false); }}
      />
    )}
    </>
  );
}

function ImageGeneratorNode({ id, data }: NodeProps<CanvasNode>) {
  traceCanvasRender(id);
  const image = data as CanvasImageData;
  const member = useMemberPrice();
  const { status, task, error, fallbackModelId, submissionPending, start, resume, retrySubmission, reset } = useImageTask();
  // Persisted snapshots deliberately omit callback functions and may render
  // for one frame before the catalogue is reattached. Keep that frame safe.
  const models = image.models || [];
  const references = image.references || [];
  const patch = (next: Partial<CanvasImageData>) => image.onImageChange?.(id, next);
  const { draft: prompt, update: updatePrompt, flush: flushPrompt, composingRef, onCompositionStart } = useNodePrompt(image.prompt || '', (next) => image.onImageChange?.(id, { prompt: next }), 450, (dirty) => image.onDraftDirty?.(id, dirty));
  const pendingCaretRef = useRef<{ value: string; caret: number } | null>(null);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const pickingMention = useRef(false);
  const [mentionPosition, setMentionPosition] = useState({ left: 0, top: 88, width: 320 });
  const [activeMention, setActiveMention] = useState(0);
  const [modelQuery, setModelQuery] = useState('');
  const [focusEditorOpen, setFocusEditorOpen] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const updateMentionFromEditor = (value: string, cursor: number, caretRect: { left: number; top: number; height: number } | null) => {
    const match = /@([^@\n\s]*)$/.exec(value.slice(0, cursor));
    setMention(match ? { start: cursor - match[0].length, end: cursor, query: match[1] } : null);
    if (match) {
      const menuWidth = 320;
      const left = Math.max(0, Math.min(caretRect?.left ?? 0, 440 - menuWidth));
      const top = (caretRect?.top ?? 24) + (caretRect?.height ?? 18) + 6;
      setMentionPosition({ left, top, width: menuWidth });
    }
    setActiveMention(0);
  };
  const mentionItems = useMemo(() => (mention
    ? buildCanvasMentionItems({
        availableAssets: image.getAvailableAssets?.() || references,
        references: { images: references, audios: [], videos: [] },
        query: mention.query,
        allowedKinds: ['image'],
        getKey: assetKey,
      })
    : []), [mention?.query, !!mention, image.getAvailableAssets, references]);
  const linkedMentionCount = useMemo(() => mentionItems.filter((item) => item.linked).length, [mentionItems]);
  const unlinkedMentionCount = mentionItems.length - linkedMentionCount;
  const activeMentionRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (mention) activeMentionRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeMention, mention]);
  const selectMention = (item: typeof mentionItems[number]) => {
    if (!mention) return;
    const inserted = `${item.token} `;
    const nextPrompt = prompt.slice(0, mention.start) + inserted + prompt.slice(mention.end);
    const cursor = mention.start + inserted.length;
    pendingCaretRef.current = { value: nextPrompt, caret: cursor };
    updatePrompt(nextPrompt);
    flushPrompt(nextPrompt);
    if (!item.linked && item.asset.nodeId) image.onReferenceAsset?.(id, item.asset.nodeId);
    setMention(null);
  };
  const model = models.find((item) => item.id === image.modelId)
    || models.find((item) => item.configured)
    || models[0];
  const normalizedModelQuery = modelQuery.trim().toLocaleLowerCase();
  const filteredModels = useMemo(() => models.filter((item) => !normalizedModelQuery || `${item.familyLabel} ${item.channelLabel} ${item.resolutions.join(' ')} ${item.priceCnyPerImage ?? ''}`.toLocaleLowerCase().includes(normalizedModelQuery)), [models, normalizedModelQuery]);
  const visibleModelIds = useMemo(() => new Set(filteredModels.map((item) => item.id)), [filteredModels]);
  const modelOptions = useMemo(() => filteredModels.map((item) => <option key={item.id} value={item.id} disabled={!item.configured}>{item.familyLabel} · {item.channelLabel} · {item.priceCnyPerImage === undefined ? '价格未知' : memberPriceText(`¥${cleanNumber(item.priceCnyPerImage)}/张`, member)}</option>), [filteredModels, member]);
  const busy = status === 'creating' || status === 'polling' || status === 'archiving' || status === 'waiting';
  const resultUrl = task?.localImageUrl || task?.imageUrl || image.resultUrl;

  useEffect(() => {
    if (!image.taskId || status !== 'idle') return;
    void resume(image.taskId);
  }, [image.taskId, status, resume]);

  useEffect(() => {
    if (fallbackModelId && fallbackModelId !== image.modelId && models.some((item) => item.id === fallbackModelId && item.configured)) {
      patch({ modelId: fallbackModelId });
    }
  }, [fallbackModelId]);

  useEffect(() => {
    if (!task?.imageUrl || (task.imageUrl === image.resultUrl && task.id === image.taskId)) return;
    patch({ resultUrl: task.localImageUrl || task.imageUrl, taskId: task.id || image.taskId });
  }, [task?.id, task?.imageUrl, task?.localImageUrl]);

  const submit = async () => {
    if (!model?.configured || !prompt.trim() || busy) return;
    flushPrompt(prompt);
    reset();
    let images: string[];
    try { images = await Promise.all(references.map(async (item) => prepareImageReference(await resolveCanvasMedia(item.data || item.src || '')))); }
    catch (error) { window.alert(`读取参考图失败，未提交生成任务：${error instanceof Error ? error.message : '未知错误'}`); return; }
      const request: CreateImageRequest = {
      model: model.id,
      prompt: prompt.trim(),
      images: images.filter(Boolean),
      referenceMetadata: { images: references.filter((_, index) => !!images[index]).map((item) => ({ id: item.nodeId, name: item.label })) },
      ratio: image.ratio || model.ratios[0] || '1:1',
      resolution: image.resolution || model.resolutions[0] || '1k',
      quality: image.quality || 'auto',
      projectId: image.projectId,
      projectName: image.projectName,
      nodeId: id,
    };
    await start(request);
  };

  return (
    <div className="canvas-image-generator-node">
      <Handle type="target" position={Position.Left} className="canvas-target-handle" />
      <div className="canvas-video-head">
        <div><span className="asset-node-label">图片生成节点</span><EditableNodeTitle id={id} label={image.label} onRename={image.onRename} /></div>
        <div className="canvas-video-head-actions"><button type="button" className="canvas-node-duplicate nodrag" onClick={() => { flushPrompt(); image.onDuplicate?.(id); }}>创建副本</button><button type="button" className="canvas-node-delete" title="删除节点" onClick={() => image.onDelete?.(id)}>×</button></div>
      </div>
      {resultUrl ? (
        <div className="canvas-image-result nodrag nowheel">
          <img src={resultUrl} alt="生成结果" loading="lazy" decoding="async" />
          <a href={resultUrl} target="_blank" rel="noreferrer" download>下载图片</a>
        </div>
      ) : busy ? (
        <div className="canvas-image-status pending">
          ◷ {status === 'creating' ? '正在提交生图任务…' : status === 'waiting' ? (submissionPending ? '提交结果待核实：未收到任务编号，请核对平台账单' : '查询暂时中断，可继续查询任务') : status === 'archiving' ? '图片已生成，正在保存到本机…' : '正在生成图片…'}
          {status === 'waiting' && <button type="button" className="btn ghost small nodrag" onClick={() => submissionPending ? retrySubmission() : image.taskId && void resume(image.taskId)}>{submissionPending ? '核对原提交' : '继续查询'}</button>}
        </div>
      ) : error ? (
        <div className="canvas-image-status failed">⚠ {error}</div>
      ) : null}
      <div className="canvas-reference-strip image-references">
        {references.map((item, index) => <span key={assetKey(item)} className="reference-chip image" title={item.label}>
          <img src={item.data || item.src} alt="" /><span>图片{index + 1} · {item.label}</span>
          <button type="button" className="nodrag" title="移除参考图" onClick={() => image.onRemoveReference?.(id, assetKey(item))}>×</button>
        </span>)}
        {references.length === 0 && <span className="reference-empty">从图片素材右侧 ＋ 拖线到这里</span>}
      </div>
      <div className="canvas-prompt-toolbar nodrag nopan">
        <span>提示词{prompt.length > 0 ? ` · ${prompt.length} 字` : ''}</span>
        <div className="canvas-prompt-toolbar-actions">
          {prompt.length > 0 && (
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(prompt).then(() => { setPromptCopied(true); window.setTimeout(() => setPromptCopied(false), 1400); }); }}>
              {promptCopied ? '✓ 已复制' : '复制'}
            </button>
          )}
          <button type="button" onClick={() => setFocusEditorOpen(true)} title="宽屏专注编写图片提示词">⤢ 大屏编辑</button>
        </div>
      </div>
      <div className="canvas-prompt-editor nodrag nowheel">
        <PromptPillEditor
          value={prompt}
          counts={{ images: references.length, audios: 0, videos: 0 }}
          className="canvas-image-prompt canvas-pill-editor nodrag nowheel"
          placeholder="描述要生成的图片，输入 @ 引用参考图…"
          ariaLabel="图片提示词"
          ariaExpanded={!!mention}
          ariaControls={mention ? `canvas-image-mentions-${id}` : undefined}
          pendingCaretRef={pendingCaretRef}
          onCompositionStateChange={(isComposing) => {
            if (isComposing) onCompositionStart();
          }}
          onChange={(next) => {
            composingRef.current = false;
            updatePrompt(next);
          }}
          onCursorActivity={(val, cursor, caretRect) => updateMentionFromEditor(val, cursor, caretRect)}
          onBlur={(event) => {
            if (pickingMention.current || (event.relatedTarget && event.currentTarget.parentElement?.contains(event.relatedTarget))) return;
            flushPrompt();
            setMention(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !mention) return;
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMention(null); }
            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && mentionItems.length) { event.preventDefault(); setActiveMention((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + mentionItems.length) % mentionItems.length); }
            if ((event.key === "Enter" || event.key === "Tab") && mentionItems.length) { event.preventDefault(); selectMention(mentionItems[Math.min(activeMention, mentionItems.length - 1)]); }
          }}
        />
        {mention && <div id={`canvas-image-mentions-${id}`} className="canvas-mention-menu nodrag nowheel" style={mentionPosition} role="listbox" aria-label="引用图片素材" onPointerDownCapture={() => { pickingMention.current = true; }} onPointerCancel={() => { pickingMention.current = false; }}>
          <div className="canvas-mention-heading">引用图片 · 已关联优先，未关联选中后自动连接</div>
          {mentionItems.length === 0 && <div className="canvas-mention-empty">没有匹配图片，请先上传或换一个文件名搜索</div>}
          {mentionItems.map((item, index) => {
            const showSection = index === 0 || mentionItems[index - 1].linked !== item.linked;
            return (
              <div key={assetKey(item.asset)}>
                {showSection && (
                  <div className="canvas-mention-section">
                    {item.linked ? `已关联到本节点（${linkedMentionCount}）` : `画布其他图片 · 选中后关联（${unlinkedMentionCount}）`}
                  </div>
                )}
                <button ref={index === activeMention ? activeMentionRef : undefined} type="button" role="option" aria-selected={index === activeMention} className={`canvas-mention-item${item.linked ? ' is-linked' : ''}${index === activeMention ? ' active' : ''}`} onMouseEnter={() => setActiveMention(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { pickingMention.current = false; selectMention(item); }}>
                  <img src={item.asset.data || item.asset.src} alt={item.asset.label} />
                  <span className="canvas-mention-info"><span title={item.asset.label}>{item.asset.label}</span><small>{item.token} · {item.linked ? '已关联' : '选中后关联'}</small></span>
                </button>
              </div>
            );
          })}
        </div>}
      </div>
      <div className="canvas-video-controls">
        <label className="canvas-model-search"><span>搜索模型 / 渠道{normalizedModelQuery ? ` · ${filteredModels.length} 个匹配` : ''}</span><input className="nodrag" value={modelQuery} onChange={(event) => setModelQuery(event.target.value)} placeholder="输入 Nano、4K、GPT、价格…" /></label>
        <label><span>模型 / 渠道</span><select className="nodrag" value={model?.id || ''} onChange={(event) => {
          const next = models.find((item) => item.id === event.target.value);
          patch({
            modelId: event.target.value,
            ratio: next?.ratios.includes(image.ratio) ? image.ratio : next?.ratios[0] || image.ratio,
            resolution: next?.resolutions.includes(image.resolution) ? image.resolution : next?.resolutions[0] || image.resolution,
            quality: next?.qualityOptions.includes(image.quality) ? image.quality : 'auto',
            references: references.slice(0, next?.maxReferenceImages ?? references.length),
          });
        }}>{model && !visibleModelIds.has(model.id) && <optgroup label="当前选择"><option value={model.id}>{model.familyLabel} · {model.channelLabel} · {model.priceCnyPerImage === undefined ? '价格未知' : memberPriceText(`¥${cleanNumber(model.priceCnyPerImage)}/张`, member)}</option></optgroup>}{modelOptions}</select></label>
        <div className="canvas-control-row">
          <label><span>比例</span><select className="nodrag" value={image.ratio} onChange={(event) => patch({ ratio: event.target.value })}>{(model?.ratios || ['1:1']).map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>清晰度</span><select className="nodrag" value={image.resolution} onChange={(event) => patch({ resolution: event.target.value })}>{(model?.resolutions || ['1k']).map((item) => <option key={item}>{item.toUpperCase()}</option>)}</select></label>
        </div>
        {model && model.qualityOptions.length > 1 && <label><span>质量档</span><select className="nodrag" value={image.quality} onChange={(event) => patch({ quality: event.target.value as CanvasImageData['quality'] })}>{model.qualityOptions.map((item) => <option key={item}>{item}</option>)}</select></label>}
      </div>
      <div className="canvas-video-footer"><span>{model?.priceCnyPerImage === undefined ? '价格以平台为准' : memberPriceText(`约 ¥${cleanNumber(model.priceCnyPerImage + Math.max(0, references.length - 1) * (model.priceCnyPerExtraReference || 0))}/张`, member)}{model?.priceCnyPerExtraReference ? '（第 2 张参考图起另计）' : ''} · 最多 {model?.maxReferenceImages ?? 0} 张参考图</span><button type="button" className="canvas-generate-button" disabled={!model?.configured || !prompt.trim() || busy} onClick={() => void submit()}>{busy ? '生成中…' : '生成图片 ↑'}</button></div>
      {resultUrl && <Handle type="source" position={Position.Right} id="source" className="canvas-source-handle" title="将生成图片继续连接到其他节点" />}
      {focusEditorOpen && (
        <CanvasFocusPromptDialog
          nodeTitle={image.label}
          value={prompt}
          counts={{ images: references.length, audios: 0, videos: 0 }}
          chips={references.map((item, i) => ({ token: `图片${i + 1}`, label: item.label, kind: 'image' as const, thumb: item.data || item.src }))}
          onChange={(next) => updatePrompt(next)}
          onClose={() => { flushPrompt(); setFocusEditorOpen(false); }}
        />
      )}
    </div>
  );
}

const nodeTypes = { asset: memo(AssetNode), video: memo(VideoGeneratorNode), imageGenerator: memo(ImageGeneratorNode) };

function CanvasCurveEdge(props: EdgeProps) {
  const flow = useReactFlow();
  const [path, x, y] = getBezierPath({ ...props, curvature: 0.25 });
  return <><BaseEdge id={props.id} path={path} markerEnd={props.markerEnd} style={props.style} interactionWidth={28} /><EdgeLabelRenderer><button type="button" className="canvas-edge-remove nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} title="删除连线（取消引用，保留素材）" aria-label="删除连线" onClick={(event) => { event.stopPropagation(); void flow.deleteElements({ edges: [{ id: props.id }] }); }}>×</button></EdgeLabelRenderer></>;
}
const edgeTypes = { 'canvas-curve': CanvasCurveEdge };

function findInitialModel(models: VideoModelInfo[]) {
  return models.find((model) => model.id === 'nt-doubao-sd2.5-token' && model.configured)
    || models.find((model) => model.configured)
    || findModel(models, 'nt-doubao-sd2.5-token');
}

function makeVideoData(models: VideoModelInfo[], onPatch: CanvasVideoData['onVideoChange']): CanvasVideoData {
  const first = findInitialModel(models);
  return { kind: 'video-generator', label: '视频节点 1', models, modelId: first?.id || '', mode: 'full-reference', prompt: '', params: { ratio: first?.capabilities.ratios[0] || '16:9', resolution: first?.capabilities.resolutions[0] || '720p', duration: first?.capabilities.duration.min || 4, generateAudio: first ? !!first.capabilities.audio : true, watermark: false }, references: { images: [], audios: [], videos: [] }, onVideoChange: onPatch };
}

function makeImageData(models: ImageModelInfo[], onPatch: CanvasImageData['onImageChange']): CanvasImageData {
  const first = models.find((item) => item.configured) || models[0];
  return {
    kind: 'image-generator',
    label: '图片节点 1',
    models,
    modelId: first?.id || '',
    prompt: '',
    ratio: first?.ratios[0] || '1:1',
    resolution: first?.resolutions[0] || '1k',
    quality: 'auto',
    references: [],
    onImageChange: onPatch,
  };
}

interface ContextMenuState { x: number; y: number; flowPosition?: { x: number; y: number }; }
interface ConnectMenuState extends ContextMenuState {
  sourceIds: string[];
  position: { x: number; y: number };
}

export interface CanvasFocusRequest {
  projectId: string;
  nodeId: string;
  taskId?: string;
  nonce: number;
}

interface InfiniteCanvasProps {
  projectId: string;
  projectName: string;
  models: VideoModelInfo[];
  history: HistoryEntry[];
  selectedModelId: string;
  onSelectModel: (id: string) => void;
  generations: CanvasVideoRun[];
  onGenerate: (payload: CreateVideoTaskRequest, nodeId: string) => void;
  onBack: () => void;
  focusRequest?: CanvasFocusRequest | null;
  onFocusRequestHandled?: (nonce: number, found: boolean) => void;
  onLocateTask?: (target: TaskCenterLocateTarget) => Promise<boolean> | boolean;
}

export default function InfiniteCanvas({ projectId, projectName, models, history, selectedModelId, onSelectModel, onGenerate, onBack, generations, focusRequest, onFocusRequestHandled, onLocateTask }: InfiniteCanvasProps) {
  const [snapshot, setSnapshot] = useState<CanvasSnapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    let cancelled = false;
    void loadCanvasSnapshot(projectId).then((value) => { if (!cancelled) setSnapshot(value); }).catch((error: unknown) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : '读取画布失败'); });
    return () => { cancelled = true; };
  }, [projectId]);
  if (!snapshot) return <section className="panel-note">{loadError ? `画布读取失败：${loadError}。原草稿不会被空画布覆盖。` : '正在恢复画布和素材…'}<button type="button" onClick={onBack}>返回工作台</button></section>;
  return <CanvasWorkspace projectId={projectId} projectName={projectName} models={models} history={history} selectedModelId={selectedModelId} onSelectModel={onSelectModel} onGenerate={onGenerate} onBack={onBack} snapshot={snapshot} generations={generations} focusRequest={focusRequest} onFocusRequestHandled={onFocusRequestHandled} onLocateTask={onLocateTask} />;
}

function CanvasWorkspace({ projectId, projectName, models, history, selectedModelId, onSelectModel, onGenerate, onBack, snapshot, generations, focusRequest, onFocusRequestHandled, onLocateTask }: InfiniteCanvasProps & { snapshot: CanvasSnapshot }) {
  void selectedModelId;
  void onSelectModel;
  const [saveStatus, setSaveStatus] = useState('正在保存…');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [connectMenu, setConnectMenu] = useState<ConnectMenuState | null>(null);
  const [imageModels, setImageModels] = useState<ImageModelInfo[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [sidebarTab, setSidebarTab] = useState<'canvas' | 'assets'>('canvas');
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [showHelp, setShowHelp] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(snapshot.viewport || { x: 0, y: 0, zoom: 1 });
  const [batchTargetId, setBatchTargetId] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const pendingUploadPositionRef = useRef<{ x: number; y: number } | undefined>(undefined);
  const flowRef = useRef<ReactFlowInstance<CanvasNode, Edge> | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(snapshot.nodes as CanvasNode[]);
  const [edges, setEdges, onEdgesChange] = useEdgesState(snapshot.edges);
  const [taskCenterRequest, setTaskCenterRequest] = useState<TaskCenterOpenRequest | null>(null);
  const [projectCost, setProjectCost] = useState<TaskCenterCostSummary | null>(null);
  const member = useMemberPrice();
  const [historyVersion, setHistoryVersion] = useState(0);
  const nodeCounter = useRef(1);
  const taskCenterRequestNonceRef = useRef(0);
  const sourceNodeIdRef = useRef<string | null>(null);
  const sourceGroupRef = useRef<string[]>([]);
  const connectedTargetRef = useRef<string | null>(null);
  const suppressNextPaneClickRef = useRef(false);
  const draggedAssetIdsRef = useRef<string[]>([]);
  const fileDragDepthRef = useRef(0);
  const nodesRef = useRef<CanvasNode[]>(nodes);
  const addExtractedAudioRef = useRef<((id: string, output: VideoToolOutput) => Promise<void>) | null>(null);
  const duplicateVideoRef = useRef<((id: string, prompt: string) => void) | null>(null);
  const handleAudioCreated = useCallback((id: string, output: VideoToolOutput) => {
    if (!addExtractedAudioRef.current) return Promise.reject(new Error('画布尚未准备好'));
    return addExtractedAudioRef.current(id, output);
  }, []);
  const edgesRef = useRef<Edge[]>(edges);
  const dirtyNodeIdsRef = useRef(new Set<string>());
  const undoStackRef = useRef<Array<{ nodes: CanvasNode[]; edges: Edge[] }>>([]);
  const redoStackRef = useRef<Array<{ nodes: CanvasNode[]; edges: Edge[] }>>([]);
  nodesRef.current = nodes;
  edgesRef.current = edges;
  const checkpoint = useCallback(() => {
    const previous = undoStackRef.current.at(-1);
    if (previous?.nodes === nodesRef.current && previous.edges === edgesRef.current) return;
    undoStackRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    if (undoStackRef.current.length > 40) undoStackRef.current.shift();
    redoStackRef.current = [];
    setHistoryVersion((value) => value + 1);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void fetchImageModels().then((items) => {
      if (!cancelled) setImageModels(items.filter((item) => item.configured).sort((left, right) => (left.priceCnyPerImage ?? Number.MAX_VALUE) - (right.priceCnyPerImage ?? Number.MAX_VALUE)));
    }).catch(() => { /* 生图目录暂时不可达时保留已有画布，不影响视频节点。 */ });
    return () => { cancelled = true; };
  }, []);
  const openTaskCenter = useCallback((taskId: string) => {
    setTaskCenterRequest({ taskId, nonce: ++taskCenterRequestNonceRef.current });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetchTaskCenter({ projectId, page: 1, pageSize: 1 }, controller.signal)
      .then((res) => { if (!controller.signal.aborted && res.costSummary) setProjectCost(res.costSummary); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [projectId, history.length, generations.length]);
  const [hoveredEdge, setHoveredEdge] = useState<{ targetId: string; sourceId?: string } | null>(null);
  const taskContext = useMemo(() => ({ generations, history, openTaskCenter, setHoveredEdge }), [generations, history, openTaskCenter]);
  const displayEdges = useMemo(() => {
    if (!hoveredEdge) return edges;
    return edges.map((edge) => {
      const match = edge.target === hoveredEdge.targetId && (!hoveredEdge.sourceId || edge.source === hoveredEdge.sourceId);
      return {
        ...edge,
        style: match
          ? { ...(edge.style || {}), stroke: '#67e2ff', strokeWidth: 3.5, opacity: 1 }
          : { ...(edge.style || {}), opacity: 0.18 },
      };
    });
  }, [edges, hoveredEdge]);
  useEffect(() => {
    const latest = new Map<string, string>();
    for (const run of generations) if (!latest.has(run.nodeId) && run.task?.id) latest.set(run.nodeId, run.task.id);
    if (!latest.size) return;
    setNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const taskId = latest.get(node.id);
        if (!taskId || node.data.taskId === taskId) return node;
        changed = true;
        return { ...node, data: { ...node.data, taskId } };
      });
      return changed ? next : current;
    });
  }, [generations, setNodes]);
  const nodeAsAsset = useCallback((node: CanvasNode): CanvasAssetData | null => {
    if (node.type === 'asset') return { ...(node.data as CanvasAssetData), nodeId: node.id };
    if (node.type === 'imageGenerator') {
      const data = node.data as CanvasImageData;
      if (data.resultUrl) return { kind: 'image', label: `${data.label} · 生成结果`, src: data.resultUrl, data: data.resultUrl, nodeId: node.id };
    }
    return null;
  }, []);
  const getAvailableAssets = useCallback(() => nodesRef.current.map(nodeAsAsset).filter((item): item is CanvasAssetData => !!item), [nodeAsAsset]);
  const referenceAsset = useCallback((targetId: string, sourceId: string) => {
    checkpoint();
    setEdges((current) => addEdge({ id: `reference-${sourceId}-${targetId}`, source: sourceId, sourceHandle: 'source', target: targetId, type: 'canvas-curve', animated: false, style: { stroke: '#22d3ee', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#22d3ee' } }, current));
  }, [checkpoint, setEdges]);

  /** 单张、框选批量、@ 引用都以同一个素材顺序追加；重复关联不再重复提交图片。 */
  const linkAssetsToVideo = useCallback((targetId: string, sourceIds: string[]) => {
    const current = nodesRef.current;
    if (!current.some((node) => node.id === targetId && node.type === 'video')) return;
    const requested = new Set(sourceIds);
    const sources = current.filter((node) => requested.has(node.id)).map((node) => ({ node, asset: nodeAsAsset(node) })).filter((item): item is { node: CanvasNode; asset: CanvasAssetData } => !!item.asset && item.asset.kind !== 'text');
    if (!sources.length) return;
    checkpoint();
    setNodes((existing) => existing.map((node) => {
      if (node.id !== targetId || node.type !== 'video') return node;
      const data = node.data as CanvasVideoData;
      const references = { images: [...data.references.images], audios: [...data.references.audios], videos: [...data.references.videos] };
      for (const source of sources) {
        const asset = { ...source.asset, nodeId: source.node.id };
        const bucket = asset.kind === 'image' ? references.images : asset.kind === 'audio' ? references.audios : references.videos;
        if (!bucket.some((item) => assetKey(item) === assetKey(asset))) bucket.push(asset);
      }
      return { ...node, data: { ...data, references } } as CanvasNode;
    }));
    setEdges((existing) => sources.reduce((result, source) => addEdge({ id: `reference-${source.node.id}-${targetId}`, source: source.node.id, sourceHandle: 'source', target: targetId, type: 'canvas-curve', animated: false, style: { stroke: '#22d3ee', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#22d3ee' } }, result), existing));
    setConnectMenu(null);
  }, [checkpoint, nodeAsAsset, setNodes, setEdges]);

  const selectedSourceIds = useCallback((sourceId: string) => {
    const current = nodesRef.current;
    const source = current.find((node) => node.id === sourceId);
    return source?.selected
      ? current.filter((node) => node.selected && !!nodeAsAsset(node) && nodeAsAsset(node)?.kind !== 'text').map((node) => node.id)
      : [sourceId];
  }, [nodeAsAsset]);

  /** 按生成节点整个可见区域命中，不要求正好落到小圆点。 */
  const generationTargetAtPoint = useCallback((x: number, y: number) => {
    const elements = document.querySelectorAll<HTMLElement>('.infinite-canvas-page .react-flow__node-video, .infinite-canvas-page .react-flow__node-imageGenerator');
    const id = [...elements].reverse().find((element) => {
      const rect = element.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    })?.getAttribute('data-id');
    if (!id) return null;
    const node = nodesRef.current.find((item) => item.id === id);
    return node ? { id, type: node.type } : null;
  }, []);

  const linkAssetsToImage = useCallback((targetId: string, sourceIds: string[]) => {
    const requested = new Set(sourceIds);
    const sources = nodesRef.current
      .filter((node) => requested.has(node.id))
      .map((node) => ({ node, asset: nodeAsAsset(node) }))
      .filter((item): item is { node: CanvasNode; asset: CanvasAssetData } => !!item.asset && item.asset.kind === 'image');
    if (!sources.length) return;
    checkpoint();
    setNodes((current) => current.map((node) => {
      if (node.id !== targetId || node.type !== 'imageGenerator') return node;
      const data = node.data as CanvasImageData;
      const model = data.models.find((item) => item.id === data.modelId);
      const limit = model?.maxReferenceImages ?? 7;
      const references = [...data.references];
      for (const source of sources) {
        const asset = { ...source.asset, nodeId: source.node.id };
        if (!references.some((item) => assetKey(item) === assetKey(asset)) && references.length < limit) references.push(asset);
      }
      return { ...node, data: { ...data, references } } as CanvasNode;
    }));
    setEdges((current) => sources.reduce((result, source) => addEdge({
      id: `image-reference-${source.node.id}-${targetId}`,
      source: source.node.id,
      sourceHandle: 'source',
      target: targetId,
      type: 'canvas-curve',
      animated: false,
      style: { stroke: '#a78bfa', strokeWidth: 2 },
      markerEnd: { type: MarkerType.ArrowClosed, color: '#a78bfa' },
    }, result), current));
    setConnectMenu(null);
  }, [checkpoint, nodeAsAsset, setEdges, setNodes]);
  const referenceImageAsset = useCallback((targetId: string, sourceId: string) => {
    linkAssetsToImage(targetId, [sourceId]);
  }, [linkAssetsToImage]);

  const removeReference = useCallback((targetId: string, kind: CanvasKind, key: string) => {
    checkpoint();
    const bucket = kind === 'image' ? 'images' : kind === 'audio' ? 'audios' : 'videos';
    const prefix = kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频';
    setNodes((current) => current.map((node) => {
      if (node.id !== targetId || node.type !== 'video') return node;
      const data = node.data as CanvasVideoData;
      const index = data.references[bucket].findIndex((item) => assetKey(item) === key);
      if (index < 0) return node;
      return { ...node, data: { ...data, prompt: rewriteRemovedCanvasReference(data.prompt, prefix, index), references: { ...data.references, [bucket]: data.references[bucket].filter((item) => assetKey(item) !== key) } } } as CanvasNode;
    }));
    const sourceIds = new Set(nodesRef.current.filter((node) => node.type === 'asset' && assetKey(node.data as CanvasAssetData) === key).map((node) => node.id));
    setEdges((current) => current.filter((edge) => !(edge.target === targetId && sourceIds.has(edge.source))));
  }, [checkpoint, setEdges, setNodes]);

  const removeImageReference = useCallback((targetId: string, key: string) => {
    checkpoint();
    setNodes((current) => current.map((node) => node.id === targetId && node.type === 'imageGenerator'
      ? { ...node, data: { ...(node.data as CanvasImageData), references: (node.data as CanvasImageData).references.filter((item) => assetKey(item) !== key) } } as CanvasNode
      : node));
    const sourceIds = new Set(nodesRef.current.map((node) => ({ node, asset: nodeAsAsset(node) })).filter((item) => item.asset && assetKey(item.asset) === key).map((item) => item.node.id));
    setEdges((current) => current.filter((edge) => !(edge.target === targetId && sourceIds.has(edge.source))));
  }, [checkpoint, nodeAsAsset, setEdges, setNodes]);

  const handleEdgesDelete = useCallback((removedEdges: Edge[]) => {
    checkpoint();
    for (const edge of removedEdges) {
      const source = nodesRef.current.find((node) => node.id === edge.source);
      const asset = source ? nodeAsAsset(source) : null;
      const target = nodesRef.current.find((node) => node.id === edge.target);
      if (!asset || asset.kind === 'text') continue;
      if (target?.type === 'imageGenerator' && asset.kind === 'image') removeImageReference(edge.target, assetKey(asset));
      else if (target?.type === 'video') removeReference(edge.target, asset.kind, assetKey(asset));
    }
  }, [checkpoint, nodeAsAsset, removeImageReference, removeReference]);

  const deleteNode = useCallback((id: string) => {
    checkpoint();
    const removed = nodesRef.current.find((node) => node.id === id);
    const asset = removed ? nodeAsAsset(removed) : null;
    if (asset && asset.kind !== 'text') {
      for (const node of nodesRef.current.filter((item) => item.type === 'video')) removeReference(node.id, asset.kind, assetKey(asset));
      if (asset.kind === 'image') for (const node of nodesRef.current.filter((item) => item.type === 'imageGenerator')) removeImageReference(node.id, assetKey(asset));
    }
    setNodes((current) => current.filter((node) => node.id !== id));
    setEdges((current) => current.filter((edge) => edge.source !== id && edge.target !== id));
    setSelectedNodeId((current) => current === id ? '' : current);
  }, [checkpoint, nodeAsAsset, removeImageReference, removeReference, setEdges, setNodes]);

  const patchVideo = useCallback((id: string, patch: Partial<CanvasVideoData>) => {
    setNodes((current) => current.map((node) => {
      if (node.id !== id) return node;
      const data = { ...node.data, ...patch } as CanvasVideoData;
      if (patch.modelId) {
        const selected = data.models.find((item) => item.id === patch.modelId);
        if (selected) {
          const caps = selected.capabilities;
          data.params = { ...data.params, ratio: caps.ratios.includes(data.params.ratio) ? data.params.ratio : caps.ratios[0], resolution: caps.resolutions.includes(data.params.resolution) ? data.params.resolution : caps.resolutions[0], duration: clampDuration(caps.duration, data.params.duration, caps.durationOptions) };
          if (selected.provider === 'zongheng' && data.mode === 'first-last') data.mode = 'image2video';
        }
      }
      return { ...node, data } as CanvasNode;
    }));
  }, [setNodes]);
  const markDraftDirty = useCallback((id: string, dirty: boolean) => {
    if (dirty) { dirtyNodeIdsRef.current.add(id); setSaveStatus('正在保存…'); }
    else dirtyNodeIdsRef.current.delete(id);
  }, []);

  const patchImage = useCallback((id: string, patch: Partial<CanvasImageData>) => {
    setNodes((current) => current.map((node) => node.id === id ? { ...node, data: { ...node.data, ...patch } as CanvasNodeData } : node));
  }, [setNodes]);

  const renameNode = useCallback((id: string, label: string) => {
    checkpoint();
    setNodes((current) => current.map((node) => node.id === id ? { ...node, data: { ...node.data, label } as CanvasNodeData } : node));
  }, [checkpoint, setNodes]);

  const createVideoNode = useCallback((position: { x: number; y: number }, references?: CanvasVideoData['references'], sourceIds: string[] = []) => {
    checkpoint();
    const number = nodeCounter.current++;
    const id = `video-${Date.now()}-${number}`;
    const data = makeVideoData(models, patchVideo);
    data.label = `视频节点 ${number}`;
    data.references = references || data.references;
    data.onRename = renameNode;
    data.onDelete = deleteNode;
    data.onDuplicate = (nodeId, prompt) => duplicateVideoRef.current?.(nodeId, prompt);
    data.onAudioCreated = handleAudioCreated;
    data.onGenerate = onGenerate;
    data.onDraftDirty = markDraftDirty;
    data.getAvailableAssets = getAvailableAssets;
    data.onReferenceAsset = referenceAsset;
    data.onRemoveReference = removeReference;
    setNodes((current) => [...current, { id, type: 'video', position, data }]);
    if (sourceIds.length) setEdges((current) => sourceIds.reduce((result, sourceId, index) => addEdge({
      id: `edge-${Date.now()}-${number}-${index}`,
      source: sourceId,
      sourceHandle: 'source',
      target: id,
      type: 'canvas-curve',
      animated: false,
      markerEnd: { type: MarkerType.ArrowClosed, color: '#22d3ee' },
      style: { stroke: '#22d3ee', strokeWidth: 2 },
    }, result), current));
  }, [checkpoint, deleteNode, getAvailableAssets, handleAudioCreated, markDraftDirty, models, onGenerate, patchVideo, referenceAsset, removeReference, renameNode, setEdges, setNodes]);

  const createImageNode = useCallback((position: { x: number; y: number }, sourceIds: string[] = []) => {
    checkpoint();
    const number = nodeCounter.current++;
    const id = `image-generator-${Date.now()}-${number}`;
    const data = makeImageData(imageModels, patchImage);
    data.label = `图片节点 ${number}`;
    data.projectId = projectId;
    data.projectName = projectName;
    data.references = sourceIds.map((sourceId) => nodesRef.current.find((node) => node.id === sourceId)).filter((node): node is CanvasNode => !!node).map(nodeAsAsset).filter((asset): asset is CanvasAssetData => !!asset && asset.kind === 'image').slice(0, imageModels.find((item) => item.id === data.modelId)?.maxReferenceImages ?? 7);
    data.onRename = renameNode;
    data.onDelete = deleteNode;
    data.getAvailableAssets = getAvailableAssets;
    data.onReferenceAsset = referenceImageAsset;
    data.onRemoveReference = removeImageReference;
    data.onDraftDirty = markDraftDirty;
    setNodes((current) => [...current, { id, type: 'imageGenerator', position, data }]);
    if (data.references.length) setEdges((current) => sourceIds.filter((sourceId) => data.references.some((asset) => asset.nodeId === sourceId)).reduce((result, sourceId, index) => addEdge({
      id: `image-edge-${Date.now()}-${number}-${index}`,
      source: sourceId,
      sourceHandle: 'source',
      target: id,
      type: 'canvas-curve',
      animated: false,
      markerEnd: { type: MarkerType.ArrowClosed, color: '#a78bfa' },
      style: { stroke: '#a78bfa', strokeWidth: 2 },
    }, result), current));
  }, [checkpoint, deleteNode, getAvailableAssets, imageModels, markDraftDirty, nodeAsAsset, patchImage, projectId, projectName, referenceImageAsset, removeImageReference, renameNode, setEdges, setNodes]);

  const updateText = useCallback((id: string, content: string) => {
    setNodes((current) => current.map((node) => node.id === id ? { ...node, data: { ...node.data, content } as CanvasNodeData } : node));
  }, [setNodes]);

  const createVideoFromAssets = useCallback((assetIds: string[], position?: { x: number; y: number }) => {
    const sources = assetIds.map((assetId) => nodesRef.current.find((node) => node.id === assetId)).filter((node): node is CanvasNode => !!node);
    const assets = sources.map(nodeAsAsset).filter((asset): asset is CanvasAssetData => !!asset && asset.kind !== 'text');
    if (!sources.length || !assets.length) return;
    const source = sources[0];
    createVideoNode(
      position || { x: source.position.x + 430, y: source.position.y },
      {
        images: assets.filter((asset) => asset.kind === 'image'),
        audios: assets.filter((asset) => asset.kind === 'audio'),
        videos: assets.filter((asset) => asset.kind === 'video'),
      },
      sources.map((item) => item.id),
    );
  }, [createVideoNode, nodeAsAsset]);

  const createVideoFromAsset = useCallback((assetId: string) => createVideoFromAssets([assetId]), [createVideoFromAssets]);

  const annotateImage = useCallback(async (sourceId: string, file: File) => {
    const source = nodesRef.current.find(node => node.id === sourceId);
    if (!source) throw new Error('原素材节点已不存在，未添加标注图');
    const src = await uploadCanvasAsset(projectId, file);
    checkpoint();
    const id = `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setNodes(current => [...current, { id, type: 'asset', position: { x: source.position.x + 60, y: source.position.y + (source.measured?.height || 300) + 50 }, data: { kind: 'image', label: file.name, src, onRename: renameNode, onDelete: deleteNode, onTextChange: updateText, onDraftDirty: markDraftDirty, onCreateVideo: createVideoFromAsset, onAnnotateImage: annotateImage } }]);
  }, [checkpoint, createVideoFromAsset, deleteNode, markDraftDirty, projectId, renameNode, setNodes, updateText]);

  const addAssetNode = useCallback((assetData: CanvasAssetData, position?: { x: number; y: number }) => {
    checkpoint();
    const id = `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const data = { ...assetData, onRename: renameNode, onDelete: deleteNode, onTextChange: updateText, onDraftDirty: markDraftDirty, onCreateVideo: createVideoFromAsset, onAnnotateImage: annotateImage, onAudioCreated: handleAudioCreated };
    setNodes((current) => [...current, { id, type: 'asset', position: position || { x: 260 + (current.length % 3) * 350, y: 160 + Math.floor(current.length / 3) * 300 }, data }]);
  }, [annotateImage, checkpoint, createVideoFromAsset, deleteNode, handleAudioCreated, markDraftDirty, renameNode, setNodes, updateText]);

  const addExtractedAudio = useCallback(async (sourceId: string, output: VideoToolOutput) => {
    if (output.kind !== 'audio' || output.mime !== 'audio/mpeg' || !/^\/api\/video-tools\/outputs\/[a-f0-9]+\/[a-f0-9]+\/file$/.test(output.url)) throw new Error('音频结果地址无效');
    let source = nodesRef.current.find((node) => node.id === sourceId);
    if (!source) throw new Error('原视频节点已移除，请下载音频后重新导入');
    const response = await fetch(output.url);
    if (!response.ok) throw new Error('读取分离后的音频失败');
    const blob = await response.blob();
    if (!blob.size) throw new Error('音频文件为空');
    const label = `${String(source.data.label || '视频').replace(/\.[^.]+$/, '')} · 分离音频.mp3`;
    const src = await uploadCanvasAsset(projectId, new File([blob], label, { type: 'audio/mpeg' }));
    const duration = await measureAudioDuration(src) ?? output.duration;
    source = nodesRef.current.find((node) => node.id === sourceId);
    if (!source) throw new Error('原视频节点已移除，请下载音频后重新导入');
    addAssetNode({ kind: 'audio', label, src, duration }, { x: source.position.x + (source.measured?.width || 500) + 70, y: source.position.y + 40 });
  }, [addAssetNode, projectId]);
  addExtractedAudioRef.current = addExtractedAudio;

  const duplicateVideoNode = useCallback((sourceId: string, prompt: string) => {
    const original = nodesRef.current.find((node) => node.id === sourceId && node.type === 'video');
    if (!original) return;
    const data = original.data as CanvasVideoData;
    const suffix = `${Date.now()}-${nodeCounter.current++}`;
    const copyId = `video-${suffix}`;
    const incoming = edgesRef.current.filter((edge) => edge.target === sourceId);
    const referenceIds = [...data.references.images, ...data.references.audios, ...data.references.videos]
      .map((asset) => asset.nodeId).filter((id): id is string => !!id);
    const offset = { x: 650, y: 100 };
    const cloneReferences = (items: CanvasAssetData[]) => items.map((asset) => ({ ...asset }));
    const copy: CanvasNode = { id: copyId, type: 'video', position: { x: original.position.x + offset.x, y: original.position.y + offset.y }, data: { ...data, prompt, label: `${data.label} · 副本`, taskId: undefined, params: { ...data.params }, references: { images: cloneReferences(data.references.images), audios: cloneReferences(data.references.audios), videos: cloneReferences(data.references.videos) }, onDuplicate: duplicateVideoNode } };
    const missingEdges = [...new Set(referenceIds)].filter((id) => !incoming.some((edge) => edge.source === id) && nodesRef.current.some((node) => node.id === id));
    const newEdges = [...incoming, ...missingEdges.map((source) => ({ source, sourceHandle: 'source', type: 'canvas-curve', style: { stroke: '#22d3ee', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#22d3ee' } }))].map((edge, index) => ({ ...edge, id: `edge-${suffix}-${index}`, target: copyId, selected: false } as Edge));
    checkpoint();
    setNodes((current) => [...current, copy]);
    setEdges((current) => [...current, ...newEdges]);
    setSelectedNodeId(copyId);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => { void flowRef.current?.fitView({ nodes: [{ id: copyId }], duration: 350, padding: 0.22, maxZoom: 1 }); });
    });
  }, [checkpoint, setEdges, setNodes]);

  const duplicateImageNode = useCallback((sourceId: string) => {
    const original = nodesRef.current.find((node) => node.id === sourceId && node.type === 'imageGenerator');
    if (!original) return;
    const data = original.data as CanvasImageData;
    const suffix = `${Date.now()}-${nodeCounter.current++}`;
    const copyId = `image-generator-${suffix}`;
    const incoming = edgesRef.current.filter((edge) => edge.target === sourceId);
    const copy: CanvasNode = { id: copyId, type: 'imageGenerator', position: { x: original.position.x + 480, y: original.position.y + 90 }, data: { ...data, label: `${data.label} · 副本`, references: data.references.map((item) => ({ ...item })), taskId: undefined, resultUrl: undefined, onDuplicate: duplicateImageNode } };
    const edges = incoming.map((edge, index) => ({ ...edge, id: `image-edge-${suffix}-${index}`, target: copyId, selected: false } as Edge));
    checkpoint(); setNodes((current) => [...current, copy]); setEdges((current) => [...current, ...edges]); setSelectedNodeId(copyId);
    window.requestAnimationFrame(() => { void flowRef.current?.fitView({ nodes: [{ id: copyId }], duration: 350, padding: 0.22, maxZoom: 1 }); });
  }, [checkpoint, setEdges, setNodes]);
  duplicateVideoRef.current = duplicateVideoNode;

  // 给从 localStorage 恢复的节点补上回调和最新模型目录，不改变其位置、文字和素材。
  useEffect(() => {
    setNodes((current) => current.map((node) => {
      if (node.type === 'video') {
        const data = node.data as CanvasVideoData;
        const model = findModel(models, data.modelId);
        return { ...node, data: { ...data, models, modelId: data.modelId || model?.id || '', onRename: renameNode, onDelete: deleteNode, onDuplicate: duplicateVideoNode, onVideoChange: patchVideo, onDraftDirty: markDraftDirty, onAudioCreated: handleAudioCreated, onGenerate, getAvailableAssets, onReferenceAsset: referenceAsset, onRemoveReference: removeReference } } as CanvasNode;
      }
      if (node.type === 'imageGenerator') {
        const data = node.data as CanvasImageData;
        const model = imageModels.find((item) => item.id === data.modelId) || imageModels.find((item) => item.configured) || imageModels[0];
        return { ...node, data: { ...data, models: imageModels, modelId: model?.id || data.modelId, projectId, projectName, onRename: renameNode, onDelete: deleteNode, onDuplicate: duplicateImageNode, onImageChange: patchImage, onDraftDirty: markDraftDirty, getAvailableAssets, onReferenceAsset: referenceImageAsset, onRemoveReference: removeImageReference } } as CanvasNode;
      }
      const data = node.data as CanvasAssetData;
      return { ...node, data: { ...data, onRename: renameNode, onDelete: deleteNode, onTextChange: updateText, onDraftDirty: markDraftDirty, onCreateVideo: createVideoFromAsset, onAnnotateImage: annotateImage, onAudioCreated: handleAudioCreated } } as CanvasNode;
    }));
  }, [annotateImage, createVideoFromAsset, deleteNode, duplicateImageNode, duplicateVideoNode, getAvailableAssets, handleAudioCreated, imageModels, markDraftDirty, models, onGenerate, patchImage, patchVideo, projectId, projectName, referenceAsset, referenceImageAsset, removeImageReference, removeReference, renameNode, setNodes, updateText]);

  useEffect(() => {
    let current = true;
    setSaveStatus('正在保存…');
    const timer = window.setTimeout(() => {
      void Promise.resolve().then(() => saveCanvasSnapshot(projectId, nodes as Node<Record<string, unknown>>[], edges, viewport)).then(() => { if (current && dirtyNodeIdsRef.current.size === 0) setSaveStatus('项目已保存到本机'); }).catch((error: unknown) => { if (current) setSaveStatus(`保存失败：${error instanceof Error ? error.message : '存储空间不足'}，请勿刷新`); });
    }, 900);
    return () => { current = false; window.clearTimeout(timer); };
  }, [edges, nodes, projectId, viewport]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (saveStatus !== '项目已保存到本机') { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveStatus]);

  const leaveCanvas = async () => {
    setSaveStatus('正在保存…');
    // Blur flushes a node's local draft before the click; let React commit it.
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    try {
      await saveCanvasSnapshot(projectId, nodesRef.current as Node<Record<string, unknown>>[], edgesRef.current, viewport);
      onBack();
    } catch (error) {
      setSaveStatus(`保存失败：${error instanceof Error ? error.message : '未知错误'}，仍留在画布`);
    }
  };

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return;
    const target = nodesRef.current.find((node) => node.id === connection.target);
    const sourceIds = sourceGroupRef.current.length ? sourceGroupRef.current : [connection.source];
    if (target?.type === 'video') linkAssetsToVideo(connection.target, sourceIds);
    else if (target?.type === 'imageGenerator') linkAssetsToImage(connection.target, sourceIds);
    else return;
    connectedTargetRef.current = connection.target;
  }, [linkAssetsToImage, linkAssetsToVideo]);

  const onConnectStart: OnConnectStart = useCallback((_event, params) => {
    sourceNodeIdRef.current = params.handleType === 'source' ? params.nodeId : null;
    sourceGroupRef.current = params.handleType === 'source' && params.nodeId ? selectedSourceIds(params.nodeId) : [];
    connectedTargetRef.current = null;
    setConnecting(true);
    setConnectMenu(null);
  }, [selectedSourceIds]);
  const onConnectEnd: OnConnectEnd = useCallback((event, connectionState) => {
    setConnecting(false);
    const pointerEvent = event as MouseEvent | TouchEvent;
    const mouse = 'clientX' in pointerEvent ? pointerEvent : pointerEvent.changedTouches?.[0] || pointerEvent.touches?.[0];
    // connectionState is the reliable source when React Flow omits nodeId from
    // onConnectStart (observed with some pointer/browser combinations).
    const sourceId = sourceNodeIdRef.current || connectionState.fromNode?.id || null;
    if (mouse && sourceId && !connectedTargetRef.current) {
      const target = generationTargetAtPoint(mouse.clientX, mouse.clientY);
      const sourceIds = sourceGroupRef.current.length ? sourceGroupRef.current : [sourceId];
      if (target?.type === 'video') linkAssetsToVideo(target.id, sourceIds);
      else if (target?.type === 'imageGenerator') linkAssetsToImage(target.id, sourceIds);
      else {
        const source = nodesRef.current.find((node) => node.id === sourceId);
        const asset = source ? nodeAsAsset(source) : null;
        const position = flowRef.current?.screenToFlowPosition({ x: mouse.clientX, y: mouse.clientY }) || { x: mouse.clientX, y: mouse.clientY };
        if (asset && asset.kind !== 'text') {
          // React Flow fires a pane click immediately after a connection is
          // released on empty space. Preserve the creation menu for that click.
          suppressNextPaneClickRef.current = true;
          setConnectMenu({
            x: Math.max(10, Math.min(mouse.clientX, window.innerWidth - 270)),
            y: Math.max(10, Math.min(mouse.clientY, window.innerHeight - 210)),
            sourceIds,
            position,
          });
        }
      }
    }
    sourceNodeIdRef.current = null;
    sourceGroupRef.current = [];
    connectedTargetRef.current = null;
  }, [generationTargetAtPoint, linkAssetsToImage, linkAssetsToVideo, nodeAsAsset]);
  const onPaneContextMenu = useCallback((event: MouseEvent | ReactMouseEvent) => { event.preventDefault(); setConnectMenu(null); const flowPosition = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }); setContextMenu({ x: event.clientX, y: event.clientY, flowPosition }); }, []);

  const createText = useCallback((position?: { x: number; y: number }) => { const number = nodeCounter.current++; addAssetNode({ kind: 'text', label: `文本节点 ${number}`, content: '' }, position); }, [addAssetNode]);
  const uploadFiles = useCallback(async (files: FileList | null, position?: { x: number; y: number }) => {
    if (!files?.length) return;
    for (const [index, file] of [...files].entries()) {
      let src: string;
      try { src = await uploadCanvasAsset(projectId, file); } catch (error) { window.alert(`上传失败：${file.name}，未添加此素材。${error instanceof Error ? error.message : ''}`); continue; }
      const kind: CanvasKind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('audio/') ? 'audio' : file.type.startsWith('video/') ? 'video' : 'image';
      const duration = kind === 'audio' ? await measureAudioDuration(src) : undefined;
      addAssetNode({ kind, label: file.name, src, duration }, position ? { x: position.x + index * 30, y: position.y + index * 30 } : undefined);
    }
  }, [addAssetNode, projectId]);
  const isFileDrag = (event: ReactDragEvent) => [...event.dataTransfer.types].includes('Files');
  const onCanvasDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setDraggingFiles(true);
  };
  const onCanvasDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const onCanvasDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
    if (fileDragDepthRef.current === 0) setDraggingFiles(false);
  };
  const onCanvasDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    fileDragDepthRef.current = 0;
    setDraggingFiles(false);
    const position = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void uploadFiles(event.dataTransfer.files, position);
  };

  const downloadFile = useCallback(async (src: string, label: string) => { try { const response = await fetch(src); if (!response.ok) throw new Error(); const blob = await response.blob(); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${label || '生成视频'}.mp4`; anchor.click(); URL.revokeObjectURL(url); } catch { window.open(src, '_blank', 'noopener,noreferrer'); } }, []);
  const completedVideos = history.filter((item) => item.status === 'succeeded' && item.videoUrl);
  const addHistoryVideo = useCallback((item: HistoryEntry) => { if (item.videoUrl) addAssetNode({ kind: 'video', label: `${item.modelLabel} · ${new Date(item.createdAt).toLocaleString('zh-CN')}`, src: item.videoUrl, taskId: item.taskId, onDownload: downloadFile }); }, [addAssetNode, downloadFile]);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const sidebarNodes = useMemo(() => {
    const keyword = sidebarQuery.trim().toLocaleLowerCase();
    return nodes.filter((node) => {
      const data = node.data as CanvasNodeData;
      const matchesTab = sidebarTab === 'canvas'
        ? node.type === 'asset' || node.type === 'video' || node.type === 'imageGenerator'
        : node.type === 'asset' && data.kind !== 'text';
      return matchesTab && (!keyword || data.label.toLocaleLowerCase().includes(keyword));
    });
  }, [nodes, sidebarQuery, sidebarTab]);
  const focusSidebarNode = useCallback((node: CanvasNode) => {
    setSelectedNodeId(node.id);
    setNodes((current) => current.map((item) => ({ ...item, selected: item.id === node.id })));
    window.requestAnimationFrame(() => {
      void flowRef.current?.fitView({ nodes: [node], duration: 350, padding: 0.22, maxZoom: 1 });
    });
  }, [setNodes]);
  const handledFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest || focusRequest.projectId !== projectId || handledFocusNonceRef.current === focusRequest.nonce) return;
    const target = nodes.find((node) => node.id === focusRequest.nodeId
      || (!!focusRequest.taskId && typeof node.data.taskId === 'string' && node.data.taskId === focusRequest.taskId));
    handledFocusNonceRef.current = focusRequest.nonce;
    if (target) focusSidebarNode(target);
    onFocusRequestHandled?.(focusRequest.nonce, !!target);
  }, [focusRequest, projectId, nodes, focusSidebarNode, onFocusRequestHandled]);
  const fitCanvas = useCallback(() => {
    void flowRef.current?.fitView({
      duration: 350,
      padding: { top: 0.12, right: 0.12, bottom: 0.34, left: 0.12 },
      maxZoom: 1,
    });
  }, []);
  const undoCanvas = useCallback(() => {
    const previous = undoStackRef.current.pop();
    if (!previous) return;
    redoStackRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    setNodes(previous.nodes.map((node) => ({ ...node, selected: false })));
    setEdges(previous.edges.map((edge) => ({ ...edge, selected: false })));
    setSelectedNodeId('');
    setContextMenu(null);
    setConnectMenu(null);
    setHistoryVersion((value) => value + 1);
  }, [setEdges, setNodes]);
  const redoCanvas = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    setNodes(next.nodes.map((node) => ({ ...node, selected: false })));
    setEdges(next.edges.map((edge) => ({ ...edge, selected: false })));
    setSelectedNodeId('');
    setContextMenu(null);
    setConnectMenu(null);
    setHistoryVersion((value) => value + 1);
  }, [setEdges, setNodes]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLocaleLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); undoCanvas(); }
      if (event.key.toLocaleLowerCase() === 'y' || (event.key.toLocaleLowerCase() === 'z' && event.shiftKey)) { event.preventDefault(); redoCanvas(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redoCanvas, undoCanvas]);
  const canUndo = historyVersion >= 0 && undoStackRef.current.length > 0;
  const canRedo = historyVersion >= 0 && redoStackRef.current.length > 0;
  const selectedAssets = nodes.filter((node) => node.selected && node.type === 'asset' && (node.data as CanvasAssetData).kind !== 'text');
  const videoTargets = nodes.filter((node) => node.type === 'video');
  const imageTargets = nodes.filter((node) => node.type === 'imageGenerator');
  const generationTargets = [...videoTargets, ...imageTargets];
  const batchTarget = generationTargets.find((node) => node.id === batchTargetId) || generationTargets[0];
  const batchCompatibleAssets = batchTarget?.type === 'imageGenerator'
    ? selectedAssets.filter((node) => (node.data as CanvasAssetData).kind === 'image')
    : selectedAssets;
  const selectedAssetIds = new Set(selectedAssets.map((node) => node.id));
  const edgesToRemove = edges.filter((edge) => edge.selected || selectedAssetIds.has(edge.source));
  const cancelSelectedConnections = () => {
    handleEdgesDelete(edgesToRemove);
    const ids = new Set(edgesToRemove.map((edge) => edge.id));
    setEdges((current) => current.filter((edge) => !ids.has(edge.id)));
  };
  const batchControls = (selectedAssets.length > 0 || edgesToRemove.length > 0) && <div className="canvas-batchbar nodrag nopan" onClick={(event) => event.stopPropagation()}>
    <strong>已选 {selectedAssets.length} 个素材</strong>
    {selectedAssets.length > 0 && <><select aria-label="批量连接目标" value={batchTarget?.id || ''} onChange={(event) => setBatchTargetId(event.target.value)}><option value="" disabled>选择生成节点</option><optgroup label="视频节点">{videoTargets.map((node) => <option key={node.id} value={node.id}>▶ {node.data.label}</option>)}</optgroup><optgroup label="图片节点">{imageTargets.map((node) => <option key={node.id} value={node.id}>▧ {node.data.label}</option>)}</optgroup></select><button type="button" disabled={!batchTarget || batchCompatibleAssets.length === 0} onClick={() => { if (!batchTarget) return; const ids = batchCompatibleAssets.map((node) => node.id); if (batchTarget.type === 'imageGenerator') linkAssetsToImage(batchTarget.id, ids); else linkAssetsToVideo(batchTarget.id, ids); }}>连接 {batchCompatibleAssets.length} 个素材</button></>}
    {edgesToRemove.length > 0 && <button type="button" className="danger" onClick={cancelSelectedConnections}>取消 {edgesToRemove.length} 条连线</button>}
    <small>{batchTarget?.type === 'imageGenerator' && batchCompatibleAssets.length < selectedAssets.length ? '图片节点只接收图片，其他素材会自动忽略' : '也可拖任意选中素材的 ＋ 到生成节点内'}</small>
  </div>;

  return (
    <CanvasTaskContext.Provider value={taskContext}><section className="infinite-canvas-page">
      <div className="canvas-topbar">
        <div className="canvas-project-title"><span className="canvas-project-icon">▰</span><div><strong>{projectName}</strong><span>独立无限画布 · 自动保存到本机服务器</span></div></div>
        <div className="canvas-top-actions">
          {projectCost && (
            <button
              type="button"
              className="canvas-project-cost"
              title={`平台实扣 ${memberPriceText(`¥${projectCost.platformSettledCost.toFixed(2)}`, member)}（${projectCost.platformSettledCount} 条）· 本地记录 ${memberPriceText(`¥${projectCost.localOnlyCost.toFixed(2)}`, member)}（${projectCost.localOnlyCount} 条）${projectCost.unknownCostCount ? ` · 另有 ${projectCost.unknownCostCount} 条待核实` : ''}；点击打开任务中心查看明细`}
              onClick={() => openTaskCenter('')}
            >
              <span>本项目消费</span>
              <strong>{memberPriceText(`¥${projectCost.totalCost.toFixed(2)}`, member)}</strong>
              {projectCost.unknownCostCount > 0 && <small>+{projectCost.unknownCostCount}待核</small>}
            </button>
          )}
          <TaskCenter projectId={projectId} projectName={projectName} className="canvas-top-utility" onLocateTask={onLocateTask} openRequest={taskCenterRequest} />
          <span className={`canvas-save-status${saveStatus.startsWith('保存失败') ? ' failed' : ''}`}>{saveStatus}</span>
          <button type="button" className="canvas-top-utility" disabled={!canUndo} title="撤销（Ctrl + Z）" onClick={undoCanvas}>↶ 撤销</button>
          <button type="button" className="canvas-top-utility" disabled={!canRedo} title="重做（Ctrl + Y）" onClick={redoCanvas}>↷ 重做</button>
          <button type="button" className="canvas-top-utility" onClick={fitCanvas}>适应全部</button>
          <button type="button" className="canvas-top-utility" aria-pressed={showHelp} onClick={() => setShowHelp((open) => !open)}>操作帮助</button>
          <button type="button" className="btn ghost" onClick={() => void leaveCanvas()}>返回项目列表</button>
        </div>
      </div>
      <div className="canvas-workspace">
        <aside className="canvas-sidebar">
          <div className="canvas-sidebar-tabs">
            <button type="button" className={sidebarTab === 'canvas' ? 'active' : ''} onClick={() => setSidebarTab('canvas')}>全部节点</button>
            <button type="button" className={sidebarTab === 'assets' ? 'active' : ''} onClick={() => setSidebarTab('assets')}>素材资产</button>
          </div>
          <label className="canvas-sidebar-search"><span>⌕</span><input value={sidebarQuery} onChange={(event) => setSidebarQuery(event.target.value)} placeholder="搜索节点或文件名" /></label>
          <div className="canvas-sidebar-tools"><span>{sidebarTab === 'canvas' ? '节点列表' : '图片 / 视频 / 音频'}</span><button type="button" title="添加文本节点" onClick={() => createText()}>＋</button></div>
          <div className="canvas-node-list">
            {sidebarNodes.length === 0 && <div className="canvas-sidebar-empty">{sidebarQuery ? '没有匹配内容' : sidebarTab === 'assets' ? '还没有素材资产' : '画布暂无节点'}<br /><span>{sidebarQuery ? '换个关键词试试' : '右键空白处开始'}</span></div>}
            {sidebarNodes.map((node) => {
              const data = node.data as CanvasNodeData;
              return <button type="button" key={node.id} className={selectedNodeId === node.id ? 'active' : ''} onClick={() => focusSidebarNode(node)}><span className={`sidebar-node-icon ${data.kind}`}>{data.kind === 'text' ? '▤' : data.kind === 'image' || data.kind === 'image-generator' ? '▧' : data.kind === 'audio' ? '◖' : '▶'}</span><span title={data.label}>{data.label}</span><i>定位</i></button>;
            })}
          </div>
          <div className="canvas-sidebar-foot">显示 {sidebarNodes.length} / 共 {nodes.length} 个节点</div>
        </aside>
        <div className={`canvas-main${connecting ? ' connecting' : ''}${draggingFiles ? ' dragging-files' : ''}`} onClick={() => setContextMenu(null)} onDragEnter={onCanvasDragEnter} onDragOver={onCanvasDragOver} onDragLeave={onCanvasDragLeave} onDrop={onCanvasDrop}>
          <button type="button" className="canvas-help-pill" aria-expanded={showHelp} onClick={(event) => { event.stopPropagation(); setShowHelp((open) => !open); }}>? 操作提示</button>
          {showHelp && <div className={`canvas-help-panel nodrag nopan${selectedAssets.length > 0 || edgesToRemove.length > 0 ? ' with-batch' : ''}`}>
            <strong>画布操作</strong>
            <span>滚轮：上下平移</span><span>Ctrl + 滚轮：缩放</span><span>空白拖动：框选节点</span><span>空格 + 拖动：移动画布</span><span>拖素材到视频框：自动连接</span><span>双击连线或点 ×：取消引用</span>
          </div>}
          <ReactFlow
            nodes={nodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            connectionLineType={ConnectionLineType.Bezier}
            onInit={(instance) => { flowRef.current = instance; }}
            onMoveEnd={(_event, nextViewport) => setViewport(nextViewport)}
            defaultViewport={snapshot.viewport || { x: 0, y: 0, zoom: 1 }}
            onEdgesDelete={handleEdgesDelete}
            onNodesDelete={(removedNodes) => { checkpoint(); for (const removed of removedNodes) { const asset = nodeAsAsset(removed as CanvasNode); if (!asset || asset.kind === 'text') continue; for (const node of nodesRef.current.filter((item) => item.type === 'video')) removeReference(node.id, asset.kind, assetKey(asset)); if (asset.kind === 'image') for (const node of nodesRef.current.filter((item) => item.type === 'imageGenerator')) removeImageReference(node.id, assetKey(asset)); } }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onEdgeDoubleClick={(event, edge) => { event.stopPropagation(); handleEdgesDelete([edge]); setEdges((current) => current.filter((item) => item.id !== edge.id)); }}
            onNodeDragStart={(_event, node) => { checkpoint(); draggedAssetIdsRef.current = node.type === 'asset' ? selectedSourceIds(node.id) : []; }}
            onNodeDragStop={(event) => { const pointer = 'changedTouches' in event ? event.changedTouches[0] : event; if (pointer && draggedAssetIdsRef.current.length) { const target = generationTargetAtPoint(pointer.clientX, pointer.clientY); if (target?.type === 'video') linkAssetsToVideo(target.id, draggedAssetIdsRef.current); else if (target?.type === 'imageGenerator') linkAssetsToImage(target.id, draggedAssetIdsRef.current); } draggedAssetIdsRef.current = []; }}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            onPaneContextMenu={onPaneContextMenu}
            onNodeClick={(_event, node) => setSelectedNodeId(node.id)}
            onPaneClick={() => {
              setSelectedNodeId('');
              if (suppressNextPaneClickRef.current) {
                suppressNextPaneClickRef.current = false;
                return;
              }
              setConnectMenu(null);
              setContextMenu(null);
            }}
            panOnDrag={[1]}
            panActivationKeyCode="Space"
            selectionOnDrag
            selectionKeyCode="Shift"
            multiSelectionKeyCode="Shift"
            selectionMode={SelectionMode.Partial}
            connectionRadius={64}
            zoomOnScroll={false}
            panOnScroll
            panOnScrollMode={PanOnScrollMode.Vertical}
            zoomActivationKeyCode="Control"
            zoomOnPinch
            deleteKeyCode={['Delete', 'Backspace']}
            minZoom={0.15}
            maxZoom={2.5}
            defaultEdgeOptions={{ type: 'canvas-curve' }}
            onlyRenderVisibleElements
            fitView={!snapshot.viewport && nodes.length > 0}
            fitViewOptions={{ padding: 0.18, maxZoom: 1 }}
          >
            <Background color="#283149" gap={24} size={1} />
            <Controls showInteractive={false} />
            <MiniMap position="top-right" pannable zoomable nodeStrokeWidth={3} nodeColor={(node) => node.type === 'video' ? '#3aa8c1' : node.type === 'imageGenerator' ? '#8b6bd6' : (node.data as CanvasNodeData).kind === 'text' ? '#5e687a' : '#41667b'} maskColor="#05070bb5" />
          </ReactFlow>
          {draggingFiles && <div className="canvas-file-drop-overlay"><strong>松开即可上传到这里</strong><span>支持图片、视频和音频，可一次拖入多个文件</span></div>}
          {batchControls}
          <div className="canvas-floating-toolbar">
            <span className="canvas-gesture-hint" title="无需切换工具：直接拖动空白处框选；按住空格拖动平移">▱ 框选 · 空格拖动平移</span>
            <button type="button" className="canvas-floating-add" onClick={() => setContextMenu({ x: 88, y: window.innerHeight - 112 })}>＋</button>
            <button type="button" title="添加文本节点" onClick={() => createText()}>▤</button>
            <button type="button" title="上传图片、视频或音频" onClick={() => { pendingUploadPositionRef.current = undefined; mediaInputRef.current?.click(); }}>▧</button>
            <button type="button" title="添加图片生成节点" onClick={() => createImageNode({ x: 500, y: 180 })}>◩</button>
            <button type="button" title="添加视频生成节点" onClick={() => createVideoNode({ x: 560, y: 220 })}>▶</button>
            <span className="toolbar-divider" />
            <span className="canvas-zoom-hint">{Math.round(viewport.zoom * 100)}% · Ctrl + 滚轮缩放</span>
          </div>
        </div>
      </div>
      <input ref={mediaInputRef} type="file" accept="image/*,video/*,audio/*" multiple hidden onChange={(event) => { const pos = pendingUploadPositionRef.current; pendingUploadPositionRef.current = undefined; void uploadFiles(event.target.files, pos); event.target.value = ''; }} /><input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={(event) => { const pos = pendingUploadPositionRef.current; pendingUploadPositionRef.current = undefined; void uploadFiles(event.target.files, pos); event.target.value = ''; }} />
      {contextMenu && <div className="canvas-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} onClick={(event) => event.stopPropagation()}><button type="button" className="context-primary" onClick={() => { pendingUploadPositionRef.current = contextMenu.flowPosition || flowRef.current?.screenToFlowPosition({ x: contextMenu.x, y: contextMenu.y }); mediaInputRef.current?.click(); setContextMenu(null); }}>上传素材 <small>图片 / 视频 / 音频</small></button><div className="context-separator" /><button type="button" onClick={() => { createText(flowRef.current?.screenToFlowPosition(contextMenu) || { x: 330, y: 180 }); setContextMenu(null); }}>＋ 文本 / 大纲节点</button><button type="button" onClick={() => { createImageNode(flowRef.current?.screenToFlowPosition(contextMenu) || { x: 520, y: 180 }); setContextMenu(null); }}>＋ 图片生成节点</button><button type="button" onClick={() => { createVideoNode(flowRef.current?.screenToFlowPosition(contextMenu) || { x: 680, y: 220 }); setContextMenu(null); }}>＋ 视频生成节点</button><div className="context-separator" /><button type="button" onClick={() => { pendingUploadPositionRef.current = contextMenu.flowPosition || flowRef.current?.screenToFlowPosition({ x: contextMenu.x, y: contextMenu.y }); imageInputRef.current?.click(); setContextMenu(null); }}>上传图片素材</button><button type="button" disabled={!selectedNode} onClick={() => { if (selectedNode) deleteNode(selectedNode.id); setContextMenu(null); }}>删除选中节点 <small>Delete</small></button></div>}
      {connectMenu && <div className="canvas-connect-menu" style={{ left: connectMenu.x, top: connectMenu.y }} onClick={(event) => event.stopPropagation()}><strong>用所选素材创建</strong><button type="button" onClick={() => { createVideoFromAssets(connectMenu.sourceIds, connectMenu.position); setConnectMenu(null); }}><span>▶ 视频生成节点</span><small>图片 / 音频 / 视频</small></button><button type="button" disabled={!connectMenu.sourceIds.some((sourceId) => { const node = nodesRef.current.find((item) => item.id === sourceId); return node ? nodeAsAsset(node)?.kind === 'image' : false; }) || imageModels.length === 0} onClick={() => { createImageNode(connectMenu.position, connectMenu.sourceIds); setConnectMenu(null); }}><span>▧ 图片生成节点</span><small>使用图片作为参考图</small></button><div className="context-separator" /><button type="button" onClick={() => setConnectMenu(null)}>取消</button></div>}
      {completedVideos.length > 0 && <div className="canvas-history-dock"><span>已生成视频</span>{completedVideos.slice(0, 5).map((item) => <button key={item.taskId} type="button" onClick={() => addHistoryVideo(item)}>＋ {item.modelLabel}</button>)}</div>}
    </section></CanvasTaskContext.Provider>
  );
}
