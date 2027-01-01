import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { FrameChoice, VideoCrop, VideoToolOutput, VideoToolSource } from '../../src/types/video-tools.ts';

const ROOT = path.resolve('data/video-tools');
export const VIDEO_TOOL_MAX_BYTES = 200 * 1024 * 1024;
const FORMATS = 'mov,matroska,webm,avi,mpegts';
interface StoredSource extends Omit<VideoToolSource, 'localUrl'> { extension: string; }
function ownerDir(owner: string) { return path.join(ROOT, createHash('sha256').update(owner).digest('hex')); }
function sourceDir(owner: string, id: string) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('视频素材编号无效');
  return path.join(ownerDir(owner), id);
}
async function run(program: string, args: string[], timeout = 180_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true });
    let text = '', failed = false;
    const timer = setTimeout(() => { failed = true; child.kill(); reject(new Error('本机视频处理超时，原片未改动')); }, timeout);
    child.stdout.on('data', chunk => { if (text.length < 2_000_000) text += chunk.toString(); });
    child.stderr.resume(); // Do not return local paths or container metadata as errors.
    child.on('error', () => { clearTimeout(timer); if (!failed) reject(new Error(`无法运行 ${program}，请检查本机 FFmpeg`)); });
    child.on('close', code => { clearTimeout(timer); if (failed) return; if (code === 0) resolve(text); else reject(new Error('视频处理未完成：文件格式或参数不支持，原片未改动')); });
  });
}
const ratio = (value?: string) => { const [a, b] = String(value || '0/1').split('/').map(Number); return Number.isFinite(a / b) ? a / b : 0; };
export { probe as probeVideoToolFile };
async function probe(file: string) {
  const result = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS, '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation:format=duration', '-of', 'json', file], 30000));
  const video = result.streams?.[0];
  let width = Number(video?.width), height = Number(video?.height);
  const duration = Number(result.format?.duration), fps = ratio(video?.avg_frame_rate) || ratio(video?.r_frame_rate);
  if (![width, height, duration, fps].every(Number.isFinite) || width < 2 || height < 2 || width * height > 4096 * 4096 || duration <= 0 || duration > 600 || fps <= 0 || fps > 240) throw new Error('当前支持最长10分钟、最大4096×4096且帧率可读取的视频');
  const rotation = Number(video.side_data_list?.[0]?.rotation || 0);
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  return { width, height, duration, fps, variableFrameRate: Math.abs(ratio(video.r_frame_rate) - fps) > 0.01 };
}
function read(owner: string, id: string): StoredSource | undefined {
  try { return JSON.parse(fs.readFileSync(path.join(sourceDir(owner, id), 'source.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new Error('视频处理素材记录不可读取，原文件未改动'); }
}
export function getVideoToolSource(owner: string, id: string): VideoToolSource | undefined {
  const item = read(owner, id);
  return item ? { id: item.id, taskId: item.taskId, label: item.label, width: item.width, height: item.height, duration: item.duration, fps: item.fps, variableFrameRate: item.variableFrameRate, localUrl: `/api/video-tools/sources/${id}/file` } : undefined;
}
export function videoToolSourceFile(owner: string, id: string): string {
  const item = read(owner, id); if (!item || !['mp4', 'webm', 'mkv', 'mov', 'avi', 'ts'].includes(item.extension)) throw new Error('视频素材不存在或不属于此账号');
  return path.join(sourceDir(owner, id), `source.${item.extension}`);
}
async function hashFile(file: string) {
  const hash = createHash('sha256'); for await (const chunk of fs.createReadStream(file)) hash.update(chunk); return hash.digest('hex');
}
let registering = 0, processing = 0;
export async function registerVideoToolSource(owner: string, file: string, label: string, taskId = ''): Promise<VideoToolSource> {
  if (registering >= 2) throw new Error('当前有较多素材准备请求，请稍后再试');
  registering++;
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile() || !stat.size || stat.size > VIDEO_TOOL_MAX_BYTES) throw new Error('视频为空或超过当前200MiB本机处理限制');
    const digest = await hashFile(file);
    const id = createHash('sha256').update(`${digest}:${taskId}`).digest('hex').slice(0, 24);
    if (read(owner, id)) return getVideoToolSource(owner, id)!;
    const meta = await probe(file);
    const extension = path.extname(file).slice(1).toLowerCase();
    if (!['mp4', 'webm', 'mkv', 'mov', 'avi', 'ts'].includes(extension)) throw new Error('不支持的视频容器');
    const folder = sourceDir(owner, id); await fsp.mkdir(folder, { recursive: true });
    const destination = path.join(folder, `source.${extension}`), temporary = `${destination}.${randomUUID()}.part`;
    try { await fsp.copyFile(file, temporary); if (await hashFile(temporary) !== digest) throw new Error('视频保存校验失败'); await fsp.rename(temporary, destination); }
    finally { await fsp.rm(temporary, { force: true }).catch(() => {}); }
    const record: StoredSource = { id, taskId: taskId || `import:${digest.slice(0, 24)}`, label: label.slice(0, 120) || '导入视频', extension, ...meta };
    const recordTemp = path.join(folder, `source-${randomUUID()}.tmp`);
    await fsp.writeFile(recordTemp, JSON.stringify(record)); await fsp.rename(recordTemp, path.join(folder, 'source.json'));
    return getVideoToolSource(owner, id)!;
  } finally { registering--; }
}
export function videoToolOutputFile(owner: string, sourceId: string, outputId: string) {
  if (!/^[a-f0-9]{32}$/.test(outputId)) throw new Error('处理结果编号无效');
  const folder = sourceDir(owner, sourceId);
  const meta = JSON.parse(fs.readFileSync(path.join(folder, `${outputId}.json`), 'utf8')) as VideoToolOutput;
  if (!['image/png', 'video/mp4', 'audio/mpeg'].includes(meta.mime)) throw new Error('处理结果格式无效');
  return { file: path.join(folder, `${outputId}.${meta.mime === 'image/png' ? 'png' : meta.mime === 'audio/mpeg' ? 'mp3' : 'mp4'}`), meta };
}
export function listVideoToolOutputs(owner: string, sourceId: string): VideoToolOutput[] {
  if (!getVideoToolSource(owner, sourceId)) return [];
  return fs.readdirSync(sourceDir(owner, sourceId)).filter(file => /^[a-f0-9]{32}\.json$/.test(file)).map(file => videoToolOutputFile(owner, sourceId, file.slice(0, -5)).meta);
}
function bounded(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error('视频处理参数超出范围');
  return value;
}
export async function processVideoTool(owner: string, sourceId: string, body: { kind?: unknown; frame?: unknown; time?: unknown; start?: unknown; end?: unknown; crop?: unknown }): Promise<VideoToolOutput> {
  const source = getVideoToolSource(owner, sourceId); if (!source) throw new Error('原视频不存在或不属于此账号');
  if (!['frame', 'clip', 'crop', 'audio'].includes(String(body.kind))) throw new Error('不支持的视频操作');
  if (processing >= 2) throw new Error('已有两个本机视频处理任务，请等待完成后再试');
  const kind = body.kind as VideoToolOutput['kind'];
  const id = randomUUID().replaceAll('-', ''), extension = kind === 'frame' ? 'png' : kind === 'audio' ? 'mp3' : 'mp4';
  const folder = sourceDir(owner, sourceId), output = path.join(folder, `${id}.${extension}`);
  let width = source.width, height = source.height, duration = source.duration;
  const prefix = ['-v', 'error', '-y', '-threads', '2', '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS];
  const input = videoToolSourceFile(owner, sourceId);
  const args: string[] = [...prefix];
  if (kind === 'frame' && body.frame === 'last') args.push('-sseof', '-1');
  args.push('-i', input);
  if (kind === 'frame') {
    const frame = (body.frame || 'current') as FrameChoice;
    if (!['first', 'last', 'current'].includes(frame)) throw new Error('请选择当前帧、首帧或尾帧');
    if (frame === 'current') args.push('-ss', String(Math.min(bounded(body.time, 0, source.duration), Math.max(0, source.duration - 1 / source.fps))));
    args.push('-map', '0:v:0', '-an');
    if (frame !== 'last') args.push('-frames:v', '1');
    // Writing each of the last second's frames to one filename leaves the actual
    // last decoded frame, without holding the whole video in a reverse filter.
    args.push('-fps_mode', 'passthrough', '-update', '1', '-c:v', 'png', '-threads', '2', output);
  } else if (kind === 'audio') {
    args.push('-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', output);
  } else {
    if (kind === 'clip') {
      const start = bounded(body.start, 0, source.duration), end = bounded(body.end, 0, source.duration);
      if (end - start < 0.1) throw new Error('截取片段至少0.1秒，结束时间应晚于开始时间');
      duration = end - start; args.push('-ss', String(start), '-t', String(duration));
    } else {
      const crop = body.crop as VideoCrop;
      if (!crop || typeof crop !== 'object') throw new Error('请选择裁剪区域');
      const x = bounded(crop.x, 0, 1), y = bounded(crop.y, 0, 1), w = bounded(crop.width, 0.01, 1), h = bounded(crop.height, 0.01, 1);
      if (x + w > 1.000001 || y + h > 1.000001) throw new Error('裁剪区域不能超出视频画面');
      width = Math.floor(source.width * w / 2) * 2; height = Math.floor(source.height * h / 2) * 2;
      if (width < 2 || height < 2) throw new Error('裁剪区域太小');
      args.push('-vf', `crop=${width}:${height}:${Math.floor(source.width * x / 2) * 2}:${Math.floor(source.height * y / 2) * 2}`);
    }
    args.push('-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', '2', '-c:a', 'aac', '-movflags', '+faststart', output);
  }
  processing++;
  try {
    if (kind === 'audio') {
      const audioInfo = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS, '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'json', input], 30000));
      if (!audioInfo.streams?.length) throw new Error('这个视频没有音轨，无法分离音频');
    }
    await run('ffmpeg', args);
    const size = (await fsp.stat(output)).size; if (!size || size > 500 * 1024 * 1024) throw new Error('输出文件为空或超过500MiB限制');
    if (kind === 'clip' || kind === 'crop') { const actual = await probe(output); width = actual.width; height = actual.height; duration = actual.duration; }
    const result: VideoToolOutput = { id, sourceId, kind, url: `/api/video-tools/outputs/${sourceId}/${id}/file`, mime: kind === 'frame' ? 'image/png' : kind === 'audio' ? 'audio/mpeg' : 'video/mp4', width, height, ...(kind !== 'frame' ? { duration } : {}) };
    await fsp.writeFile(path.join(folder, `${id}.json`), JSON.stringify(result));
    return result;
  } catch (error) { await fsp.rm(output, { force: true }).catch(() => {}); throw error; }
  finally { processing--; }
}
