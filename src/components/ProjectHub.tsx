import { useEffect, useMemo, useState } from 'react';
import TaskCenter from './TaskCenter';
import {
  createProject,
  deleteProject,
  fetchProject,
  fetchProjects,
  renameProject,
  setProjectShared,
  type ProjectInfo,
} from '../services/projects-api';
import { loadLegacyCanvasSnapshot } from '../utils/canvas-storage';
import type { TaskCenterLocateTarget } from '../types/tasks';

interface Props { onOpen: (project: ProjectInfo) => void; onBack: () => void; onLocateTask?: (target: TaskCenterLocateTarget) => Promise<boolean> | boolean; }
type ProjectSort = 'updated' | 'created' | 'name';

function formatTime(value: string) {
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 0 && diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff >= 0 && diff < 604_800_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return date.toLocaleString('zh-CN');
}

export default function ProjectHub({ onOpen, onBack, onLocateTask }: Props) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ProjectSort>('updated');
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = async () => {
    setLoading(true);
    try {
      let list = await fetchProjects();
      if (!list.some(project => project.isOwner !== false)) {
        const legacy = await loadLegacyCanvasSnapshot();
        if (legacy.nodes.length || legacy.edges.length) {
          await createProject('原画布（自动迁移）', legacy);
          list = await fetchProjects();
        }
      }
      setProjects(list);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '项目读取失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  const visibleProjects = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    return [...projects]
      .filter((project) => !keyword || project.name.toLocaleLowerCase().includes(keyword))
      .sort((a, b) => {
        if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN');
        if (sort === 'created') return b.createdAt.localeCompare(a.createdAt);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [projects, query, sort]);

  const add = async () => {
    try {
      setBusyId('new');
      const project = await createProject(name.trim() || `新项目 ${projects.filter(project => project.isOwner !== false).length + 1}`);
      setName('');
      setProjects((current) => [project, ...current]);
      onOpen(project);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建失败');
    } finally {
      setBusyId('');
    }
  };

  const saveRename = async (project: ProjectInfo) => {
    const next = editingName.trim();
    if (!next || next === project.name) {
      setEditingId('');
      return;
    }
    try {
      setBusyId(project.id);
      const updated = await renameProject(project.id, next);
      setProjects((rows) => rows.map((row) => row.id === project.id ? updated : row));
      setEditingId('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重命名失败');
    } finally {
      setBusyId('');
    }
  };

  const duplicate = async (project: ProjectInfo) => {
    try {
      setBusyId(project.id);
      const source = await fetchProject(project.id);
      const copy = await createProject(`${project.name} · 副本`, source.snapshot);
      setProjects((rows) => [copy, ...rows]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '复制项目失败');
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="project-hub">
      <header className="project-hub-header">
        <div className="project-hub-intro">
          <button type="button" className="project-back" onClick={onBack}>← 返回视频工作台</button>
          <span className="project-eyebrow">PROJECT WORKSPACE</span>
          <h1>创作项目</h1>
          <p>每个项目拥有独立画布、节点和素材，修改后自动保存到本机。</p>
          <div className="project-stats">
            <span><strong>{projects.length}</strong> 个项目</span>
            <span><strong>{projects.reduce((total, item) => total + item.nodeCount, 0)}</strong> 个节点</span>
            <span>● 本机自动保存</span>
          </div>
        </div>
        <div className="project-create-card">
          <strong>开始一个新作品</strong>
          <span>创建后会直接进入一张空白无限画布</span>
          <div className="project-create">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void add(); }}
              placeholder="例如：敦煌短片第一集"
              maxLength={80}
            />
            <button type="button" className="btn" disabled={busyId === 'new'} onClick={() => void add()}>
              {busyId === 'new' ? '创建中…' : '＋ 新建项目'}
            </button>
          </div>
        </div>
      </header>

      {error && <div className="banner warn project-hub-error">{error}</div>}

      <div className="project-toolbar">
        <div>
          <strong>我的项目与团队共享</strong>
          <span>{visibleProjects.length === projects.length ? `共 ${projects.length} 个` : `找到 ${visibleProjects.length} 个`}</span>
        </div>
        <div className="project-toolbar-controls">
          <TaskCenter onLocateTask={onLocateTask} />
          <label className="project-search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索项目名称" /></label>
          <select value={sort} onChange={(event) => setSort(event.target.value as ProjectSort)} aria-label="项目排序">
            <option value="updated">最近更新</option>
            <option value="created">最近创建</option>
            <option value="name">按名称</option>
          </select>
          <button type="button" className="project-refresh" onClick={() => void refresh()}>刷新</button>
        </div>
      </div>

      {loading ? (
        <div className="project-empty">正在读取项目…</div>
      ) : projects.length === 0 ? (
        <div className="project-empty"><span className="project-empty-icon">∞</span><strong>还没有项目</strong><span>从右上角创建第一个作品，画布内容会自动保存。</span></div>
      ) : visibleProjects.length === 0 ? (
        <div className="project-empty"><strong>没有匹配的项目</strong><span>换个关键词，或清空搜索内容。</span><button type="button" className="btn ghost small" onClick={() => setQuery('')}>清空搜索</button></div>
      ) : (
        <div className="project-grid">
          {visibleProjects.map((project, projectIndex) => (
            <article className="project-card" key={project.id}>
              <button type="button" className="project-preview" onClick={() => onOpen(project)} aria-label={`打开项目：${project.name}`}>
                <span className="project-preview-badge">{projectIndex === 0 && sort === 'updated' && !query ? '最近编辑' : '无限画布'}</span>
                <span className="project-preview-map" aria-hidden="true">
                  {Array.from({ length: Math.min(Math.max(project.nodeCount, 1), 5) }).map((_, index) => <i key={index} />)}
                </span>
                <small>{project.nodeCount} 个节点</small>
              </button>
              <div className="project-card-body">
                {editingId === project.id ? (
                  <div className="project-inline-rename">
                    <input autoFocus value={editingName} maxLength={80} onChange={(event) => setEditingName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void saveRename(project); if (event.key === 'Escape') setEditingId(''); }} />
                    <button type="button" onClick={() => void saveRename(project)}>保存</button>
                    <button type="button" onClick={() => setEditingId('')}>取消</button>
                  </div>
                ) : <strong title={project.name}>{project.name}</strong>}
                <span>{project.ownerName || '我'} · {project.isOwner === false ? '团队共享 · 可编辑' : project.sharedWithTeam ? '已加入团队' : '私有'} · {formatTime(project.updatedAt)}</span>
                <div className="project-card-actions">
                  <button type="button" className="project-open" onClick={() => onOpen(project)}>{project.readOnly ? '查看画布' : '继续创作'}</button>
                  {project.isOwner !== false && <details className="project-card-menu">
                    <summary aria-label={`管理项目：${project.name}`}>•••</summary>
                    <div>
                      {project.canShare && <button type="button" disabled={busyId === project.id} onClick={async () => {
                        if (!project.sharedWithTeam && !window.confirm('加入团队后，队员可以查看和编辑此项目，并使用自己的额度生成。确定共享？')) return;
                        setBusyId(project.id);
                        try {
                          const updated = await setProjectShared(project.id, !project.sharedWithTeam);
                          setProjects(rows => rows.map(row => row.id === project.id ? updated : row));
                        } catch (reason) {
                          setError(reason instanceof Error ? reason.message : '项目共享设置失败');
                        } finally {
                          setBusyId('');
                        }
                      }}>{project.sharedWithTeam ? '移出团队' : '加入团队'}</button>}
                      <button type="button" aria-label={`重命名项目：${project.name}`} onClick={() => { setEditingId(project.id); setEditingName(project.name); }}>重命名</button>
                      <button type="button" aria-label={`复制项目：${project.name}`} disabled={busyId === project.id} onClick={() => void duplicate(project)}>复制项目</button>
                      <button
                        type="button"
                        className="danger"
                        aria-label={`删除项目：${project.name}`}
                        onClick={async () => {
                          if (!window.confirm(`删除项目“${project.name}”？该项目画布将从本机移除。`)) return;
                          await deleteProject(project.id);
                          setProjects((rows) => rows.filter((row) => row.id !== project.id));
                        }}
                      >
                        删除项目
                      </button>
                    </div>
                  </details>}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
