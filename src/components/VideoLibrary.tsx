import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { useEffect, useMemo, useState } from 'react';
import { deleteArchivedImage, deleteArchivedVideo, fetchArchivedImages, fetchArchivedVideos, retryArchivedImage, retryArchivedVideo, type ArchivedImage, type ArchivedVideo } from '../services/media-api';
import { fetchImageHistory, fetchImageTask } from '../services/image-api';
import type { ImageTaskInfo } from '../types/image';
import VideoEnhancement from './VideoEnhancement';
import VideoActions from './VideoActions';

function archiveStatus(video: ArchivedVideo) {
  if (video.status === 'ready') return '已保存在本机';
  if (video.status === 'saving' || video.status === 'pending') return '正在自动保存';
  return '保存失败';
}

export default function VideoLibrary({ onClose }: { onClose: () => void }) {
  const member = useMemberPrice();
  const [videos, setVideos] = useState<ArchivedVideo[]>([]);
  const [images, setImages] = useState<ArchivedImage[]>([]);
  const [imageTasks, setImageTasks] = useState<ImageTaskInfo[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'video' | 'image' | 'enhancement'>('video');

  const load = async () => {
    try {
      const [nextVideos, nextImages, nextImageTasks] = await Promise.all([fetchArchivedVideos(), fetchArchivedImages(), fetchImageHistory()]);
      setVideos(nextVideos);
      setImages(nextImages);
      setImageTasks(nextImageTasks);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const visibleVideos = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    if (!keyword) return videos;
    return videos.filter((video) => [video.modelLabel, video.prompt, video.projectName, video.taskId]
      .some((value) => value?.toLocaleLowerCase().includes(keyword)));
  }, [query, videos]);
  const visibleImages = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    if (!keyword) return images;
    return images.filter((image) => [image.modelLabel, image.prompt, image.projectName, image.taskId]
      .some((value) => value?.toLocaleLowerCase().includes(keyword)));
  }, [query, images]);

  return (
    <>
      <button type="button" className="workspace-drawer-backdrop" aria-label="关闭本地视频库" onClick={onClose} />
      <aside className="workspace-drawer video-library-drawer" aria-label="本地视频库">
        <div className="workspace-drawer-head">
          <div>
            <span className="drawer-eyebrow">LOCAL ARCHIVE</span>
            <h2>本地成片库</h2>
            <p>成功生成的图片和视频会自动保存，不依赖上游临时链接。</p>
          </div>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="关闭">×</button>
        </div>

        <div className="workspace-drawer-tools">
          <span>{loading ? '正在读取…' : tab === 'enhancement' ? '独立增强任务，不计入视频生成数量' : (tab === 'video' ? videos.length : images.length) + ' 个本地备份'}</span>
          <div className="archive-tabs" role="tablist" aria-label="成片类型">
            <button type="button" role="tab" aria-selected={tab === 'video'} className={tab === 'video' ? 'active' : ''} onClick={() => setTab('video')}>视频 {videos.length}</button>
            <button type="button" role="tab" aria-selected={tab === 'image'} className={tab === 'image' ? 'active' : ''} onClick={() => setTab('image')}>图片 {images.length}</button>
            <button type="button" role="tab" aria-selected={tab === 'enhancement'} className={tab === 'enhancement' ? 'active' : ''} onClick={() => setTab('enhancement')}>视频增强</button>
          </div>
          <label className="archive-search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型、提示词、项目或任务 ID" /></label>
          <button type="button" className="btn ghost small" onClick={() => void load()}>刷新</button>
        </div>

        <div className="workspace-drawer-body">
          {error && <div className="form-error">{error}</div>}
          {tab === 'enhancement' && <VideoEnhancement videos={videos} />}
          <div className="archive-grid">
            {tab === 'video' && <>
            {!loading && videos.length === 0 && (
              <div className="drawer-empty">
                <span>▣</span>
                <strong>还没有本地视频</strong>
                <p>新视频生成成功后会自动出现在这里。</p>
              </div>
            )}
            {!loading && videos.length > 0 && visibleVideos.length === 0 && (
              <div className="drawer-empty"><span>⌕</span><strong>没有匹配的视频</strong><p>换个模型、提示词或项目名称试试。</p></div>
            )}
            {visibleVideos.map((video) => (
              <article key={video.id} className="archive-card" data-video-surface>
                <div className="archive-card-top">
                  <div className={'archive-state ' + video.status}>{archiveStatus(video)}</div>
                  <time>{new Date(video.createdAt).toLocaleString('zh-CN')}</time>
                </div>
                {video.localUrl && <video className="archive-preview" src={video.localUrl} poster={video.coverUrl} preload="metadata" controls />}
                <div className="archive-card-title">
                  <strong>{video.modelLabel || '历史视频'}</strong>
                  {video.projectName && <span>{video.projectName}</span>}
                </div>
                <p className="archive-prompt">{video.prompt || '原提示词未保存'}</p>
                <div className="archive-meta">
                  {video.durationSeconds && <span>{video.durationSeconds}s</span>}
                  {video.ratio && <span>{video.ratio}</span>}
                  {video.resolution && <span>{video.resolution.toUpperCase()}</span>}
                  <span>{video.size ? (video.size / 1024 / 1024).toFixed(1) + ' MB' : '等待写入文件'}</span>
                  {(video.actualPoints ?? video.estimatedPoints) !== undefined && <span>{memberPriceText(`¥${(video.actualPoints ?? video.estimatedPoints)?.toFixed(4)}`, member)}</span>}
                </div>
                <small className="archive-task-id" title={video.taskId}>{video.taskId}</small>
                {video.error && <small>{video.error}</small>}
                <div className="archive-card-actions">
                  {video.status === 'ready' && <VideoActions archiveId={video.id} taskId={video.taskId} videoUrl={video.localUrl} label={video.modelLabel} />}
                  {video.localUrl && <a className="btn small" href={video.localUrl} target="_blank" rel="noreferrer">播放 / 下载</a>}
                  {video.status === 'failed' && <button type="button" className="btn ghost small" onClick={async () => { await retryArchivedVideo(video.id); await load(); }}>重试保存</button>}
                  <button
                    type="button"
                    className="btn ghost small danger"
                    onClick={async () => {
                      if (!window.confirm('删除这个本地备份？上游链接可能随后过期。')) return;
                      await deleteArchivedVideo(video.id);
                      setVideos((rows) => rows.filter((row) => row.id !== video.id));
                    }}
                  >
                    删除备份
                  </button>
                </div>
              </article>
            ))}
            </>}
            {tab === 'image' && <>
              {imageTasks.filter((task) => task.status !== 'succeeded' || task.archiveStatus === 'failed').length > 0 && (
                <section className="image-task-list" aria-label="生图任务状态">
                  <h3>任务状态</h3>
                  {imageTasks.filter((task) => task.status !== 'succeeded' || task.archiveStatus === 'failed').map((task) => (
                    <article key={task.id} className="image-task-row">
                      <div>
                        <strong>{task.status === 'failed' || task.status === 'cancelled' ? '生成失败' : task.status === 'unknown' ? '状态待确认' : task.status === 'succeeded' ? '图片已生成，保存失败' : '生成中'}</strong>
                        <span>{task.modelLabel || '生图任务'} · {task.prompt || '原提示词未保存'}</span>
                        <small>{task.createdAt ? new Date(task.createdAt).toLocaleString('zh-CN') : ''} · {task.id}</small>
                        {task.error?.message && <small className="form-error">{task.error.message}</small>}
                      </div>
                      <button type="button" className="btn ghost small" onClick={async () => { await fetchImageTask(task.id); await load(); }}>刷新状态</button>
                    </article>
                  ))}
                </section>
              )}
              {!loading && images.length === 0 && <div className="drawer-empty"><span>▧</span><strong>还没有本地图片</strong><p>新图片生成成功后会自动出现在这里。</p></div>}
              {!loading && images.length > 0 && visibleImages.length === 0 && <div className="drawer-empty"><span>⌕</span><strong>没有匹配的图片</strong><p>换个模型、提示词或项目名称试试。</p></div>}
              {visibleImages.map((image) => (
                <article key={image.id} className="archive-card">
                  <div className="archive-card-top">
                    <div className={'archive-state ' + image.status}>{image.status === 'ready' ? '已保存在本机' : image.status === 'failed' ? '保存失败' : '正在自动保存'}</div>
                    <time>{new Date(image.createdAt).toLocaleString('zh-CN')}</time>
                  </div>
                  {image.localUrl && <img className="archive-preview" src={image.localUrl} alt={image.prompt || '生成图片'} loading="lazy" />}
                  <div className="archive-card-title"><strong>{image.modelLabel || '历史图片'}</strong>{image.projectName && <span>{image.projectName}</span>}</div>
                  <p className="archive-prompt">{image.prompt || '原提示词未保存'}</p>
                  <div className="archive-meta">
                    {image.ratio && <span>{image.ratio}</span>}{image.resolution && <span>{image.resolution.toUpperCase()}</span>}
                    <span>{image.size ? (image.size / 1024 / 1024).toFixed(1) + ' MB' : '等待写入文件'}</span>
                    {image.estimatedPoints !== undefined && <span>约 {memberPriceText(`¥${image.estimatedPoints.toFixed(4)}`, member)}</span>}
                  </div>
                  <small className="archive-task-id" title={image.taskId}>{image.taskId}</small>
                  {image.error && <small>{image.error}</small>}
                  <div className="archive-card-actions">
                    {image.localUrl && <a className="btn small" href={image.localUrl} target="_blank" rel="noreferrer" download>打开 / 下载</a>}
                    {image.status === 'failed' && <button type="button" className="btn ghost small" onClick={async () => { await retryArchivedImage(image.id); await load(); }}>重试保存</button>}
                    <button type="button" className="btn ghost small danger" onClick={async () => {
                      if (!window.confirm('删除这个本地图片备份？')) return;
                      await deleteArchivedImage(image.id);
                      setImages((rows) => rows.filter((row) => row.id !== image.id));
                    }}>删除备份</button>
                  </div>
                </article>
              ))}
            </>}
          </div>
        </div>
      </aside>
    </>
  );
}
