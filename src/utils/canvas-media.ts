/** Canvas media lives in project-scoped files. Convert only when an upstream API needs bytes. */
export async function uploadCanvasAsset(projectId: string, file: File): Promise<string> {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Asset-Mime': file.type },
    body: file,
  });
  const body = await response.json().catch(() => ({})) as { url?: string; error?: string };
  if (!response.ok || !body.url) throw new Error(body.error || `素材上传失败（HTTP ${response.status}）`);
  return body.url;
}

export async function resolveCanvasMedia(value: string): Promise<string> {
  if (!value.startsWith('/api/')) return value;
  const response = await fetch(value);
  if (!response.ok) throw new Error(`素材文件不可读取（HTTP ${response.status}）`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('素材解码失败'));
    reader.readAsDataURL(blob);
  });
}
