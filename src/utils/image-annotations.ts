export const ANNOTATION_COLORS = { red: '#ef4444', yellow: '#facc15', blue: '#3b82f6' } as const;
export type AnnotationColor = typeof ANNOTATION_COLORS[keyof typeof ANNOTATION_COLORS];
export interface AnnotationPoint { x: number; y: number }
export type ImageAnnotation =
  | { id: string; type: 'rectangle'; color: AnnotationColor; x: number; y: number; width: number; height: number; stroke: number }
  | { id: string; type: 'brush'; color: AnnotationColor; points: AnnotationPoint[]; stroke: number }
  | { id: string; type: 'text'; color: AnnotationColor; x: number; y: number; text: string; size: number };
export function annotationBounds(item: ImageAnnotation) {
  if (item.type === 'brush') {
    const xs = item.points.map(point => point.x), ys = item.points.map(point => point.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
  if (item.type === 'rectangle') return item;
  const lines = item.text.split('\n');
  return { x: item.x, y: item.y, width: Math.max(1, ...lines.map(line => [...line].reduce((sum, character) => sum + (character.charCodeAt(0) > 255 ? 1 : .65), 0))) * item.size, height: lines.length * item.size * 1.25 };
}
export function moveAnnotation(item: ImageAnnotation, dx: number, dy: number): ImageAnnotation {
  return item.type === 'brush' ? { ...item, points: item.points.map(point => ({ x: point.x + dx, y: point.y + dy })) } : { ...item, x: item.x + dx, y: item.y + dy };
}
export function rectangleBetween(start: AnnotationPoint, end: AnnotationPoint) {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
}
export function annotatedFileName(name: string) { return `${name.replace(/\.[^.]*$/, '').slice(0, 160) || '图片'}_标注.png`; }
/** Native browser rendering only, no AI/API request. Original dimensions stay unchanged. */
export function drawImageAnnotations(context: CanvasRenderingContext2D, annotations: ImageAnnotation[]) {
  for (const item of annotations) {
    context.save(); context.strokeStyle = item.color; context.fillStyle = item.color; context.lineJoin = 'round'; context.lineCap = 'round';
    if (item.type === 'rectangle') { context.lineWidth = item.stroke; context.strokeRect(item.x, item.y, item.width, item.height); }
    else if (item.type === 'brush' && item.points.length) {
      context.lineWidth = item.stroke; context.beginPath(); context.moveTo(item.points[0].x, item.points[0].y);
      for (const point of item.points.slice(1)) context.lineTo(point.x, point.y);
      if (item.points.length === 1) context.lineTo(item.points[0].x + .01, item.points[0].y);
      context.stroke();
    } else if (item.type === 'text') {
      context.font = `${item.size}px sans-serif`; context.textBaseline = 'top';
      item.text.split('\n').forEach((line, index) => context.fillText(line, item.x, item.y + index * item.size * 1.25));
    }
    context.restore();
  }
}
