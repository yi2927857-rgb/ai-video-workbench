import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ChangeEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { ReferenceAsset, VirtualPersonAsset } from '../types/video';
import { detectMentionAt, filterMentionAssets, insertAt, type MentionItem } from '../utils/mention';
import { useStableTextarea } from '../hooks/use-stable-textarea';

/** 暴露给父组件的句柄：供素材卡片把 @ 引用插入到 Prompt 当前光标位置 */
export interface PromptInputHandle {
  insertAtCursor: (text: string) => void;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  /** 当前有效参考图片（用于 @ 菜单缩略图与引用提示） */
  images: ReferenceAsset[];
  /** 当前有效参考音频（用于 @ 菜单与引用提示） */
  audios: ReferenceAsset[];
  /** AI 人物库（仅 Active 可插入 @人物N） */
  persons: VirtualPersonAsset[];
  onFocusModeOpen?: () => void;
}

const EXAMPLES = [
  '一只橘猫在窗台上晒太阳，午后柔光，电影感特写镜头',
  '城市夜景延时摄影，车流光轨，赛博朋克色调',
  '宇航员在火星表面行走，尘土飞扬，史诗级构图',
  '水墨风格的山水画卷徐徐展开，云雾缭绕',
];

const PromptInput = forwardRef<PromptInputHandle, Props>(function PromptInput(
  { value, onChange, images, audios, persons, onFocusModeOpen },
  ref,
) {
  const composingRef = useRef(false);
  const { ref: taRef, capture, queueSelection } = useStableTextarea(value, () => composingRef.current);
  // 最近一次已知光标位置（供素材卡片点击插入使用）
  const cursorRef = useRef(value.length);
  const [mention, setMention] = useState<{ start: number; query: string; selected: number } | null>(null);
  const [showTips, setShowTips] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    taRef.current?.focus({ preventScroll: true });
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || composingRef.current) return;
      if (event.key === 'Escape') { event.preventDefault(); setExpanded(false); }
      if (event.key === 'Tab') {
        const items = Array.from(editorRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, a[href]') || []).filter(item => item.getClientRects().length);
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', onKey); expandButtonRef.current?.focus({ preventScroll: true }); };
  }, [expanded, taRef]);

  const imageNames = images.map((a) => a.displayName);
  const audioNames = audios.map((a) => a.displayName);
  const personNames = persons.map((p) => p.displayName);
  const hasRefs = imageNames.length > 0 || audioNames.length > 0 || personNames.length > 0;

  // @ 菜单数据源：人物（Active 才可选）→ 图片 → 音频
  const mentionSource = useMemo<MentionItem[]>(() => {
    const list: MentionItem[] = [];
    for (const p of persons) {
      list.push({
        id: p.id,
        displayName: p.displayName,
        type: 'person',
        fileName: p.name,
        selectable: p.status === 'active' && !!p.assetId,
      });
    }
    // 显示文件名只为帮助辨认；真正插入提示词的仍是稳定的 @图片N。
    for (const a of images) {
      list.push({ id: a.id, displayName: a.displayName, type: 'image', fileName: a.fileName });
    }
    for (const a of audios) {
      list.push({ id: a.id, displayName: a.displayName, type: 'audio', fileName: a.fileName });
    }
    return list;
  }, [persons, images, audios]);

  /** 更新值并把光标放到指定位置（程序化插入后使用） */
  const setValueAndCursor = useCallback(
    (newValue: string, caret: number) => {
      const top = taRef.current?.scrollTop || 0;
      const left = taRef.current?.scrollLeft || 0;
      cursorRef.current = caret;
      queueSelection(newValue, caret, top, left);
      onChange(newValue);
    },
    [onChange, queueSelection],
  );

  // 暴露插入能力：把文本插到 Prompt 当前光标处（不依赖焦点，用最近一次记录的光标）
  useImperativeHandle(
    ref,
    () => ({
      insertAtCursor(text: string) {
        // 防御：光标越界时收敛到合法范围，避免 slice 错乱
        const pos = Math.min(Math.max(0, cursorRef.current), value.length);
        setValueAndCursor(insertAt(value, pos, pos, text), pos + text.length);
      },
    }),
    [value, setValueAndCursor],
  );

  const mentionItems = useMemo(
    () => (mention ? filterMentionAssets(mentionSource, mention.query) : []),
    [mention, mentionSource],
  );

  // 分组展示：人物 / 图片 / 音频
  const mentionGroups = useMemo(() => {
    const defs: Array<{ type: MentionItem['type']; label: string }> = [
      { type: 'person', label: '人物' },
      { type: 'image', label: '图片' },
      { type: 'audio', label: '音频' },
    ];
    return defs
      .map((d) => ({ ...d, items: mentionItems.filter((i) => i.type === d.type) }))
      .filter((g) => g.items.length > 0);
  }, [mentionItems]);

  const insertMention = useCallback(
    (item: MentionItem) => {
      if (!mention) return;
      if (item.selectable === false) return; // 未认证人物不可插入
      const text = `@${item.displayName}`;
      setMention(null);
      setValueAndCursor(insertAt(value, mention.start, cursorRef.current, text), mention.start + text.length);
    },
    [mention, value, setValueAndCursor],
  );

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target;
    capture(el);
    cursorRef.current = el.selectionStart;
    onChange(el.value);
    if (composingRef.current) return;
    const mq = detectMentionAt(el.value, el.selectionStart);
    setMention(mq ? { ...mq, selected: 0 } : null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || composingRef.current) return;
    if (mention && mentionItems.length > 0) {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          setMention((m) => m && { ...m, selected: (m.selected + 1) % Math.max(1, mentionItems.length) });
          return;
        case 'ArrowUp':
          e.preventDefault();
          setMention(
            (m) => m && { ...m, selected: (m.selected - 1 + mentionItems.length) % Math.max(1, mentionItems.length) },
          );
          return;
        case 'Enter':
        case 'Tab': {
          e.preventDefault();
          const item = mentionItems[Math.min(mention.selected, mentionItems.length - 1)];
          if (item) insertMention(item);
          return;
        }
        case 'Escape':
          e.preventDefault();
          setMention(null);
          return;
      }
    }
  };

  const selectedIndex = mention ? Math.min(mention.selected, mentionItems.length - 1) : -1;
  const hasAssets = persons.length > 0 || images.length > 0 || audios.length > 0;

  return (
    <div ref={editorRef} className={`field prompt-editor${expanded ? ' is-expanded' : ''}`} role={expanded ? 'dialog' : undefined} aria-modal={expanded ? true : undefined} aria-label={expanded ? '专注编辑提示词' : undefined}>
      {expanded && createPortal(<div className="prompt-focus-backdrop" aria-hidden="true" onClick={() => setExpanded(false)} />, document.body)}
      <div className="field-head">
        <label>提示词 Prompt</label>
        <div className="prompt-editor-tools"><span className="char-count">{value.length.toLocaleString()} 字符</span><button ref={expandButtonRef} type="button" className="prompt-focus-toggle" aria-expanded={expanded} onClick={() => { if (!expanded) onFocusModeOpen?.(); setExpanded(!expanded); }}>{expanded ? '完成编辑 ↙' : '展开编辑 ↗'}</button></div>
      </div>
      <div className="prompt-wrap">
        <textarea
          ref={taRef}
          value={value}
          rows={5}
          aria-label="视频提示词"
          placeholder="输入 @ 可引用人物（@人物1）与素材（@图片1 / @音频1），例如：@人物1 拿着 @图片1 中的产品走向镜头…（无字数上限）"
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => { composingRef.current = true; setMention(null); }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onSelect={(e) => {
            cursorRef.current = (e.target as HTMLTextAreaElement).selectionStart;
            capture(e.currentTarget);
          }}
          onScroll={(e) => capture(e.currentTarget)}
          onBlur={() => setMention(null)}
        />
        {mention && (
          <div className="mention-menu" role="listbox">
            {mentionItems.length === 0 ? (
              <div className="mention-empty">
                {hasAssets
                  ? '无匹配素材'
                  : '暂无可引用素材（可先在 AI 人物库添加人物，或在「图生视频 / 全能参考」上传图片、音频）'}
              </div>
            ) : (
              mentionGroups.map((g) => (
                <div key={g.type} className="mention-group">
                  <div className="mention-group-label">{g.label}</div>
                  {g.items.map((item) => {
                    const idx = mentionItems.indexOf(item);
                    const disabled = item.selectable === false;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={idx === selectedIndex}
                        className={`mention-item${idx === selectedIndex ? ' active' : ''}${disabled ? ' disabled' : ''}`}
                        disabled={disabled}
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => insertMention(item)}
                      >
                        {item.type === 'image' ? (
                          <span className="mention-thumb placeholder" />
                        ) : item.type === 'person' ? (
                          <span className="mention-person-icon">🧑</span>
                        ) : (
                          <span className="mention-audio-icon">♪</span>
                        )}
                        <span className="mention-name">{item.displayName}</span>
                        <span className="mention-file">
                          {item.type === 'person'
                            ? `${item.fileName ?? ''}${disabled ? ' · 未认证' : ' · ✓ 已认证'}`
                          : item.fileName ?? ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        )}
      </div>
      {expanded && <p className="prompt-focus-note">专注编辑 · 输入自动同步到当前草稿 · @ 引用素材 · Esc 返回设置（不会提交生成）</p>}
      {hasRefs && (
        <div className="ref-hint">
          {personNames.length > 0 && (
            <div className="ref-hint-names">
              <span>可引用 AI 人物：</span>
              {personNames.map((n) => (
                <code key={n}>{n}</code>
              ))}
            </div>
          )}
          {imageNames.length > 0 && (
            <div className="ref-hint-names">
              <span>可在提示词中引用图片：</span>
              {images.map((image) => (
                <code key={image.id} title={image.fileName}>
                  {image.displayName} · {image.fileName}
                </code>
              ))}
            </div>
          )}
          {audioNames.length > 0 && (
            <div className="ref-hint-names">
              <span>可使用音频：</span>
              {audioNames.map((n) => (
                <code key={n}>{n}</code>
              ))}
            </div>
          )}
          <div className="ref-hint-example">
            输入 @ 可弹出素材菜单快速插入；例：“{personNames[0] || '@人物1'} 拿着 {imageNames[0] || '@图片1'} 中的产品，镜头节奏参考 {audioNames[0] || '@音频1'}。”
          </div>
        </div>
      )}
      <div className="example-chips">
        {EXAMPLES.map((ex) => (
          <button key={ex} type="button" onClick={() => onChange(ex)}>
            {ex.length > 14 ? `${ex.slice(0, 14)}…` : ex}
          </button>
        ))}
      </div>
      <button type="button" className="link-btn" onClick={() => setShowTips((s) => !s)}>
        提示词技巧 {showTips ? '▲' : '▼'}
      </button>
      {showTips && (
        <ul className="tips">
          <li>输入 @ 弹出素材菜单：↑↓ 选择、Enter/Tab 插入、Esc 关闭；也可点击素材卡片上的 @ 按钮</li>
          <li>参考素材按编号引用（图片1 / 音频1），并说明「参考它的什么」：造型、动作、节奏、音色…</li>
          <li>补充镜头语言：推 / 拉 / 摇 / 移 / 固定镜头</li>
          <li>若开启原生音频，可描述期望的环境音或配乐情绪</li>
        </ul>
      )}
    </div>
  );
});

export default PromptInput;
