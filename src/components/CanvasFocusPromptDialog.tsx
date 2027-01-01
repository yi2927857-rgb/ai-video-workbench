import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PromptPillEditor, { type PromptRefCounts } from './PromptPillEditor';

export interface FocusPromptChip {
  token: string;
  label: string;
  kind: 'image' | 'audio' | 'video';
  thumb?: string;
}

interface CanvasFocusPromptDialogProps {
  nodeTitle: string;
  value: string;
  counts: PromptRefCounts;
  chips: FocusPromptChip[];
  onChange: (next: string) => void;
  onClose: () => void;
}

export default function CanvasFocusPromptDialog({
  nodeTitle,
  value,
  counts,
  chips,
  onChange,
  onClose,
}: CanvasFocusPromptDialogProps) {
  const pendingCaretRef = useRef<{ value: string; caret: number } | null>(null);
  const lastCursorRef = useRef<number>(value.length);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const insertToken = (token: string) => {
    const pos = Math.max(0, Math.min(lastCursorRef.current, value.length));
    const needLeadingSpace = pos > 0 && !/[\s\n]/.test(value[pos - 1] || '');
    const inserted = `${needLeadingSpace ? ' ' : ''}${token} `;
    const next = value.slice(0, pos) + inserted + value.slice(pos);
    const nextCaret = pos + inserted.length;
    lastCursorRef.current = nextCaret;
    pendingCaretRef.current = { value: next, caret: nextCaret };
    onChange(next);
  };

  const copyPrompt = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch { /* ignore */ }
  };

  return createPortal(
    <div
      className="canvas-focus-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`大屏编辑提示词：${nodeTitle}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="canvas-focus-modal">
        <div className="canvas-focus-modal-head">
          <div>
            <strong>⤢ 大屏专注编辑 · {nodeTitle}</strong>
            <span>{value.length} 字 · 点击上方已关联素材即可在光标处插入高亮引用胶囊（Esc 关闭并自动保存）</span>
          </div>
          <div className="canvas-focus-modal-actions">
            <button type="button" className="canvas-top-utility" disabled={!value} onClick={() => void copyPrompt()}>
              {copied ? '✓ 已复制' : '复制全文'}
            </button>
            <button type="button" className="btn small" onClick={onClose}>完成（Esc）</button>
          </div>
        </div>

        {chips.length > 0 && (
          <div className="canvas-focus-chip-bar">
            <span className="canvas-focus-chip-title">点按插入已关联素材：</span>
            {chips.map((chip) => (
              <button
                key={chip.token}
                type="button"
                className={`canvas-focus-chip ${chip.kind}`}
                title={`点击插入 ${chip.token}（${chip.label}）`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertToken(chip.token)}
              >
                {chip.thumb && <img src={chip.thumb} alt="" />}
                <strong>{chip.token}</strong>
                <span>{chip.label}</span>
              </button>
            ))}
          </div>
        )}

        <PromptPillEditor
          value={value}
          counts={counts}
          className="canvas-pill-editor canvas-focus-pill-editor"
          placeholder="在这里宽屏编写完整分镜脚本、镜头运动、人物台词与音效描述…"
          ariaLabel={`大屏提示词：${nodeTitle}`}
          pendingCaretRef={pendingCaretRef}
          onChange={(next) => onChange(next)}
          onCursorActivity={(_val, cursor) => {
            lastCursorRef.current = cursor;
          }}
        />
      </div>
    </div>,
    document.body,
  );
}
