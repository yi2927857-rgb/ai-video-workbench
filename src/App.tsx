import { MemberPriceContext, memberPriceText } from './utils/price-display';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  HistoryEntry,
  CreateVideoTaskRequest,
  ReferenceAsset,
  VideoMode,
  VideoParams,
  VideoTaskInfo,
  VirtualPersonAsset,
} from './types/video';
import type { BillingSummary } from './types/billing';
import { fetchVideoTask } from './services/video-api';
import { useVideoModels, VideoCatalogContext } from './hooks/use-video-models';
import { fetchBillingSummary } from './services/billing-api';
import { fetchMe, type AuthUser } from './services/auth-api';
import { useVideoTask } from './hooks/use-video-task';
import { useCanvasVideoTasks } from './hooks/use-canvas-video-tasks';
import { clearHistory, loadHistory, replaceHistory, upsertHistory } from './utils/history';
import { clearServerTaskHistory, fetchTaskHistory, importLegacyTaskHistory, saveTaskHistory } from './services/history-api';
import { readyAssets, removeAssetAndRenumber, referencesAsset, hasDeletedMarker } from './utils/assets';
import { clampDuration } from './utils/duration';
import { isGenerateAudioEnabled } from './utils/video-audio';
import { loadPersons, removePersonAndRewrite } from './utils/person-library';
import { loadDraft, saveDraft } from './utils/draft';
import PersonLibrary from './components/PersonLibrary';
import ModelSelector from './components/ModelSelector';
import ModeSelector from './components/ModeSelector';
import ReferenceImages from './components/ReferenceImages';
import ReferenceAudios from './components/ReferenceAudios';
import PromptInput, { type PromptInputHandle } from './components/PromptInput';
import ParamControls from './components/ParamControls';
import GenerateButton from './components/GenerateButton';
import VideoResult from './components/VideoResult';
import HistoryList from './components/HistoryList';
import InfiniteCanvas, { type CanvasFocusRequest } from './components/InfiniteCanvas';
import ImageWorkbench from './components/ImageWorkbench';
import ApiSettingsModal from './components/ApiSettingsModal';
import ProjectHub from './components/ProjectHub';
import EnhancementStatusDock from './components/EnhancementStatusDock';
import VideoLibrary from './components/VideoLibrary';
import TaskCenter from './components/TaskCenter';
import AudioWorkbench from './components/AudioWorkbench';
import { fetchProject, type ProjectInfo } from './services/projects-api';
import type { TaskCenterLocateTarget } from './types/tasks';

const DEFAULT_PARAMS: VideoParams = {
  ratio: '16:9',
  resolution: '720p',
  // 默认最短时长（各模型均为 4s；切换模型后由 clamp 逻辑自动校正）
  duration: 4,
  generateAudio: true,
  // 默认不保留水印；用户可以在高级选项中手动开启。
  watermark: false,
};

export default function App() {
  const draft = useMemo(() => loadDraft(), []);
  const [page, setPage] = useState<'workbench' | 'projects' | 'canvas' | 'image' | 'audio'>('workbench');
  const [selectedProject, setSelectedProject] = useState<ProjectInfo | null>(null);
  const [canvasFocusRequest, setCanvasFocusRequest] = useState<CanvasFocusRequest | null>(null);
  const [canvasFocusNotice, setCanvasFocusNotice] = useState('');
  const canvasFocusNonceRef = useRef(0);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  const catalog = useVideoModels(authUser?.id);
  const { models } = catalog;
  const [modelId, setModelId] = useState(draft.modelId || '');
  const [mode, setMode] = useState<VideoMode>(draft.mode || 'text2video');
  const [images, setImages] = useState<ReferenceAsset[]>(draft.images || []);
  const [audios, setAudios] = useState<ReferenceAsset[]>(draft.audios || []);
  const [prompt, setPrompt] = useState(draft.prompt || '');
  const [params, setParams] = useState<VideoParams>({ ...DEFAULT_PARAMS, ...(draft.params || {}) });
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState<{
    running: boolean;
    total: number;
    completed: number;
    recovered: number;
    unresolved: number;
    failed: number;
  } | null>(null);
  const [videoLibraryOpen, setVideoLibraryOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [, setBilling] = useState<BillingSummary | null>(null);
  const [, setBillingLoading] = useState(true);
  const [, setBillingError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [replay, setReplay] = useState<VideoTaskInfo | null>(null);
  // AI 人物库（localStorage 持久化）
  const [persons, setPersons] = useState<VirtualPersonAsset[]>(() => loadPersons());
  // 素材资产 API 是否真实模式（未配置端点时为 mock）
  const [assetApiReal, setAssetApiReal] = useState(false);
  const [draftSaveState, setDraftSaveState] = useState<'saving' | 'saved' | 'failed'>('saved');

  const { status, task, error, requestId, submissionPending, start, resume, retrySubmission, reset } = useVideoTask();
  const [canvasTaskNodeId, setCanvasTaskNodeId] = useState<string | null>(null);
  const archiveRefreshStartedRef = useRef(new Set<string>());
  const archiveRefreshTimersRef = useRef(new Set<number>());
  useEffect(() => () => {
    for (const timer of archiveRefreshTimersRef.current) window.clearTimeout(timer);
    archiveRefreshTimersRef.current.clear();
  }, []);
  const refreshCanvasArchiveHistory = useCallback((taskId: string) => {
    if (archiveRefreshStartedRef.current.has(taskId)) return;
    archiveRefreshStartedRef.current.add(taskId);
    const delays = [1500, 3000, 5000, 8000, 10000];
    let attempt = 0;
    const check = async () => {
      try {
        const rows = await fetchTaskHistory();
        const serverEntry = rows.find((item) => item.taskId === taskId);
        if (serverEntry) {
          setHistory((current) => replaceHistory([
            ...current.filter((item) => item.taskId !== taskId),
            { ...(current.find((item) => item.taskId === taskId) || {} as HistoryEntry), ...serverEntry },
          ]));
          if (serverEntry.videoUrl?.startsWith('/api/media/archive/')) return;
        }
      } catch { /* 任务中心仍可从服务端重新读取；这里不改写现有结果。 */ }
      const delay = delays[attempt++];
      if (delay === undefined) return;
      const timer = window.setTimeout(() => {
        archiveRefreshTimersRef.current.delete(timer);
        void check();
      }, delay);
      archiveRefreshTimersRef.current.add(timer);
    };
    void check();
  }, []);
  const recordCanvasHistory = useCallback((entry: HistoryEntry) => {
    setHistory(upsertHistory(entry));
    void saveTaskHistory(entry).then(() => {
      if (entry.status === 'succeeded' && entry.videoUrl && !entry.videoUrl.startsWith('/api/media/archive/')) refreshCanvasArchiveHistory(entry.taskId);
    }).catch(() => undefined);
  }, [refreshCanvasArchiveHistory]);
  const { runs: canvasRuns, start: startCanvasRun } = useCanvasVideoTasks(recordCanvasHistory, authUser?.id);

  // 自动保存当前工作台草稿。延迟写入避免连续输入提示词时频繁写磁盘。
  useEffect(() => {
    setDraftSaveState('saving');
    const timer = window.setTimeout(() => {
      const saved = saveDraft({ modelId, mode, prompt, params, images, audios });
      setDraftSaveState(saved ? 'saved' : 'failed');
    }, 250);
    return () => window.clearTimeout(timer);
  }, [modelId, mode, prompt, params, images, audios]);

  const refreshBilling = useCallback(async () => {
    setBillingLoading(true);
    try {
      setBilling(await fetchBillingSummary());
      setBillingError(null);
    } catch (reason) {
      setBillingError(reason instanceof Error ? reason.message : '无法读取积分账本');
    } finally {
      setBillingLoading(false);
    }
  }, []);

  const locateTaskNode = useCallback(async (target: TaskCenterLocateTarget): Promise<boolean> => {
    if (!target.projectId || !target.nodeId) return false;
    try {
      const destination = await fetchProject(target.projectId);
      const nodeExists = destination.snapshot.nodes.some((node) => node.id === target.nodeId
        || (!!target.taskId && node.data.taskId === target.taskId));
      if (!nodeExists || destination.readOnly) return false;
      const { snapshot: _snapshot, ...projectInfo } = destination;
      setSelectedProject(projectInfo);
      setCanvasFocusNotice('');
      setCanvasFocusRequest({ projectId: destination.id, nodeId: target.nodeId, taskId: target.taskId, nonce: ++canvasFocusNonceRef.current });
      setPage('canvas');
      void fetchTaskHistory().then((entries) => setHistory(replaceHistory(entries))).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }, []);
  const acknowledgeCanvasFocus = useCallback((nonce: number, found: boolean) => {
    setCanvasFocusRequest((current) => current?.nonce === nonce ? null : current);
    if (!found) setCanvasFocusNotice('已打开项目，但没有找到任务关联的画布节点；该节点可能已被删除。');
  }, []);

  const historySyncedUserRef = useRef('');

  // 单机个人模式：自动获取本地创作者身份
  useEffect(() => {
    fetchMe()
      .then((u) => setAuthUser(u || { id: 'local', name: '本地创作者', isAdmin: true }))
      .catch(() => setAuthUser({ id: 'local', name: '本地创作者', isAdmin: true }))
      .finally(() => setAuthChecked(true));
  }, []);

  // 加载模型配置（登录后执行；受保护接口需要会话）
  useEffect(() => {
    if (!authUser) return;
    // 素材资产 API 模式（real / mock）
    fetch('/api/assets/status')
      .then((r) => r.json())
      .then((d) => setAssetApiReal(!!d.real))
      .catch(() => setAssetApiReal(false));
  }, [authUser]);

  useEffect(() => {
    setModelId(previous => previous || models.find(m => m.configured)?.id || '');
  }, [models]);

  // 每个登录账号都以服务端历史为准。旧版 localStorage 记录会幂等迁移，
  // 因此换浏览器、刷新页面或从局域网另一台电脑登录后仍能看到同一批任务。
  useEffect(() => {
    if (!authUser || historySyncedUserRef.current === authUser.id) return;
    historySyncedUserRef.current = authUser.id;
    let cancelled = false;
    void (async () => {
      try {
        const legacy = loadHistory();
        const serverHistory = legacy.length > 0
          ? await importLegacyTaskHistory(legacy)
          : await fetchTaskHistory();
        if (cancelled) return;
        setHistory(replaceHistory(serverHistory));

        // 只自动恢复明确仍在排队/生成中的任务；账本补回的 unknown 历史由用户点击查询，
        // 避免登录时同时向上游发送大量只读查询。
        const pending = serverHistory.filter((entry) =>
          !entry.videoUrl && (entry.status === 'queued' || entry.status === 'running'),
        );
        for (const entry of pending.slice(0, 8)) {
          try {
            const latest = await fetchVideoTask(entry.taskId);
            const next: HistoryEntry = {
              ...entry,
              status: latest.status,
              requestId: latest.requestId || entry.requestId,
              videoUrl: latest.content?.localVideoUrl || latest.content?.videoUrlHd || latest.content?.videoUrl || entry.videoUrl,
              coverUrl: latest.content?.coverUrl || entry.coverUrl,
              error: latest.error?.message,
              updatedAt: Date.now(),
            };
            await saveTaskHistory(next);
            if (!cancelled) setHistory(upsertHistory(next));
          } catch {
            // 上游短暂不可达时保留服务端任务 ID，下次仍可继续恢复。
          }
        }
        if (!cancelled) void refreshBilling();
      } catch (reason) {
        if (!cancelled) setServerError(reason instanceof Error ? `任务历史同步失败：${reason.message}` : '任务历史同步失败');
      }
    })();
    return () => { cancelled = true; };
  }, [authUser, refreshBilling]);

  // 首次进入和每次生成状态变化后刷新本地记录。
  useEffect(() => {
    void refreshBilling();
  }, [status, refreshBilling]);

  // 页面启动时：对非终态（处理中）的人物资产查询一次最新状态（刷新不丢失人物库）
  useEffect(() => {
    for (const p of persons) {
      if (p.status === 'processing' && p.assetId) {
        fetch(`/api/assets/persons/${encodeURIComponent(p.assetId)}`)
          .then((r) => r.json())
          .then((data) => {
            setPersons((prev) =>
              prev.map((x) => {
                if (x.id !== p.id) return x;
                if (data.status === 'Active') {
                  return { ...x, status: 'active', arkStatus: 'Active', error: undefined, mock: data.mock, updatedAt: Date.now() };
                }
                if (data.status === 'Failed') {
                  return { ...x, status: 'failed', arkStatus: 'Failed', error: data.error || '素材处理失败', mock: data.mock, updatedAt: Date.now() };
                }
                return x;
              }),
            );
          })
          .catch(() => undefined);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const model = useMemo(() => models.find((m) => m.id === modelId) || models[0], [models, modelId]);

  // 模型切换时，把参数收敛到该模型能力范围内（时长按 min/max 自动 clamp）
  useEffect(() => {
    if (!model) return;
    setParams((p) => {
      const ratio = model.capabilities.ratios.includes(p.ratio) ? p.ratio : model.capabilities.ratios[0];
      const resolution = model.capabilities.resolutions.includes(p.resolution)
        ? p.resolution
        : model.capabilities.resolutions[0];
      const duration = clampDuration(model.capabilities.duration, p.duration, model.capabilities.durationOptions);
      return { ...p, ratio, resolution, duration };
    });
  }, [model]);

  // 首次轮询到任务后立即写入历史；不能等到结束，否则 10 分钟前端轮询超时
  // 或刷新页面时会丢掉 taskId，无法向上游取回实际已完成的视频。
  useEffect(() => {
    if (!task) return;
    const entry: HistoryEntry = {
      taskId: task.id,
      modelId: model?.id,
      modelLabel: model?.label || task.id,
      mode,
      prompt: prompt.trim() || '（空提示词）',
      status: task.status,
      error: task.error?.message,
      requestId: requestId ?? task.requestId,
      videoUrl: task.content?.localVideoUrl || task.content?.videoUrlHd || task.content?.videoUrl,
      coverUrl: task.content?.coverUrl,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      projectId: canvasTaskNodeId ? selectedProject?.id : undefined,
      projectName: canvasTaskNodeId ? selectedProject?.name : undefined,
      nodeId: canvasTaskNodeId || undefined,
    };
    setHistory(upsertHistory(entry));
    void saveTaskHistory(entry).catch(() => undefined);
  }, [status, task, model, mode, prompt, requestId, canvasTaskNodeId, selectedProject?.id, selectedProject?.name]);

  // 生成模式切换：仅切换模式，不再清空已上传素材（素材在内存中保留，
  // 切回图生视频/全能参考可继续使用；文生视频模式生成时会提示需先切换模式）
  const changeMode = useCallback((m: VideoMode) => {
    setMode(m);
  }, []);

  // 删除图片：若被 Prompt 引用则先确认；删除后重编号并改写 Prompt（被删除引用 → 【已删除图片N】）
  const removeImage = useCallback(
    (id: string) => {
      const target = images.find((a) => a.id === id);
      if (!target) return;
      if (referencesAsset(prompt, target.displayName)) {
        const ok = window.confirm(
          `当前提示词正在引用「${target.displayName}」。删除后该引用将变为失效标记（【已删除${target.displayName}】），是否继续？`,
        );
        if (!ok) return;
      }
      const r = removeAssetAndRenumber(images, id, prompt);
      setImages(r.assets);
      if (r.changed) setPrompt(r.prompt);
    },
    [images, prompt],
  );

  // 删除音频：同上（音频1、音频2…）
  const removeAudio = useCallback(
    (id: string) => {
      const target = audios.find((a) => a.id === id);
      if (!target) return;
      if (referencesAsset(prompt, target.displayName)) {
        const ok = window.confirm(
          `当前提示词正在引用「${target.displayName}」。删除后该引用将变为失效标记（【已删除${target.displayName}】），是否继续？`,
        );
        if (!ok) return;
      }
      const r = removeAssetAndRenumber(audios, id, prompt);
      setAudios(r.assets);
      if (r.changed) setPrompt(r.prompt);
    },
    [audios, prompt],
  );

  // 移除 AI 人物（第一版仅本地移除，不调用官方 DeleteAsset）：
  // 被引用的删除 → 【已删除人物N】；其余人物重编号并改写 Prompt
  const removePerson = useCallback(
    (id: string) => {
      const target = persons.find((p) => p.id === id);
      if (!target) return;
      if (referencesAsset(prompt, target.displayName)) {
        const ok = window.confirm(
          `当前提示词正在引用「${target.displayName}」。移除后该引用将变为失效标记（【已删除${target.displayName}】），是否继续？`,
        );
        if (!ok) return;
      }
      const r = removePersonAndRewrite(persons, id, prompt);
      setPersons(r.persons);
      if (r.changed) setPrompt(r.prompt);
    },
    [persons, prompt],
  );

  const readyImages = useMemo(() => readyAssets(images), [images]);
  const readyAudios = useMemo(() => readyAssets(audios), [audios]);
  const allReady = images.length === readyImages.length && audios.length === readyAudios.length;

  // Prompt 光标插入句柄：素材卡片上的 @ 按钮把 @图片N / @音频N 插入 Prompt 当前光标位置
  const promptInputRef = useRef<PromptInputHandle>(null);
  const resultPanelRef = useRef<HTMLElement>(null);
  const insertPromptRef = useCallback((displayName: string) => {
    promptInputRef.current?.insertAtCursor(`@${displayName}`);
  }, []);

  // Base64 总数据量预估（data URL 为 ASCII，字符数 ≈ UTF-8 字节数；官方单次请求 ≤64MB）
  const estimatedBodyBytes = useMemo(() => {
    let sum = 0;
    for (const a of images) sum += a.data.length;
    for (const a of audios) sum += a.data.length;
    return sum;
  }, [images, audios]);

  // 生成前校验（中文提示，优先于按钮置灰提示）
  const blockReason: string | null = useMemo(() => {
    if (!model?.configured) return null; // 由下方单独提示
    if (prompt.trim().length === 0) return '请输入提示词';
    if (!allReady) return '正在读取素材，请稍候…';
    if (mode === 'text2video' && (images.length > 0 || audios.length > 0 || persons.length > 0)) {
      return '文生视频模式不能携带参考素材或人物资产，请切换到「图生视频」或「全能参考」（素材与人物库已保留）';
    }
    if (mode === 'image2video' && images.length === 0 && persons.length === 0) {
      return '图生视频模式至少需要一张参考图片或一位已认证人物';
    }
    if (mode === 'full-reference' && images.length === 0 && persons.length === 0) {
      return '全能参考模式至少需要一张参考图片或一位已认证人物（官方不支持纯文本+音频输入）';
    }
    // 提示词引用了未认证/不存在的人物 → 禁止生成，避免浪费费用
    const personRefRe = /@?(人物)(\d+)(?!\d)/g;
    let pm: RegExpExecArray | null;
    while ((pm = personRefRe.exec(prompt))) {
      const n = Number(pm[2]);
      const person = persons[n - 1];
      if (!person || person.status !== 'active' || !person.assetId) {
        return `提示词引用了未认证或不可用的人物「人物${n}」，请先在 AI 人物库确认该人物已认证（Active）`;
      }
    }
    if (hasDeletedMarker(prompt)) {
      return '提示词中存在失效的素材引用（【已删除图片N】/【已删除音频N】/【已删除人物N】），请先修正提示词后再生成';
    }
    if (estimatedBodyBytes >= 60 * 1024 * 1024) {
      return '当前参考素材总数据量过大（预计超过 60MB），Seedance API 单次请求不能超过 64MB，请删除部分素材或压缩图片/音频。';
    }
    return null;
  }, [model, prompt, allReady, mode, images, audios, persons, estimatedBodyBytes]);

  const canGenerate =
    !!model?.configured && blockReason === null && status !== 'creating' && status !== 'polling' && status !== 'waiting';

  const handleGenerate = useCallback(() => {
    if (!model || !canGenerate) return;
    setModelPickerOpen(false);
    setCanvasTaskNodeId(null);
    setReplay(null);
    reset();
    void start({
      model: model.id,
      mode,
      prompt: prompt.trim(),
      images: readyImages.map((a) => a.data),
      referenceMetadata: { images: readyImages.map((a) => ({ id: a.id, name: a.fileName || a.displayName })), audios: readyAudios.map((a) => ({ id: a.id, name: a.fileName || a.displayName })) },
      audios: readyAudios.map((a) => ({ dataUrl: a.data, duration: a.duration })),
      videos: [],
      // 仅携带已认证（Active）人物，按「人物N」顺序；生成时以官方 Asset ID 引用
      persons: persons
        .filter((p) => p.status === 'active' && !!p.assetId)
        .map((p) => ({ displayName: p.displayName, assetId: p.assetId as string })),
      parameters: {
        ratio: params.ratio,
        resolution: params.resolution,
        duration: params.duration,
        generateAudio: isGenerateAudioEnabled(model, params.generateAudio),
        watermark: params.watermark,
      },
    });
  }, [model, canGenerate, reset, start, mode, prompt, readyImages, readyAudios, persons, params]);

  // 每次画布提交独立跟踪；后台仍归入统一历史。
  const handleCanvasGenerate = useCallback((payload: CreateVideoTaskRequest, nodeId: string) => {
    if (!selectedProject) return;
    const label = models.find((item) => item.id === payload.model)?.label || payload.model;
    startCanvasRun(payload, nodeId, selectedProject.id, selectedProject.name, label);
  }, [models, selectedProject, startCanvasRun]);

  if (!authChecked || !authUser) {
    return (
      <div className="app">
        <div className="panel-note" style={{ padding: 48, textAlign: 'center' }}>正在加载 AI 视频工作台…</div>
      </div>
    );
  }

  if (page === 'audio') return <AudioWorkbench onBack={() => setPage('workbench')} />;
  if (page === 'image') {
    return (
      <MemberPriceContext.Provider value={!authUser.isAdmin}><ImageWorkbench
        onBack={() => setPage('workbench')}
        onGenerated={refreshBilling}
      /><EnhancementStatusDock /></MemberPriceContext.Provider>
    );
  }

  if (page === 'projects') {
    return <><ProjectHub onBack={() => setPage('workbench')} onOpen={(project) => { setSelectedProject(project); setPage('canvas'); }} onLocateTask={locateTaskNode} /><EnhancementStatusDock /></>;
  }

  if (page === 'canvas') {
    if (!selectedProject) return <><ProjectHub onBack={() => setPage('workbench')} onOpen={(project) => { setSelectedProject(project); setPage('canvas'); }} onLocateTask={locateTaskNode} /><EnhancementStatusDock /></>;
    return (
      <MemberPriceContext.Provider value={!authUser.isAdmin}><VideoCatalogContext.Provider value={catalog}><div className="app app-canvas">
        {canvasFocusNotice && <div className="banner warn" role="alert">{canvasFocusNotice}<button type="button" className="btn ghost small" onClick={() => setCanvasFocusNotice('')}>关闭</button></div>}
        <InfiniteCanvas
          projectId={selectedProject.id}
          projectName={selectedProject.name}
          models={models}
          history={history}
          generations={canvasRuns.filter((run) => run.projectId === selectedProject.id)}
          selectedModelId={modelId}
          onSelectModel={(id) => {
            setModelId(id);
            setPage('workbench');
          }}
          onGenerate={handleCanvasGenerate}
          onBack={() => setPage('projects')}
          focusRequest={canvasFocusRequest}
          onFocusRequestHandled={acknowledgeCanvasFocus}
          onLocateTask={locateTaskNode}
        />
        <EnhancementStatusDock />
      </div></VideoCatalogContext.Provider></MemberPriceContext.Provider>
    );
  }

  const handleSelectHistory = (entry: HistoryEntry) => {
    void (async () => {
      try {
        const latest = await fetchVideoTask(entry.taskId);
        const resolved = latest;
        const next: HistoryEntry = {
          ...entry,
          status: latest.status,
          requestId: latest.requestId || entry.requestId,
          videoUrl: latest.content?.localVideoUrl || latest.content?.videoUrlHd || latest.content?.videoUrl || entry.videoUrl,
          coverUrl: latest.content?.coverUrl || entry.coverUrl,
          error: latest.error?.message,
          updatedAt: Date.now(),
        };
        setHistory(upsertHistory(next));
        void saveTaskHistory(next).catch(() => undefined);
        setReplay(resolved);
      } catch (e) {
        setServerError(e instanceof Error ? e.message : '无法查询历史任务状态');
      }
    })();
  };

  const refreshUnfinishedHistory = () => {
    if (historyRefresh?.running) return;
    const candidates = history.filter((entry) =>
      !entry.videoUrl && (entry.status === 'unknown' || entry.status === 'queued' || entry.status === 'running'),
    ).slice(0, 20);
    if (candidates.length === 0) {
      setHistoryRefresh({ running: false, total: 0, completed: 0, recovered: 0, unresolved: 0, failed: 0 });
      return;
    }
    setServerError(null);
    setHistoryRefresh({ running: true, total: candidates.length, completed: 0, recovered: 0, unresolved: 0, failed: 0 });
    void (async () => {
      let recovered = 0;
      let unresolved = 0;
      let failed = 0;
      for (let index = 0; index < candidates.length; index += 1) {
        const entry = candidates[index];
        try {
          const latest = await fetchVideoTask(entry.taskId);
          const videoUrl = latest.content?.localVideoUrl || latest.content?.videoUrlHd || latest.content?.videoUrl || entry.videoUrl;
          const next: HistoryEntry = {
            ...entry,
            status: latest.status,
            requestId: latest.requestId || entry.requestId,
            videoUrl,
            coverUrl: latest.content?.coverUrl || entry.coverUrl,
            error: latest.error?.message,
            updatedAt: Date.now(),
          };
          await saveTaskHistory(next);
          setHistory((current) => replaceHistory(current.map((item) => item.taskId === next.taskId ? next : item)));
          if (videoUrl || latest.status !== 'unknown') recovered += 1;
          else unresolved += 1;
        } catch {
          failed += 1;
        }
        setHistoryRefresh({
          running: index + 1 < candidates.length,
          total: candidates.length,
          completed: index + 1,
          recovered,
          unresolved,
          failed,
        });
      }
      void refreshBilling();
    })();
  };

  const displayTask = replay ?? task;
  const displayStatus = replay
    ? (replay.status === 'succeeded' ? 'succeeded' : replay.status === 'failed' || replay.status === 'cancelled' ? 'failed' : 'polling')
    : status;
  const accountUnavailableCount = models.filter((m) => m.accountAvailability === 'unavailable').length;
  const missingConfigCount = models.filter(
    (m) => !m.configured && m.accountAvailability !== 'unavailable',
  ).length;
  const estimatedGenerationCost = model
    ? model.billingMode === 'per-request' ? model.priceCnyPerRequest : model.billingMode === 'per-million-tokens' && model.priceCnyPerMillionTokens !== undefined && model.estimatedTokensPerSecond !== undefined
      ? (model.priceCnyPerMillionTokens * model.estimatedTokensPerSecond * params.duration) / 1_000_000
      : model.priceCnyPerSecond !== undefined
        ? model.priceCnyPerSecond * params.duration
        : undefined
    : undefined;
  const selectedModeLabel = mode === 'text2video' ? '文生视频' : mode === 'image2video' ? '图生视频' : '全能参考';
  const selectedAssetCount = images.length + audios.length + persons.filter((person) => person.status === 'active').length;
  const unfinishedHistoryCount = history.filter((entry) =>
    !entry.videoUrl && (entry.status === 'unknown' || entry.status === 'queued' || entry.status === 'running'),
  ).length;

  return (
    <MemberPriceContext.Provider value={!authUser.isAdmin}><VideoCatalogContext.Provider value={catalog}><div className="app">
      <EnhancementStatusDock />
      <header className="app-header">
        <div className="brand">
          <span className="logo">▶</span>
          <h1>AI 视频工作台</h1>
        </div>
        <nav className="workspace-nav" aria-label="创作工具">
          <button type="button" className="workspace-nav-item active">视频生成</button>
          <button type="button" className="workspace-nav-item" onClick={() => setPage('projects')}>项目画布</button>
          <button type="button" className="workspace-nav-item" onClick={() => setPage('image')}>图片生成</button>
          {authUser?.isAdmin && <button type="button" className="workspace-nav-item" onClick={() => setPage('audio')}>音频生成</button>}
        </nav>
        <div className="header-tools">
          <span
            className={`server-status ${serverError ? 'down' : 'up'}`}
            title={serverError || '本地 API 服务正常'}
          >
            {serverError ? 'API 服务未连接' : 'API 正常'}
          </span>
          {(status === 'creating' || status === 'polling' || status === 'waiting') && (
            <button
              type="button"
              className="task-activity"
              onClick={() => resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              <span className="task-activity-dot" />
              {status === 'creating' ? '正在提交' : status === 'waiting' ? '任务待确认' : '视频生成中'}
            </button>
          )}
          <button
            type="button"
            className={`header-tool-button api-settings-trigger${models.filter((item) => item.configured).length === 0 ? ' needs-config' : ''}`}
            onClick={() => {
              setApiSettingsOpen(true);
              setHistoryOpen(false);
              setVideoLibraryOpen(false);
              setModelPickerOpen(false);
            }}
          >
            API 设置 {models.filter((item) => item.configured).length === 0 ? '· 待配置' : ''}
          </button>
          <TaskCenter className="header-tool-button" beforeOpen={() => { setHistoryOpen(false); setVideoLibraryOpen(false); setApiSettingsOpen(false); setModelPickerOpen(false); }} onLocateTask={locateTaskNode} />
          <button type="button" className={`header-tool-button${historyOpen ? ' active' : ''}`} onClick={() => { setHistoryOpen((open) => !open); setVideoLibraryOpen(false); }}>
            历史 {history.length > 0 ? history.length : ''}
          </button>
          <button type="button" className={`header-tool-button${videoLibraryOpen ? ' active' : ''}`} onClick={() => { setVideoLibraryOpen((open) => !open); setHistoryOpen(false); }}>
            成片库
          </button>
        </div>
      </header>

      {serverError && <div className="banner warn">{serverError}</div>}

      {!serverError && models.filter((item) => item.configured).length === 0 && (
        <div className="banner info api-setup-banner">
          <span>尚未配置视频生成 API Key。支持填写任意中转站或火山方舟接口，也可联系获取 <strong>10s Seedance 2.5 免费测试额度</strong>。</span>
          <button type="button" className="btn primary small" onClick={() => setApiSettingsOpen(true)}>立即配置 API</button>
        </div>
      )}

      {!serverError && (accountUnavailableCount > 0 || missingConfigCount > 0) && (
        <details className="banner info channel-summary">
          <summary>
            模型渠道状态：{models.filter((item) => item.configured).length} 个可选
            {accountUnavailableCount > 0 ? ` · ${accountUnavailableCount} 个账号未开放` : ''}
            {missingConfigCount > 0 ? ` · ${missingConfigCount} 个待接入` : ''}
          </summary>
          <p>不可用配置仍完整保留，只是在日常选择器中收起。模型目录显示可用不代表生成一定成功，请以下单前展示的账号、价格和成功率为准。</p>
        </details>
      )}

      <main className="layout">
        <section className="panel controls-panel">
          <div className="panel-title-row">
            <div>
              <h2>视频生成</h2>
              <p className="panel-title-note">按顺序完成设置，页面会自动保存草稿。</p>
            </div>
            <span className={`draft-save-status ${draftSaveState}`}>
              {draftSaveState === 'saving' ? '正在保存…' : draftSaveState === 'saved' ? '草稿已保存' : '草稿保存失败（素材可能过大）'}
            </span>
          </div>
          <div className="workflow-stack">
            <section className="workflow-section">
              <div className="workflow-section-head">
                <span>1</span>
                <div><strong>选择模型与模式</strong><small>先确定能力、价格和输入方式</small></div>
              </div>
              <div className="workflow-section-body">
                <div className="field">
                  <label>模型</label>
                  <ModelSelector
                    models={models}
                    value={model?.id || ''}
                    onChange={setModelId}
                    open={modelPickerOpen}
                    onOpenChange={setModelPickerOpen}
                  />
                </div>
                <div className="field workflow-last-field">
                  <label>生成模式</label>
                  <ModeSelector value={mode} onChange={changeMode} />
                  {mode === 'text2video' && (
                    <div className="ref-mode-note">
                      {images.length > 0 || audios.length > 0
                        ? `当前已保留 ${images.length} 张参考图片${audios.length > 0 ? `、${audios.length} 段参考音频` : ''}（切换模式不会丢失），切换到「图生视频 / 全能参考」即可继续上传与引用。`
                        : '「图生视频」可上传多张参考图片，「全能参考」还可添加参考音频；上传后输入 @ 即可在提示词中引用。'}
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="workflow-section">
              <div className="workflow-section-head">
                <span>2</span>
                <div><strong>添加参考素材</strong><small>{selectedAssetCount > 0 ? `已添加 ${selectedAssetCount} 项素材` : '可选：人物、图片与音频'}</small></div>
              </div>
              <div className="workflow-section-body">
                <div className="field">
                  <PersonLibrary
                    persons={persons}
                    setPersons={setPersons}
                    onInsert={insertPromptRef}
                    onRemove={removePerson}
                    apiReal={assetApiReal}
                  />
                </div>

                {mode !== 'text2video' && (
                  <div className="field">
                    <div className="field-head">
                      <label>参考图片（{images.length}/{model?.capabilities.maxReferenceImages ?? '?'}）</label>
                    </div>
                    {model ? (
                      <ReferenceImages
                        assets={images}
                        max={model.capabilities.maxReferenceImages}
                        onChange={setImages}
                        onRemove={removeImage}
                        onInsert={insertPromptRef}
                      />
                    ) : (
                      <div className="panel-note">正在加载模型配置…</div>
                    )}
                    <div className="ref-size-note">多参考素材使用 Base64 时受 64MB 总请求限制，大文件建议减少数量或压缩。</div>
                  </div>
                )}

                {mode === 'full-reference' && (
                  <div className="field workflow-last-field">
                    <div className="field-head">
                      <label>参考音频（{audios.length}/{model?.capabilities.maxReferenceAudios ?? '?'}）</label>
                      <span className="char-count">
                        {model?.provider === 'zongheng' ? '音频时长限制未公布；本机单文件≤15MB' : <>单段 {model?.capabilities.minReferenceAudioDuration ?? '?'}–{model?.capabilities.maxReferenceAudioDuration ?? '?'}s · 合计≤{model?.capabilities.maxTotalReferenceAudioDuration ?? '?'}s</>}
                      </span>
                    </div>
                    {model ? (
                      <ReferenceAudios
                        assets={audios}
                        max={model.capabilities.maxReferenceAudios}
                        minPerDuration={model.capabilities.minReferenceAudioDuration}
                        maxPerDuration={model.capabilities.maxReferenceAudioDuration}
                        maxTotalDuration={model.capabilities.maxTotalReferenceAudioDuration}
                        onChange={setAudios}
                        onRemove={removeAudio}
                        onInsert={insertPromptRef}
                      />
                    ) : (
                      <div className="panel-note">正在加载模型配置…</div>
                    )}
                  </div>
                )}
              </div>
            </section>

            <section className="workflow-section">
              <div className="workflow-section-head">
                <span>3</span>
                <div><strong>描述画面</strong><small>输入 @ 可引用已上传素材</small></div>
              </div>
              <div className="workflow-section-body workflow-prompt-body">
                <PromptInput
                  ref={promptInputRef}
                  value={prompt}
                  onChange={setPrompt}
                  images={images}
                  audios={audios}
                  persons={persons}
                  onFocusModeOpen={() => { setModelPickerOpen(false); setHistoryOpen(false); setVideoLibraryOpen(false); setApiSettingsOpen(false); }}
                />
              </div>
            </section>

            <section className="workflow-section">
              <div className="workflow-section-head">
                <span>4</span>
                <div><strong>确认输出参数</strong><small>比例、清晰度、时长与音频</small></div>
              </div>
              <div className="workflow-section-body">
                {model ? (
                  <ParamControls
                    model={model}
                    params={params}
                    onChange={(patch) => setParams((p) => ({ ...p, ...patch }))}
                  />
                ) : <div className="panel-note">正在加载模型配置…</div>}
              </div>
            </section>
          </div>

          <div className={`generation-dock${modelPickerOpen ? ' model-picker-active' : ''}`}>
            <div className="generation-dock-summary">
              <strong>{estimatedGenerationCost === undefined ? '费用待平台结算' : `预计 ${memberPriceText(`¥${estimatedGenerationCost.toFixed(2)}`, !authUser.isAdmin)}`}</strong>
              <span>{model?.familyLabel || model?.label || '请选择模型'} · {selectedModeLabel} · {params.ratio} · {params.resolution.toUpperCase()} · {params.duration}s</span>
            </div>
            <GenerateButton
              status={status}
              disabled={!canGenerate}
              onClick={handleGenerate}
              submissionPending={submissionPending}
              onCheckSubmission={retrySubmission}
            />
            {model && !model.configured && (
              <div className="form-error generation-dock-warning">当前模型未配置：请在服务端模型配置中补充 Model ID 或接入点 ID。</div>
            )}
            {model?.configured && blockReason && <div className="form-error generation-dock-warning">{blockReason}</div>}
          </div>
        </section>

        <section className={`panel result-panel${modelPickerOpen ? ' model-picker-active' : ''}`} ref={resultPanelRef}>
          <h2>生成结果</h2>
          {modelPickerOpen ? (
            <div className="result-picker-guard" role="status">
              <span>⇄</span>
              <strong>正在选择模型</strong>
              <p>成片预览已暂时收起，选择渠道或点击“收起模型”后会自动恢复。</p>
              <button type="button" className="btn ghost small" onClick={() => setModelPickerOpen(false)}>返回成片</button>
            </div>
          ) : (
            <VideoResult
              task={displayTask}
              status={displayStatus}
              error={replay ? replay.error?.message || null : error}
              requestId={replay ? replay.requestId : requestId}
              onResume={() => task?.id && void resume(task.id)}
              submissionPending={submissionPending}
              onCheckSubmission={retrySubmission}
            />
          )}
        </section>
      </main>

      {historyOpen && (
        <>
          <button type="button" className="workspace-drawer-backdrop" aria-label="关闭历史记录" onClick={() => setHistoryOpen(false)} />
          <aside className="workspace-drawer" aria-label="历史记录">
            <div className="workspace-drawer-head">
              <div>
                <span className="drawer-eyebrow">TASK HISTORY</span>
                <h2>生成历史</h2>
                <p>任务会自动保存；未完成的任务可点击继续查询。</p>
              </div>
              <button type="button" className="drawer-close" onClick={() => setHistoryOpen(false)} aria-label="关闭">×</button>
            </div>
            {(unfinishedHistoryCount > 0 || historyRefresh) && (
              <div className="workspace-drawer-tools history-recovery-tools">
                <div>
                  <strong>{historyRefresh?.running
                    ? `正在查询 ${historyRefresh.completed}/${historyRefresh.total}`
                    : historyRefresh
                      ? `查询完成：恢复 ${historyRefresh.recovered} · 仍未知 ${historyRefresh.unresolved} · 查询失败 ${historyRefresh.failed}`
                      : `${unfinishedHistoryCount} 个任务状态待恢复`}</strong>
                  <span>只向上游查询已有任务，不会重新生成或重复扣费</span>
                </div>
                <button
                  type="button"
                  className="btn small"
                  onClick={refreshUnfinishedHistory}
                  disabled={!!historyRefresh?.running || unfinishedHistoryCount === 0}
                >
                  {historyRefresh?.running ? '查询中…' : `刷新未完成${unfinishedHistoryCount ? ` (${unfinishedHistoryCount})` : ''}`}
                </button>
              </div>
            )}
            <div className="workspace-drawer-body">
              <HistoryList
                items={history}
                activeTaskId={displayTask?.id}
                onSelect={(entry) => { handleSelectHistory(entry); setHistoryOpen(false); }}
              />
            </div>
            {history.length > 0 && (
              <div className="workspace-drawer-footer">
                <span>共 {history.length} 条任务记录</span>
                <button
                  type="button" className="btn ghost small danger"
                  onClick={async () => {
                    if (!window.confirm('确认清空全部任务历史？本地视频备份不会被删除。')) return;
                    try {
                      await clearServerTaskHistory();
                      clearHistory();
                      setHistory([]);
                    } catch (reason) {
                      setServerError(reason instanceof Error ? reason.message : '清空任务历史失败');
                    }
                  }}
                >
                  清空历史
                </button>
              </div>
            )}
          </aside>
        </>
      )}

      {videoLibraryOpen && <VideoLibrary onClose={() => setVideoLibraryOpen(false)} />}

      {apiSettingsOpen && (
        <ApiSettingsModal
          onClose={() => setApiSettingsOpen(false)}
          onSaved={() => {
            void catalog.refresh();
          }}
        />
      )}

      <footer className="app-footer">
        AI 视频工作台（开源单机版）· API 密钥仅保存于本机服务端 · 商务合作 / 免费领 10s Seedance 2.5 测试额度：gaoyugao48@gmail.com
      </footer>
    </div></VideoCatalogContext.Provider></MemberPriceContext.Provider>
  );
}
