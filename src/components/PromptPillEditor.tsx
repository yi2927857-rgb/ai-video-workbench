import { useCallback, useEffect, useLayoutEffect, useRef, type ClipboardEvent, type CompositionEvent, type FocusEvent, type KeyboardEvent } from 'react';
import { parsePromptRefSegments, type PromptSegmentKind } from '../utils/prompt-ref-segments';

export interface PromptRefCounts {
  images: number;
  audios: number;
  videos: number;
}

interface PromptPillEditorProps {
  value: string;
  counts: PromptRefCounts;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  onChange: (next: string) => void;
  onCursorActivity?: (value: string, cursor: number, caretRect: { left: number; top: number; height: number } | null) => void;
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onKeyUp?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onCompositionStateChange?: (composing: boolean) => void;
  pendingCaretRef?: React.MutableRefObject<{ value: string; caret: number } | null>;
}

/** Serialize the contenteditable DOM back into a plain prompt string. */
export function serializePromptEditor(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node, isRootChild: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent || '').replace(/\u200b/g, '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.refToken !== undefined) {
      out += el.dataset.refToken;
      return;
    }
    if (el.tagName === 'BR') {
      out += '\n';
      return;
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P';
    if (isBlock && isRootChild && out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    for (const child of el.childNodes) walk(child, false);
  };
  for (const child of root.childNodes) walk(child, true);
  return out;
}

/** Compute plain-text character offset of the current selection inside `root`. */
function getCaretOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.endContainer)) return 0;

  let offset = 0;
  let found = false;
  const walk = (node: Node, isRootChild: boolean) => {
    if (found) return;
    if (node === range.endContainer) {
      if (node.nodeType === Node.TEXT_NODE) {
        const slice = (node.textContent || '').slice(0, range.endOffset).replace(/\u200b/g, '');
        offset += slice.length;
      } else {
        for (let i = 0; i < range.endOffset && i < node.childNodes.length; i++) {
          countNode(node.childNodes[i], node === root);
        }
      }
      found = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || '').replace(/\u200b/g, '').length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.refToken !== undefined) {
      if (el.contains(range.endContainer)) {
        offset += range.endOffset > 0 ? el.dataset.refToken.length : 0;
        found = true;
        return;
      }
      offset += el.dataset.refToken.length;
      return;
    }
    if (el.tagName === 'BR') {
      offset += 1;
      return;
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P';
    if (isBlock && isRootChild && offset > 0) {
      offset += 1;
    }
    for (const child of el.childNodes) {
      walk(child, false);
      if (found) return;
    }
  };
  const countNode = (node: Node, isRootChild: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || '').replace(/\u200b/g, '').length;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.dataset.refToken !== undefined) offset += el.dataset.refToken.length;
      else if (el.tagName === 'BR') offset += 1;
      else {
        const isBlock = el.tagName === 'DIV' || el.tagName === 'P';
        if (isBlock && isRootChild && offset > 0) offset += 1;
        for (const child of el.childNodes) countNode(child, false);
      }
    }
  };
  for (const child of root.childNodes) {
    walk(child, true);
    if (found) break;
  }
  return offset;
}

/** Place caret at a plain-text character offset inside `root`. */
function setCaretOffset(root: HTMLElement, targetOffset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  let remaining = Math.max(0, targetOffset);
  const range = document.createRange();

  for (let i = 0; i < root.childNodes.length; i++) {
    const child = root.childNodes[i];
    if (child.nodeType === Node.TEXT_NODE) {
      const len = (child.textContent || '').length;
      if (remaining <= len) {
        range.setStart(child, remaining);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      remaining -= len;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      if (el.dataset.refToken !== undefined) {
        const len = el.dataset.refToken.length;
        if (remaining <= len) {
          range.setStartAfter(el);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
        remaining -= len;
      } else if (el.tagName === 'BR') {
        if (remaining === 0) {
          range.setStartBefore(el);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
        remaining -= 1;
        if (remaining === 0) {
          range.setStartAfter(el);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
      }
    }
  }
  range.selectNodeContents(root);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function pillClass(kind: PromptSegmentKind): string {
  return kind === 'valid-ref'
    ? 'prompt-ref-pill valid'
    : kind === 'removed-ref'
      ? 'prompt-ref-pill removed'
      : 'prompt-ref-pill invalid';
}

function renderNodesInto(root: HTMLElement, value: string, counts: PromptRefCounts) {
  const segments = parsePromptRefSegments(value, counts);
  const frag = document.createDocumentFragment();
  for (const seg of segments) {
    if (seg.kind === 'text') {
      const lines = seg.text.split('\n');
      lines.forEach((line, idx) => {
        if (line) frag.appendChild(document.createTextNode(line));
        if (idx < lines.length - 1) frag.appendChild(document.createElement('br'));
      });
    } else {
      const span = document.createElement('span');
      span.contentEditable = 'false';
      span.dataset.refToken = seg.text;
      span.className = pillClass(seg.kind);
      span.textContent = seg.text;
      frag.appendChild(span);
    }
  }
  root.replaceChildren(frag);
}

function shouldDeferRefConversion(value: string, offset: number): boolean {
  return /(?:@?(?:图片|音频|视频)\d+)$/.test(value.slice(0, offset));
}

function hasPlainRefText(root: HTMLElement): boolean {
  for (const child of root.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && /(?:@?(?:图片|音频|视频)\d+|【已移除(?:图片|音频|视频)\d+】)/.test(child.textContent || '')) {
      return true;
    }
  }
  return false;
}

function getCaretRectRelative(root: HTMLElement): { left: number; top: number; height: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0)) return null;
  return {
    left: rect.left - rootRect.left,
    top: rect.top - rootRect.top,
    height: rect.height || 18,
  };
}

export default function PromptPillEditor({
  value,
  counts,
  placeholder,
  className,
  ariaLabel,
  ariaExpanded,
  ariaControls,
  onChange,
  onCursorActivity,
  onBlur,
  onKeyDown,
  onKeyUp,
  onCompositionStateChange,
  pendingCaretRef,
}: PromptPillEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const lastDomValueRef = useRef<string | null>(null);
  const lastCountsKeyRef = useRef('');
  const countsKey = `${counts.images}:${counts.audios}:${counts.videos}`;

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || composingRef.current) return;
    const pending = pendingCaretRef?.current;
    const needsRebuild = lastDomValueRef.current !== value || lastCountsKeyRef.current !== countsKey;
    if (!needsRebuild && !(pending && pending.value === value)) return;

    const active = document.activeElement === el;
    const preservedOffset = pending?.value === value ? pending.caret : active ? getCaretOffset(el) : null;
    if (pending?.value === value && pendingCaretRef) pendingCaretRef.current = null;

    renderNodesInto(el, value, counts);
    lastDomValueRef.current = value;
    lastCountsKeyRef.current = countsKey;

    if (active || pending?.value === value) {
      el.focus({ preventScroll: true });
      if (preservedOffset !== null) setCaretOffset(el, preservedOffset);
    }
  }, [value, counts, countsKey, pendingCaretRef]);

  const emitCursor = useCallback((el: HTMLDivElement, currentVal: string) => {
    if (!onCursorActivity) return;
    onCursorActivity(currentVal, getCaretOffset(el), getCaretRectRelative(el));
  }, [onCursorActivity]);

  const handleInput = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const next = serializePromptEditor(el);
    lastDomValueRef.current = next;
    onChange(next);
    if (!composingRef.current) {
      const offset = getCaretOffset(el);
      if (hasPlainRefText(el) && !shouldDeferRefConversion(next, offset)) {
        renderNodesInto(el, next, counts);
        setCaretOffset(el, offset);
      }
      emitCursor(el, next);
    }
  }, [counts, emitCursor, onChange]);

  const handlePaste = useCallback((event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    document.execCommand('insertText', false, text);
  }, []);

  const handleCompositionStart = useCallback((_event: CompositionEvent<HTMLDivElement>) => {
    composingRef.current = true;
    onCompositionStateChange?.(true);
  }, [onCompositionStateChange]);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
    onCompositionStateChange?.(false);
    handleInput();
  }, [handleInput, onCompositionStateChange]);

  useEffect(() => () => {
    composingRef.current = false;
  }, []);

  return (
    <div
      ref={editorRef}
      role="textbox"
      aria-multiline="true"
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      contentEditable
      suppressContentEditableWarning
      data-placeholder={placeholder}
      className={className}
      onInput={handleInput}
      onPaste={handlePaste}
      onCompositionStart={handleCompositionStart}
      onCompositionEnd={handleCompositionEnd}
      onClick={(event) => {
        const el = event.currentTarget;
        emitCursor(el, serializePromptEditor(el));
      }}
      onBlur={(event) => {
        if (!composingRef.current) {
          const el = event.currentTarget;
          const next = serializePromptEditor(el);
          if (hasPlainRefText(el)) {
            renderNodesInto(el, next, counts);
            lastDomValueRef.current = next;
          }
        }
        onBlur?.(event);
      }}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        onKeyUp?.(event);
        if (!composingRef.current && ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
          const el = event.currentTarget;
          emitCursor(el, serializePromptEditor(el));
        }
      }}
    />
  );
}
