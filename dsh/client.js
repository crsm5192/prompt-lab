/* 由 dsh/build-client.mjs 生成，请勿手改；修改 dsh/ui/*.js 后重新运行 node dsh/build-client.mjs */
window.__ModuleLoader__.load({
  id: "prompt-lab-dsh",
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    let hostCtx = null;

/* ---- ../../web/public/layout-canvas.js ---- */
// Shared by the Web page and the DSH client factory. No DOM, storage or image decoding.
const PLCanvas = (() => {
  const presets = [[1024, 1024], [1024, 1536], [1536, 1024], [864, 1536], [1536, 864]]
  const fits = ['contain', 'recompose', 'stretch']
  const positive = n => Number.isSafeInteger(n) && n > 0
  const valid = n => positive(n) && n % 16 === 0
  const nearest = n => Math.max(16, Math.round(n / 16) * 16)
  const pixels = s => /^\d+$/.test(s) && positive(Number(s)) ? Number(s) : 0
  const raw = n => typeof n === 'string' || typeof n === 'number' ? String(n) : ''

  function originalSize(meta) {
    const pair = [meta?.originalWidth, meta?.originalHeight]
    return pair.every(positive) ? pair : [meta?.imageWidth, meta?.imageHeight]
  }

  function defaults(kind, saved) {
    const reverse = kind === 'reverse'
    const mode = saved?.mode === 'custom' ? 'custom' : reverse ? 'original' : 'auto'
    return {
      kind: reverse ? 'reverse' : 'gen', mode,
      width: raw(saved?.width), height: raw(saved?.height),
      locked: typeof saved?.locked === 'boolean' ? saved.locked : reverse,
      ratio: Number.isFinite(saved?.ratio) && saved.ratio > 0 ? saved.ratio : 0,
      fit: fits.includes(saved?.fit) ? saved.fit : 'contain',
    }
  }

  function describe(w, h, en) {
    let a = w, b = h
    while (b) [a, b] = [b, a % b]
    const direction = w === h ? (en ? 'Square' : '方图')
      : w > h ? (en ? 'Landscape' : '横图') : (en ? 'Portrait' : '竖图')
    return `${w / a}:${h / a} · ${direction} · ${(w * h / 1e6).toFixed(2)} MP`
  }

  function info(s, meta, en = false) {
    const [ow, oh] = originalSize(meta)
    const original = positive(ow) && positive(oh)
    const custom = s.mode === 'custom'
    const followOriginal = s.mode === 'original' && original
    const width = custom ? s.width : followOriginal ? String(nearest(ow)) : ''
    const height = custom ? s.height : followOriginal ? String(nearest(oh)) : ''
    const w = pixels(width), h = pixels(height)
    const automatic = !custom && !followOriginal
    const badWidth = !automatic && !valid(w), badHeight = !automatic && !valid(h)
    const error = badWidth && badHeight ? (en ? 'Enter width and height as positive multiples of 16.' : '请填写宽高，且均为 16 的正整数倍。')
      : badWidth ? (en ? 'Width must be a positive multiple of 16.' : '宽度须为 16 的正整数倍。')
      : badHeight ? (en ? 'Height must be a positive multiple of 16.' : '高度须为 16 的正整数倍。') : ''
    const different = s.kind === 'reverse' && custom && !error && (!original || w * oh !== h * ow)
    const fit = different ? s.fit : 'contain'
    const suggestion = error && w && h && [nearest(w), nearest(h)].every(valid) ? [nearest(w), nearest(h)] : null
    const canvas = automatic || error ? null : { width: w, height: h, fit }
    const key = automatic ? 'auto' : error ? 'invalid' : `${w}x${h}:${fit}`
    const summary = canvas ? describe(w, h, en) : ''
    const notice = followOriginal && canvas && (w !== ow || h !== oh)
      ? (en ? `Original ${ow}×${oh} aligned to the nearest multiples of 16: ${w}×${h}.`
        : `原图 ${ow}×${oh} 已对齐至最近的 16 倍数：${w}×${h}。`) : ''
    return { width, height, summary, notice, error, suggestion, different, canvas, key }
  }

  function edit(settings, action, value, meta) {
    const s = defaults(settings.kind, settings)
    const current = info(s, meta)
    if (action === 'mode' && value !== 'custom') return defaults(s.kind, { ...s, mode: value, fit: 'contain' })
    if (action === 'locked') {
      s.locked = !!value
      s.ratio = s.locked && pixels(current.height) ? pixels(current.width) / pixels(current.height) : 0
      return s
    }
    if (action === 'fit') return defaults(s.kind, { ...s, fit: value })
    if (s.mode !== 'custom') {
      s.mode = 'custom'
      s.width = current.width || s.width || '1024'
      s.height = current.height || s.height || '1536'
      const original = originalSize(meta)
      s.ratio = settings.mode === 'original' && original.every(positive) ? original[0] / original[1] : 0
    }
    // Keep a stable ratio while a field is cleared and retyped digit by digit.
    if (!s.ratio && pixels(s.height)) s.ratio = pixels(s.width) / pixels(s.height)
    if (action === 'width' || action === 'height') {
      s[action] = raw(value).trim()
      const n = pixels(s[action])
      if (s.locked && s.ratio && n) {
        if (action === 'width') s.height = String(nearest(n / s.ratio))
        else s.width = String(nearest(n * s.ratio))
      }
    } else if (action === 'swap') {
      ;[s.width, s.height] = [s.height, s.width]
      s.ratio = s.ratio ? 1 / s.ratio : 0
    } else if (action === 'preset' || action === 'align') {
      const pair = action === 'align' ? current.suggestion : value
      if (Array.isArray(pair) && pair.length === 2 && pair.every(valid)) {
        s.width = String(pair[0])
        s.height = String(pair[1])
        if (action === 'preset' || !s.locked || !s.ratio) s.ratio = pair[0] / pair[1]
      }
    }
    return s
  }

  // 只关联实际带入的结果与当前几何；替换输入后不借用上次画布或生成/反推的设置。
  function iteration(text, result, previous) {
    if (typeof text !== 'string' || !text.trimStart().startsWith('{')) return null
    let data
    try { data = JSON.parse(text) } catch { return null }
    if (!data?.summary || !Array.isArray(data.items) || !data.items.length) return null
    const key = JSON.stringify([data.bbox_coord_space, data.bbox_format, data.width, data.height,
      data.items.map(item => [item?.label, item?.bbox])])
    const source = typeof result?.positive === 'string' && text.trim() === result.positive.trim() ? result : null
    const width = data.width ?? source?.layout?.width
    const height = data.height ?? source?.layout?.height
    const size = valid(width) && valid(height) ? `${width}x${height}`
      : /^\d+\s*[x×]\s*\d+$/i.test(source?.params?.size) ? source.params.size
        : previous?.key === key ? previous.size : ''
    return { key, size, count: data.items.length }
  }

  // 编辑途中 JSON 可能短暂无效。保留上次有效的几何与选择，但只对当前有效输入提交锁。
  function iterationEdit(text, result, previous, locked, reset = false) {
    const layout = iteration(text, result, reset ? null : previous)
    const changed = layout && layout.key !== previous?.key
    return { layout, remembered: reset ? layout : layout || previous, locked: reset || !!changed || locked !== false }
  }

  function iterationOptions(layout, locked) {
    if (!layout) return {}
    if (locked === false) return { lockLayout: false }
    return { lockLayout: true, ...(layout.size ? { params: { size: layout.size } } : {}) }
  }

  // Derive all boxes from the *returned* target, never from the editable form.
  function preview(result, en = false, currentImage = null) {
    const layout = result?.layout
    if (!layout || !valid(layout.width) || !valid(layout.height) || result.validation?.valid === false) return null
    const { width, height } = layout
    let data
    try { data = JSON.parse(result.positive) } catch { return null }
    if (data?.bbox_coord_space !== 'abs_centralized' || data.bbox_format !== 'yxyx'
        || !Array.isArray(data.items) || !data.items.length || !data.summary?.caption) return null
    const boxes = []
    for (const item of data.items) {
      if (!Array.isArray(item?.bbox) || item.bbox.length !== 4 || !item.bbox.every(Number.isSafeInteger)) return null
      const [y1, x1, y2, x2] = item.bbox
      if (x1 >= x2 || y1 >= y2 || x1 < -width / 2 || y1 < -height / 2 || x2 > width / 2 || y2 > height / 2) return null
      boxes.push({ left: (x1 + width / 2) * 100 / width, top: (y1 + height / 2) * 100 / height,
        width: (x2 - x1) * 100 / width, height: (y2 - y1) * 100 / height,
        label: String(item.label || ''), caption: String(item.caption || '') })
    }
    const image = result.layoutPreview
    const fit = layout.fit || image?.fit || 'contain'
    const hasImageSize = positive(image?.sourceWidth) && positive(image?.sourceHeight)
    const sw = hasImageSize ? image.sourceWidth : layout.sourceWidth
    const sh = hasImageSize ? image.sourceHeight : layout.sourceHeight
    const key = layout.key || result.layoutKey
    let overlay = null
    // The response may arrive after another image or target was selected, even at the same size.
    if (currentImage?.id && currentImage.id === image?.imageId && currentImage.dataUrl
        && key && key === image.key && key === currentImage.key && positive(sw) && positive(sh)
        && fit !== 'recompose' && image.fit !== 'recompose') {
      const k = Math.min(width / sw, height / sh)
      const w = fit === 'stretch' ? 100 : Math.min(100, sw * k / width * 100)
      const h = fit === 'stretch' ? 100 : Math.min(100, sh * k / height * 100)
      overlay = { left: (100 - w) / 2, top: (100 - h) / 2, width: w, height: h }
    }
    return { width, height, summary: describe(width, height, en), boxes, overlay,
      full: JSON.stringify({ ...data, width, height }, null, 2) }
  }

  return Object.freeze({ presets, defaults, edit, info, preview, iteration, iterationEdit, iterationOptions })
})()

/* ---- app.js ---- */
/**
 * DSH 会话工作台外壳：通信、草稿保持、进度/取消、主题与中英切换。
 * 纯 JS（无 JSX / import / export），由 dsh/build-client.mjs 与其余 ui 源拼入同一闭包。
 */

const PROMPT_LAB_CSS = `
.pl-root {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1));
  padding: 16px 20px 36px;
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
  isolation: isolate;
  max-width: 1480px;
  margin: 0 auto;
}
.pl-root *, .pl-root *::before, .pl-root *::after { box-sizing: border-box; }
.pl-root button { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 6px 11px; cursor: pointer; line-height: 1.3; }
.pl-root button:hover:not(:disabled) { background: var(--dsw-alias-bg-overlay); }
.pl-root button:focus-visible, .pl-root input:focus-visible, .pl-root select:focus-visible, .pl-root textarea:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.pl-root button:disabled { opacity: 0.5; cursor: not-allowed; }
.pl-root button.pl-primary { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); border-color: var(--dsw-alias-brand-primary); font-weight: 600; }
.pl-root button.pl-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-bg-layer-1)); }
.pl-root button.pl-small { padding: 3px 8px; font-size: 12px; }
.pl-root button.pl-collapse-head { width: 100%; display: flex; align-items: center; gap: 8px; background: transparent; border: 0; padding: 0; text-align: left; color: var(--dsw-alias-label-primary); }
.pl-root button.pl-collapse-head:hover { background: transparent; }
.pl-root input[type="text"], .pl-root input[type="password"], .pl-root input[type="number"], .pl-root select, .pl-root textarea {
  font: inherit;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 7px 9px;
  min-width: 0;
}
.pl-root input:focus, .pl-root select:focus, .pl-root textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.pl-root textarea { resize: vertical; }
.pl-root input[type="checkbox"] { accent-color: var(--dsw-alias-brand-primary); width: 15px; height: 15px; }
.pl-root .pl-bbox-line { display: flex; align-items: center; gap: 8px; min-height: 30px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.pl-bbox-line > span:first-child { flex: 1; }
.pl-bbox-line > span:last-child { font-size: 12px; min-width: 2em; color: var(--dsw-alias-label-secondary); }
.pl-root input.pl-switch[role="switch"] { appearance: none; display: flex; flex: none; align-items: center; width: 36px; height: 20px; border-radius: 12px; margin: 0; padding: 2px; border: 1px solid var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-overlay); cursor: pointer; }
.pl-root input.pl-switch::before { content: ''; width: 14px; height: 14px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
.pl-root input.pl-switch:checked { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.pl-root input.pl-switch:checked::before { transform: translateX(16px); background: var(--dsw-alias-bg-layer-1); }
.pl-root input.pl-switch:disabled { opacity: .5; cursor: not-allowed; }
@media (prefers-reduced-motion: no-preference) { .pl-root input.pl-switch::before { transition: transform .15s ease; } }
.pl-root input[type="file"] { color: var(--dsw-alias-label-secondary); max-width: 100%; }
.pl-root img { max-width: 100%; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); display: block; }
.pl-root code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--dsw-alias-bg-overlay); padding: 1px 4px; border-radius: 4px; }
.pl-root a { color: var(--dsw-alias-brand-primary); }
.pl-header { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; }
.pl-title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.pl-title { margin: 0; font-size: 20px; line-height: 1.25; }
.pl-tabs { display: flex; flex-wrap: wrap; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.pl-root button.pl-tab { appearance: none; background: transparent; border: 0; border-bottom: 2px solid transparent; color: var(--dsw-alias-label-secondary); padding: 8px 12px; cursor: pointer; font: inherit; border-radius: 6px 6px 0 0; }
.pl-root button.pl-tab:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-overlay); }
.pl-root button.pl-tab[aria-selected="true"] { color: var(--dsw-alias-brand-primary); border-bottom-color: var(--dsw-alias-brand-primary); font-weight: 600; }
.pl-body { min-width: 0; }
.pl-layout { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 14px; align-items: start; }
.pl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.pl-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.pl-stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.pl-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.pl-field > label { font-size: 13px; color: var(--dsw-alias-label-secondary); font-weight: 500; }
.pl-check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; color: var(--dsw-alias-label-primary); font-size: 13px; }
.pl-grow { flex: 1 1 auto; min-width: 0; width: 100%; }
.pl-card { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 14px; min-width: 0; }
.pl-card h3 { margin: 0; font-size: 15px; line-height: 1.3; }
.pl-card h4 { margin: 0; font-size: 13.5px; line-height: 1.3; }
.pl-collapsible { padding: 12px 14px; }
.pl-collapse-body { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
.pl-collapse-summary { flex: 1; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.pl-chevron { color: var(--dsw-alias-label-secondary); font-size: 12px; flex: none; }
.pl-muted { color: var(--dsw-alias-label-secondary); font-size: 12.5px; line-height: 1.5; }
.pl-result { background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-overlay)); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 10px; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.55; max-height: 420px; overflow: auto; color: var(--dsw-alias-label-primary); }
.pl-warn { color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); border-left: 3px solid var(--dsw-alias-state-warn-primary); padding: 7px 10px; border-radius: 6px; }
.pl-error { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); border-left: 3px solid var(--dsw-alias-state-error-primary); padding: 7px 10px; border-radius: 6px; }
.pl-ok { color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); border-left: 3px solid var(--dsw-alias-state-success-primary); padding: 7px 10px; border-radius: 6px; }
.pl-notice { display: flex; align-items: center; gap: 8px; }
.pl-progress { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }
.pl-progress-head { display: flex; align-items: center; gap: 8px; }
.pl-progress-label { flex: 1; min-width: 0; color: var(--dsw-alias-label-primary); }
.pl-spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-brand-primary); animation: pl-spin .8s linear infinite; flex: none; }
.pl-progress-track { height: 4px; border-radius: 999px; background: var(--dsw-alias-border-l1); overflow: hidden; }
.pl-progress-bar { width: 38%; height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); animation: pl-indeterminate 1.25s ease-in-out infinite; }
.pl-mode-tabs { border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 4px; }
.pl-scroll { max-height: 260px; overflow: auto; padding-right: 4px; }
.pl-hidden { display: none; }
.pl-drag-handle { color: var(--dsw-alias-label-secondary); cursor: grab; user-select: none; padding: 0 3px; font-size: 13px; line-height: 1; }
.pl-drag-handle:active { cursor: grabbing; }
.pl-dragging { opacity: 0.45; }
.pl-drop-before { box-shadow: inset 0 2px 0 var(--dsw-alias-brand-primary); }
.pl-drop-after { box-shadow: inset 0 -2px 0 var(--dsw-alias-brand-primary); }
.pl-sel-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-overlay); }
.pl-sel-chip { display: inline-flex; align-items: center; gap: 3px; padding: 2px 7px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: var(--dsw-alias-bg-layer-1); font-size: 12px; cursor: grab; }
.pl-sel-chip.pl-drop-before { box-shadow: -2px 0 0 var(--dsw-alias-brand-primary); }
.pl-sel-chip.pl-drop-after { box-shadow: 2px 0 0 var(--dsw-alias-brand-primary); }
.pl-root .pl-sel-chip button { padding: 0 4px; border: 0; background: transparent; font-size: 11px; border-radius: 4px; line-height: 1.3; }
@keyframes pl-spin { to { transform: rotate(360deg); } }
@keyframes pl-indeterminate { 0% { transform: translateX(-110%); } 100% { transform: translateX(280%); } }
@media (max-width: 960px) {
  .pl-root { padding: 12px 12px 28px; }
  .pl-layout { grid-template-columns: 1fr; }
  /* On a narrow viewport, keep editable controls and the run button before output. */
  .pl-layout > .pl-stack:last-child > .pl-card:first-child { order: 2; }
  .pl-layout > .pl-stack:last-child > .pl-card:last-child { order: 1; }
}
.pl-canvas-block { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-overlay); }
.pl-canvas-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.pl-canvas-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.pl-canvas-chip { display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; white-space: nowrap; }
.pl-canvas-chip-ok { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); }
.pl-canvas-chip-bad { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
.pl-canvas-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12.5px; color: var(--dsw-alias-label-secondary); }
.pl-canvas-meta strong { color: var(--dsw-alias-label-primary); }
.pl-canvas-fields { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
.pl-canvas-axis { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.pl-canvas-axis input[type="text"] { width: 88px; }
.pl-canvas-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.pl-canvas-block button.pl-suggest { border-style: dashed; color: var(--dsw-alias-brand-primary); text-align: left; white-space: normal; }
.pl-preview { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.pl-preview-stage { position: relative; width: 100%; max-width: 360px; margin: 0 auto; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; overflow: hidden; background: var(--dsw-alias-bg-overlay); }
.pl-preview-stage .pl-preview-bg { position: absolute; display: block; max-width: none; border: 0; border-radius: 0; object-fit: fill; opacity: 0.5; pointer-events: none; user-select: none; }
.pl-preview-box { position: absolute; border: 2px solid currentColor; background: color-mix(in srgb, currentColor 12%, transparent); border-radius: 4px; pointer-events: none; min-width: 2px; min-height: 2px; }
.pl-preview-box-num { position: absolute; top: 0; left: 0; padding: 0 4px; font-size: 11px; line-height: 16px; font-weight: 700; background: currentColor; color: var(--dsw-alias-label-on-color); border-radius: 0 0 4px 0; }
.pl-preview-legend { display: flex; flex-direction: column; gap: 4px; min-width: 0; width: 100%; }
.pl-preview-legend-item { display: flex; align-items: flex-start; gap: 6px; min-width: 0; font-size: 12.5px; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.pl-preview-legend-num { flex: none; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: var(--dsw-alias-label-on-color); }
.pl-preview-legend-text { min-width: 0; word-break: break-word; }
.pl-preview-legend-label { color: var(--dsw-alias-label-secondary); margin-right: 4px; }
.pl-preview-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
`

const PROMPT_LAB_MEMORY = new Map()
// 已选图片只保留在内存（按会话隔离），不写入 sessionStorage / localStorage / 磁盘。
const PROMPT_LAB_IMAGES = new Map()

function promptLabService(ctx, name) {
  if (!ctx) return null
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined && value !== null) return value
    }
  } catch (e) { /* fall through */ }
  return ctx[name] || null
}

function promptLabIsZh(ctx) {
  try {
    const locale = promptLabService(ctx, 'locale')
    const snap = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : null
    const active = snap && (snap.active || snap.locale || snap.id)
    if (typeof active === 'string' && active) return active.toLowerCase().startsWith('zh')
  } catch (e) { /* fall through */ }
  return true
}

function promptLabLabel(ctx) {
  return promptLabIsZh(ctx) ? '提示词工作台' : 'Prompt Lab'
}

function promptLabAborted(err) {
  return !!(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR' || /\babort/i.test(String(err.message || ''))))
}

function promptLabStorageKey(sessionId) {
  return 'prompt-lab:draft:' + String(sessionId || 'default')
}

function promptLabDefaultDraft() {
  return {
    family: 'moss',
    composition: 'auto',
    hardNote: '',
    model: '',
    effort: 'auto',
    idea: '',
    base: '',
    positive: '',
    feedback: '',
    refBase: '',
    engine: 'auto',
    organize: true,
    genBboxStyle: false,
    revBboxStyle: false,
    genCanvas: null,
    revCanvas: null,
    note: '',
    imgPath: '',
    imageAssist: false,
    imageRole: 'reference',
    naiProfile: 'native',
    blendIds: [],
    blendModes: {},
  }
}

function promptLabLoadState(sessionId) {
  const fallback = { draft: promptLabDefaultDraft(), section: 'create', modeTab: 'gen', libTab: 'tags' }
  const key = promptLabStorageKey(sessionId)
  let raw = PROMPT_LAB_MEMORY.get(key) || null
  if (!raw) {
    try {
      if (typeof sessionStorage !== 'undefined') raw = sessionStorage.getItem(key)
    } catch (e) { raw = null }
  }
  if (!raw) return fallback
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') return fallback
    const draft = Object.assign(fallback.draft, parsed.draft && typeof parsed.draft === 'object' ? parsed.draft : {})
    // 旧版分区写法曾把 bboxStyle 存进草稿；新 Layout JSON 反推开关使用独立键，不能被旧草稿静默开启。
    delete draft.bboxStyle
    return {
      draft,
      section: ['create', 'library', 'settings', 'rules'].includes(parsed.section) ? parsed.section : 'create',
      modeTab: ['gen', 'reverse', 'refine', 'iterate'].includes(parsed.modeTab) ? parsed.modeTab : 'gen',
      libTab: ['tags', 'characters', 'vault'].includes(parsed.libTab) ? parsed.libTab : 'tags',
    }
  } catch (e) { return fallback }
}

function promptLabSaveState(sessionId, state) {
  const key = promptLabStorageKey(sessionId)
  const safe = {
    draft: state.draft,
    section: state.section,
    modeTab: state.modeTab,
    libTab: state.libTab,
  }
  PROMPT_LAB_MEMORY.set(key, safe)
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, JSON.stringify(safe))
  } catch (e) { /* memory fallback remains */ }
}

function promptLabProgress(label, onCancel, t) {
  return h('div', { className: 'pl-progress', role: 'status', 'aria-live': 'polite' },
    h('div', { className: 'pl-progress-head' },
      h('span', { className: 'pl-spinner', 'aria-hidden': true }),
      h('span', { className: 'pl-progress-label' }, label || t('正在处理…', 'Working…')),
      typeof onCancel === 'function'
        ? h('button', { type: 'button', className: 'pl-small', onClick: onCancel }, t('取消', 'Cancel'))
        : null),
    h('div', { className: 'pl-progress-track', 'aria-hidden': true }, h('div', { className: 'pl-progress-bar' })))
}

function promptLabCollapsibleCard(id, title, summary, open, onToggle, children) {
  return h('div', { className: 'pl-card pl-collapsible' },
    h('button', {
      type: 'button',
      className: 'pl-collapse-head',
      'aria-expanded': open,
      'aria-controls': id,
      onClick: onToggle,
    },
    h('span', null, title),
    summary ? h('span', { className: 'pl-muted pl-collapse-summary' }, summary) : null,
    h('span', { className: 'pl-chevron', 'aria-hidden': true }, open ? '▾' : '▸')),
    open ? h('div', { id, className: 'pl-stack pl-collapse-body' }, children) : null)
}

function PromptLabApp({ ctx, sessionId }) {
  const { useState, useEffect, useRef } = React
  const [localeTick, setLocaleTick] = useState(0)
  useEffect(() => {
    const locale = promptLabService(ctx, 'locale')
    if (!locale || typeof locale.subscribe !== 'function') return undefined
    const off = locale.subscribe(() => setLocaleTick((n) => n + 1))
    return typeof off === 'function' ? off : undefined
  }, [ctx])
  const isZh = promptLabIsZh(ctx)
  const t = (zh, en) => (isZh ? zh : en)

  const initialRef = useRef(null)
  if (!initialRef.current) initialRef.current = promptLabLoadState(sessionId)
  const [draft, setDraftState] = useState(initialRef.current.draft)
  const [section, setSection] = useState(initialRef.current.section)
  const [modeTab, setModeTab] = useState(initialRef.current.modeTab)
  const [libTab, setLibTab] = useState(initialRef.current.libTab)
  const [config, setConfig] = useState(null)
  const [configError, setConfigError] = useState('')
  const [configLoading, setConfigLoading] = useState(true)
  const [vlm, setVlm] = useState(null)
  const [items, setItems] = useState([])
  const [cabinetLoading, setCabinetLoading] = useState(true)
  const [cabinetError, setCabinetError] = useState('')
  const [result, setResult] = useState(null)
  const [noticeState, setNoticeState] = useState(null)
  const [task, setTask] = useState(null)
  const noticeTimer = useRef(null)
  const taskRef = useRef(null)
  const activeSignalRef = useRef(null)
  const imageStoreRef = useRef(null)
  if (!imageStoreRef.current) {
    const storeKey = String(sessionId || 'default')
    imageStoreRef.current = {
      get(kind) {
        const bucket = PROMPT_LAB_IMAGES.get(storeKey)
        return bucket && bucket[kind] ? bucket[kind] : null
      },
      set(kind, img) {
        const bucket = PROMPT_LAB_IMAGES.get(storeKey) || {}
        if (img) bucket[kind] = img
        else delete bucket[kind]
        PROMPT_LAB_IMAGES.set(storeKey, bucket)
      },
    }
  }

  useEffect(() => {
    promptLabSaveState(sessionId, { draft, section, modeTab, libTab })
  }, [sessionId, draft, section, modeTab, libTab])

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    if (taskRef.current) taskRef.current.controller.abort()
  }, [])

  const patch = (fields) => {
    if (!fields || typeof fields !== 'object') return
    setDraftState((prev) => Object.assign({}, prev, fields))
  }

  const api = (action, body, signal) => {
    const connection = promptLabService(ctx, 'connection')
    const rpc = connection && connection.rpc
    if (!rpc || typeof rpc.call !== 'function') {
      return Promise.reject(new Error(t('DSH 通信服务不可用，无法调用 Prompt Lab Host。', 'DSH connection service is unavailable; cannot call the Prompt Lab Host.')))
    }
    const args = { action: String(action) }
    if (body !== undefined) args.body = body
    const sig = signal || activeSignalRef.current || undefined
    let pending
    try {
      pending = rpc.call('/prompt-lab', 'invoke', args, sig)
    } catch (e) {
      return Promise.reject(e)
    }
    return Promise.resolve(pending).then((res) => {
      if (!res || res.ok !== true) {
        const message = res && res.error && res.error.message ? res.error.message : t('请求失败', 'Request failed')
        throw new Error(String(message))
      }
      return res.value
    })
  }

  const notice = (msg, kind) => {
    if (msg === undefined || msg === null || msg === '') return
    const item = { kind: kind || 'ok', text: String(msg) }
    setNoticeState(item)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    if (item.kind !== 'err') {
      noticeTimer.current = setTimeout(() => {
        setNoticeState((cur) => (cur === item ? null : cur))
      }, 6000)
    }
  }

  const cancel = () => {
    const active = taskRef.current
    if (!active) return
    active.controller.abort()
    notice(t('已取消', 'Cancelled'), 'warn')
  }

  const run = (fn, label) => {
    const active = taskRef.current
    if (active) {
      notice(t('当前已有任务正在执行，请等待完成或先取消。', 'A task is already running; wait for it to finish or cancel it first.'), 'warn')
      return Promise.resolve(undefined)
    }
    const controller = new AbortController()
    const info = { label: label || t('正在处理…', 'Working…'), controller }
    taskRef.current = info
    activeSignalRef.current = controller.signal
    setTask(info)
    setNoticeState(null)
    return Promise.resolve()
      .then(() => fn(controller.signal))
      .catch((err) => {
        if (controller.signal.aborted || promptLabAborted(err)) return undefined
        notice(err && err.message ? err.message : String(err), 'err')
        return undefined
      })
      .finally(() => {
        if (taskRef.current === info) {
          taskRef.current = null
          activeSignalRef.current = null
          setTask(null)
        }
      })
  }

  const refresh = async (signal) => {
    const nextConfig = await api('config', undefined, signal)
    if (nextConfig && typeof nextConfig === 'object') setConfig(nextConfig)
    try {
      const nextVlm = await api('vlm/settings', undefined, signal)
      if (nextVlm && typeof nextVlm === 'object') setVlm(nextVlm)
    } catch (e) {
      if (signal && signal.aborted) throw e
    }
    return nextConfig
  }

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const load = async () => {
      setConfigLoading(true)
      setConfigError('')
      try {
        const nextConfig = await api('config', undefined, controller.signal)
        if (!alive) return
        setConfig(nextConfig && typeof nextConfig === 'object' ? nextConfig : {})
      } catch (e) {
        if (!alive || controller.signal.aborted || promptLabAborted(e)) return
        setConfigError(e && e.message ? e.message : String(e))
      } finally {
        if (alive) setConfigLoading(false)
      }
      try {
        setCabinetLoading(true)
        setCabinetError('')
        const cabinet = await api('cabinet', undefined, controller.signal)
        if (alive && cabinet && Array.isArray(cabinet.items)) setItems(cabinet.items)
      } catch (e) {
        if (alive && !controller.signal.aborted && !promptLabAborted(e)) {
          const msg = e && e.message ? e.message : String(e)
          setCabinetError(msg)
          notice(t('提示词柜读取失败：', 'Failed to load prompt cabinet: ') + msg, 'warn')
        }
      } finally {
        if (alive) setCabinetLoading(false)
      }
      try {
        const nextVlm = await api('vlm/settings', undefined, controller.signal)
        if (alive && nextVlm && typeof nextVlm === 'object') setVlm(nextVlm)
      } catch (e) { /* non-fatal; VLM settings load later */ }
    }
    load()
    return () => { alive = false; controller.abort() }
  }, [])

  useEffect(() => {
    if (!config || !Array.isArray(config.families) || !config.families.length) return
    const ids = config.families.map((f) => (f && f.id ? String(f.id) : '')).filter(Boolean)
    if (!ids.length) return
    setDraftState((prev) => {
      if (prev.family && ids.includes(prev.family)) return prev
      const nextFamily = ids.includes('moss') ? 'moss' : ids[0]
      if (!nextFamily || prev.family === nextFamily) return prev
      return Object.assign({}, prev, { family: nextFamily })
    })
  }, [config])

  const go = (id) => {
    const key = String(id || '')
    if (['gen', 'reverse', 'refine', 'iterate'].includes(key)) {
      setSection('create')
      setModeTab(key)
      return
    }
    if (['tags', 'characters', 'chars', 'vault', 'cabinet', 'library'].includes(key)) {
      setSection('library')
      setLibTab(key === 'chars' ? 'characters' : key === 'cabinet' ? 'vault' : key === 'library' ? 'tags' : key)
      return
    }
    if (key === 'create' || key === 'settings' || key === 'rules') setSection(key)
  }

  const copy = (text) => {
    const value = text === undefined || text === null ? '' : String(text)
    if (!value) return Promise.resolve(false)
    const fallback = () => {
      try {
        const area = document.createElement('textarea')
        area.value = value
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        area.style.top = '0'
        document.body.appendChild(area)
        area.select()
        area.setSelectionRange(0, value.length)
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        return ok
      } catch (e) { return false }
    }
    const done = (ok) => {
      notice(ok ? t('已复制', 'Copied') : t('复制失败，请手动复制', 'Copy failed; copy manually'), ok ? 'ok' : 'warn')
      return ok
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(value).then(() => done(true)).catch(() => done(fallback()))
      }
    } catch (e) { /* fall through */ }
    return Promise.resolve(done(fallback()))
  }

  const thumb = (safe) => '/api/prompt-lab/thumb?u=' + encodeURIComponent(String(safe || ''))

  const online = config && typeof config === 'object' ? config.online === true : undefined
  const baseUi = {
    h, React, t, api, run, busy: task ? { label: task.label } : null, notice,
    config: config || {}, vlm, items, setItems, cabinetLoading, cabinetError,
    setCabinetError, go, draft, patch, result,
    showResult: setResult, copy, cancel, thumb, online, refresh,
    imageStore: imageStoreRef.current, isZh,
  }

  const reloadConfig = () => {
    run(async (signal) => {
      setConfigLoading(true)
      setConfigError('')
      try {
        await refresh(signal)
      } catch (e) {
        if (!promptLabAborted(e) && !signal.aborted) setConfigError(e && e.message ? e.message : String(e))
        throw e
      } finally {
        setConfigLoading(false)
      }
    }, t('正在读取配置…', 'Loading configuration…'))
  }

  let body
  if (configLoading && !config) {
    body = h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-muted', role: 'status' }, t('正在读取工作台配置…', 'Loading workbench configuration…')))
  } else if (configError && !config) {
    body = h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-error', role: 'alert' }, t('配置读取失败：', 'Failed to load configuration: ') + configError),
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', className: 'pl-primary', onClick: reloadConfig, disabled: !!task }, t('重试', 'Retry'))))
  } else {
    const isSettingsPane = section === 'settings' || section === 'rules'
    body = h(React.Fragment, null,
      section === 'create' ? h(Composer, { ui: Object.assign({}, baseUi, { tab: modeTab }) }) : null,
      section === 'library' ? h(Library, { ui: Object.assign({}, baseUi, { tab: libTab }) }) : null,
      h('div', { className: isSettingsPane ? undefined : 'pl-hidden', hidden: !isSettingsPane },
        h(Settings, { ui: Object.assign({}, baseUi, { tab: section === 'rules' ? 'rules' : (section === 'settings' ? 'settings' : 'idle') }) })))
  }

  const nav = [
    ['create', t('创作', 'Create')],
    ['library', t('资料库', 'Library')],
    ['settings', t('设置', 'Settings')],
    ['rules', t('规则', 'Rules')],
  ]

  return h('div', { className: 'pl-root' },
    h('style', null, PROMPT_LAB_CSS),
    h('div', { className: 'pl-header' },
      h('div', { className: 'pl-title-row' },
        h('div', null,
          h('h2', { className: 'pl-title' }, t('提示词工作台', 'Prompt Lab')),
          h('div', { className: 'pl-muted' }, t('本地优先的出图提示词创作、反推、查询与设置。已选图片仅保存在当前页面内存，按需随请求发送，不写入磁盘或浏览器存储，可随时清除。', 'Local-first prompt creation, reverse captioning, lookup and settings. Selected images stay only in page memory, are sent on demand, never touch disk or browser storage, and can be cleared anytime.')))),
      h('div', { className: 'pl-tabs', role: 'tablist', 'aria-label': t('工作台分区', 'Workbench sections') },
        nav.map(([id, label]) => h('button', {
          key: id,
          type: 'button',
          role: 'tab',
          className: 'pl-tab',
          'aria-selected': section === id,
          onClick: () => go(id),
        }, label))),
      task ? promptLabProgress(task.label, cancel, t) : null,
      noticeState ? h('div', {
        className: (noticeState.kind === 'err' ? 'pl-error' : noticeState.kind === 'warn' ? 'pl-warn' : 'pl-ok') + ' pl-notice',
        role: noticeState.kind === 'err' ? 'alert' : 'status',
      },
      h('span', { className: 'pl-grow' }, noticeState.text),
      h('button', { type: 'button', className: 'pl-small', onClick: () => setNoticeState(null) }, t('关闭', 'Dismiss'))) : null,
      config && config.rulesWarning ? h('div', { className: 'pl-warn', role: 'status' }, String(config.rulesWarning)) : null),
    h('div', { className: 'pl-body' }, body))
}

/* ---- composer.js ---- */
/**
 * 创作面板 —— DSH 版 Composer。
 * 对等独立版的四种创作模式：生成 / 反推 / 润色 / 迭代。
 * 修正点：MOSS 默认族；生成和反推独立选择 bbox Layout；/images/ 路径仅限已配置的强制 WD14；
 * 图片优先本机上传且只保留在内存（不落盘）；相机与高级可折叠；进度/取消由外壳统一提供。
 * 纯 JS（无 JSX / import / export），构建时与其他 ui 源文件拼入同一闭包；顶层只定义 function Composer({ ui })。
 */
function Composer({ ui }) {
  const { h, React, t, api, run, busy, notice, config, vlm, items, cabinetLoading, cabinetError, tab, go, draft, patch, result, showResult, copy, imageStore, isZh: isZhProp } = ui
  const { useState, useEffect, useRef } = React
  const isBusy = typeof busy === 'function' ? false : Boolean(busy)
  const isZh = typeof isZhProp === 'boolean' ? isZhProp : (t('中文', 'English') === '中文')

  const readStoredImage = (kind) => {
    try { return imageStore && typeof imageStore.get === 'function' ? imageStore.get(kind) : null } catch (e) { return null }
  }
  const writeStoredImage = (kind, img) => {
    try { if (imageStore && typeof imageStore.set === 'function') imageStore.set(kind, img) } catch (e) { /* 仅内存保存 */ }
  }
  const [revImg, setRevImgState] = useState(() => readStoredImage('reverse'))
  const [iterImg, setIterImgState] = useState(() => readStoredImage('iterate'))
  const setRevImg = (img) => { setRevImgState(img); writeStoredImage('reverse', img) }
  const setIterImg = (img) => { setIterImgState(img); writeStoredImage('iterate', img) }

  const [camText, setCamText] = useState('')
  const [camConflicts, setCamConflicts] = useState([])
  const [camError, setCamError] = useState('')
  const [camImport, setCamImport] = useState('')
  const [openCam, setOpenCam] = useState(false)
  const [openAdv, setOpenAdv] = useState(false)
  const camSeq = useRef(0)
  const imageSeq = useRef(0)
  const nextImageId = () => {
    imageSeq.current += 1
    return 'img-' + Date.now().toString(36) + '-' + imageSeq.current + '-' + Math.random().toString(36).slice(2, 8)
  }

  const say = (msg, kind) => { if (typeof notice === 'function') notice(msg, kind) }
  const setDraft = (fields) => { if (typeof patch === 'function') patch(fields) }
  const msgOf = (e) => String(e && e.message ? e.message : e)

  // ── 固定选项（文案全部经 t）─────────────────────────────────────────────
  const COMPOSITIONS = [
    ['auto', '自动艺术构图', 'Auto artistic composition'],
    ['preserve', '保留已有构图', 'Preserve existing composition'],
    ['centered_symmetry', '居中对称', 'Centered symmetry'],
    ['vertical_split', '垂直分屏', 'Vertical split'],
    ['radial_focus', '放射与汇聚', 'Radial focus and convergence'],
    ['editorial_poster', '杂志海报', 'Editorial poster'],
    ['collage_panels', '拼贴分格', 'Collage panels'],
    ['framed_depth', '框景纵深', 'Framed depth'],
    ['negative_space', '偏置留白', 'Off-center negative space'],
    ['diagonal_force', '对角动势', 'Diagonal force'],
    ['scale_contrast', '尺度反差', 'Scale contrast'],
    ['edge_crop', '边缘裁切', 'Edge crop'],
    ['repeat_rhythm', '重复阵列', 'Repeat rhythm'],
    ['horizontal_bands', '横向层带', 'Horizontal bands'],
  ]
  const ART_INTENSITIES = [
    ['base', '保守', 'Conservative'],
    ['balanced', '平衡（默认）', 'Balanced (default)'],
    ['emphasis', '强调', 'Emphasis'],
  ]
  const AZIMUTHS = [0, 45, 90, 135, 180, 225, 270, 315]
  const EFFORTS = [
    ['auto', '模型默认', 'Model default'],
    ['low', '低', 'Low'],
    ['medium', '中', 'Medium'],
    ['high', '高', 'High'],
  ]
  const ENGINES = [
    ['auto', '自动（VLM 优先）', 'Auto (VLM first)'],
    ['vlm', '强制 VLM（不降级，失败即报错）', 'Force VLM (no fallback; fail on error)'],
    ['wd14', '强制 WD14（跳过 VLM）', 'Force WD14 (skip VLM)'],
  ]
  const IMAGE_ROLES = [
    ['reference', '参考反馈：优先按要求修改，图片辅助理解现状', 'Reference feedback: follow the requested edits; the image helps understand the current state'],
    ['correct', '以图片纠偏：只按图片纠正本轮相关现状', 'Correct from image: fix only the current-state details related to this round based on the image'],
    ['preserve', '图片为视觉基准：尽量保留图片已实现效果', 'Visual baseline: preserve what the image already achieves as far as possible'],
  ]
  const NAI_PROFILES = [
    ['native', 'Nibbles 原生权重 [文本::数值]', 'Nibbles native weight [text::value]'],
    ['sd', 'SD 权重兼容（保留数值与括号层级）', 'SD weight compatible (keep values and nesting)'],
  ]
  const MODE_TABS = [
    ['gen', '① 生成', '① Generate'],
    ['refine', '② 润色', '② Refine'],
    ['reverse', '③ 反推', '③ Reverse'],
    ['iterate', '④ 迭代', '④ Iterate'],
  ]
  const MODE_LABELS = {
    gen: ['① 生成', '① Generate'],
    refine: ['② 润色', '② Refine'],
    reverse: ['③ 反推', '③ Reverse'],
    iterate: ['④ 迭代', '④ Iterate'],
    assemble: ['① 本地编排', '① Local assemble'],
    convert: ['② 标签转换', '② Tag convert'],
  }

  // ── 草稿与配置派生 ──────────────────────────────────────────────────────
  const d = draft && typeof draft === 'object' ? draft : {}
  const cfg = config && typeof config === 'object' ? config : {}
  const families = Array.isArray(cfg.families) ? cfg.families.filter((f) => f && f.id) : []
  const family = d.family || 'moss'
  const famMeta = families.find((f) => f.id === family) || null
  const isMoss = !!(famMeta && famMeta.kind === 'NL+layout')
  const isNibbles = !!(famMeta && (famMeta.kind === 'Nibbles' || famMeta.id === 'nibbles' || famMeta.id === 'noob2'))
  const activeTab = ['gen', 'reverse', 'refine', 'iterate'].includes(tab) ? tab : 'gen'
  const composition = d.composition || 'auto'
  const artIntensity = ART_INTENSITIES.some((a) => a[0] === d.artIntensity) ? d.artIntensity : 'balanced'
  const hardNote = d.hardNote || ''
  const wd14Ready = !!(cfg.services && cfg.services.wd14 && cfg.services.wd14.enabled)

  // ── MOSS Layout 画布：生成 / 反推独立记忆，逻辑全部委托共享 PLCanvas ────────
  const canvasApi = () => (typeof PLCanvas !== 'undefined' && PLCanvas && typeof PLCanvas.info === 'function' ? PLCanvas : null)
  const iterHintId = React.useId()
  const iterLayout = isMoss && activeTab === 'iterate' ? canvasApi()?.iteration(d.positive, result, d.iterLayout) : null
  const iterLocked = d.lockLayout !== false || d.iterLayout?.key !== iterLayout?.key
  const setIterationInput = (positive, reset = false) => {
    const next = canvasApi()?.iterationEdit(positive, result, d.iterLayout, d.lockLayout, reset)
    setDraft({ positive, iterLayout: next?.remembered, lockLayout: next?.locked })
  }
  const canvasDraftKey = (kind) => (kind === 'reverse' ? 'revCanvas' : 'genCanvas')
  const canvasMetaOf = (kind) => (kind === 'reverse' && revImg && revImg.meta ? revImg.meta : null)
  const canvasSettingsOf = (kind) => {
    const c = canvasApi()
    if (!c) return null
    return c.defaults(kind, d[canvasDraftKey(kind)] || null)
  }
  const canvasInfoOf = (kind, meta) => {
    const c = canvasApi()
    const settings = canvasSettingsOf(kind)
    if (!c || !settings) return null
    return c.info(settings, meta === undefined ? canvasMetaOf(kind) : meta, !isZh)
  }
  const canvasSubmission = (kind, meta) => {
    const c = canvasApi()
    if (!c) return null
    const resolvedMeta = meta === undefined ? canvasMetaOf(kind) : meta
    const settings = c.defaults(kind, d[canvasDraftKey(kind)] || null)
    const info = c.info(settings, resolvedMeta, !isZh)
    return {
      canvas: info.canvas || null,
      key: info.key ? String(info.key) : '',
      fit: info.canvas && info.canvas.fit ? String(info.canvas.fit) : 'contain',
      error: info.error ? String(info.error) : '',
    }
  }

  const rawModels = Array.isArray(cfg.models) ? cfg.models : []
  const models = rawModels
    .map((m) => (typeof m === 'string' ? { id: m } : (m && m.id ? { id: String(m.id), label: m.label ? String(m.label) : '' } : null)))
    .filter(Boolean)
  const defaultModel = cfg.defaultModel ? String(cfg.defaultModel) : (models[0] ? models[0].id : '')
  const draftModel = d.model !== undefined && d.model !== null ? String(d.model) : ''
  const currentModel = draftModel || defaultModel
  const currentEffort = EFFORTS.some((e) => e[0] === d.effort) ? d.effort : 'auto'
  const modelOptions = () => {
    const out = {}
    if (currentModel) out.model = currentModel
    if (currentEffort && currentEffort !== 'auto') out.reasoningEffort = currentEffort
    return out
  }

  // 各工作模式保留独立的有序选中集与用法（blend / prefix）。
  const cabList = Array.isArray(items) ? items.filter((e) => e && typeof e === 'object') : []
  const rawCabIds = Array.isArray(d.blendIds) ? d.blendIds : []
  const cabIds = rawCabIds.filter((id) => cabList.some((e) => e.id === id))
  const rawIterCabIds = Array.isArray(d.iterateCabinetIds) ? d.iterateCabinetIds : []
  const iterCabIds = rawIterCabIds.filter((id) => cabList.some((e) => e.id === id))
  const cabModes = d.blendModes && typeof d.blendModes === 'object' ? d.blendModes : {}
  const iterCabModes = d.iterateCabinetModes && typeof d.iterateCabinetModes === 'object' ? d.iterateCabinetModes : {}
  const cabModeOf = (entry) => {
    const m = (entry && cabModes[entry.id]) || (entry && entry.mode)
    return m === 'prefix' ? 'prefix' : 'blend'
  }
  const iterCabModeOf = (entry) => {
    const m = (entry && iterCabModes[entry.id]) || (entry && entry.mode)
    return m === 'prefix' ? 'prefix' : 'blend'
  }
  const cabinetSelectionFor = (ids, modeMap = cabModes) => ids.map((id) => {
    const entry = cabList.find((e) => e.id === id)
    const m = modeMap[id] || (entry && entry.mode)
    return { id, mode: m === 'prefix' ? 'prefix' : 'blend' }
  })
  const cabinetSelection = () => cabinetSelectionFor(cabIds)
  const toggleCab = (entry, checked) => {
    const next = cabIds.filter((id) => id !== entry.id)
    if (checked) next.push(entry.id)
    const nextModes = Object.assign({}, cabModes)
    if (checked) nextModes[entry.id] = cabModeOf(entry)
    setDraft({ blendIds: next, blendModes: nextModes })
  }
  const toggleIterCab = (entry, checked) => {
    const next = iterCabIds.filter((id) => id !== entry.id)
    if (checked) next.push(entry.id)
    setDraft({ iterateCabinetIds: next })
  }
  const setIterCabMode = (entry, value) => {
    setDraft({ iterateCabinetModes: Object.assign({}, iterCabModes, { [entry.id]: value === 'prefix' ? 'prefix' : 'blend' }) })
  }
  const setCabMode = (entry, value) => {
    setDraft({ blendModes: Object.assign({}, cabModes, { [entry.id]: value === 'prefix' ? 'prefix' : 'blend' }) })
  }
  const [dragSelId, setDragSelId] = useState(null)
  const [dragSelOver, setDragSelOver] = useState(null)
  const moveCabSelected = (id, delta) => {
    const idx = cabIds.indexOf(id)
    const target = idx + delta
    if (idx < 0 || target < 0 || target >= cabIds.length) return
    const next = cabIds.slice()
    const moved = next.splice(idx, 1)[0]
    next.splice(target, 0, moved)
    setDraft({ blendIds: next })
  }
  const dropCabSelected = (fromId, toId, after) => {
    if (!fromId || !toId || fromId === toId) return
    const next = cabIds.filter((id) => id !== fromId)
    const idx = next.indexOf(toId)
    if (idx < 0) return
    next.splice(after ? idx + 1 : idx, 0, fromId)
    if (next.every((id, i) => id === cabIds[i])) return
    setDraft({ blendIds: next })
  }

  // ── 相机角度 ────────────────────────────────────────────────────────────
  const camCfg = cfg.camera && typeof cfg.camera === 'object' ? cfg.camera : null
  const hasCam = !!camCfg
  const camDef = camCfg && camCfg.default && typeof camCfg.default === 'object' ? camCfg.default : {}
  const numOr = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback }
  const camAzimuth = d.camAzimuth !== undefined && d.camAzimuth !== null
    ? numOr(d.camAzimuth, numOr(camDef.azimuth, 0)) : numOr(camDef.azimuth, 0)
  const camElevation = d.camElevation !== undefined && d.camElevation !== null
    ? numOr(d.camElevation, numOr(camDef.elevation, 0)) : numOr(camDef.elevation, 0)
  const camDistance = d.camDistance || camDef.distance || 'medium shot'
  const camExtras = d.camExtras && typeof d.camExtras === 'object' ? d.camExtras : {}
  const camState = { azimuth: camAzimuth, elevation: camElevation, distance: camDistance, extras: camExtras }

  const refreshCamNow = async (cam, signal) => {
    const seq = ++camSeq.current
    setCamError('')
    try {
      const r = await api('camera', cam, signal)
      if (seq !== camSeq.current) return
      setCamText(r && r.text ? String(r.text) : '')
      setCamConflicts(r && Array.isArray(r.conflicts) ? r.conflicts.map(String) : [])
    } catch (e) {
      if (seq !== camSeq.current || promptLabAborted(e)) return
      setCamText('')
      setCamConflicts([])
      setCamError(t('角度服务不可用：', 'Camera service unavailable: ') + msgOf(e))
    }
  }
  const updateCam = (partial) => {
    const next = Object.assign({}, camState, partial)
    if (!next.extras || typeof next.extras !== 'object') next.extras = {}
    setDraft({ camAzimuth: next.azimuth, camElevation: next.elevation, camDistance: next.distance, camExtras: next.extras })
    if (camCfg) refreshCamNow(next)
  }

  // 首次有相机配置时取一次默认机位文本；以后每次交互即时刷新。
  useEffect(() => {
    if (hasCam) refreshCamNow(camState)
  }, [hasCam])

  // ── 图片读取：浏览器端压缩到最长边 1536 + 预览 + 元数据（仅内存，不落盘）──
  const applyImageFile = (file, kind) => {
    if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) return
    const reader = new FileReader()
    reader.onerror = () => say(t('图片读取失败', 'Failed to read the image'), 'err')
    reader.onload = () => {
      const original = String(reader.result || '')
      const image = new Image()
      image.onload = () => {
        const originalWidth = image.naturalWidth || image.width
        const originalHeight = image.naturalHeight || image.height
        const maxEdge = 1536
        const scale = Math.min(1, maxEdge / Math.max(originalWidth, originalHeight))
        let dataUrl = original
        let width = originalWidth
        let height = originalHeight
        if (scale < 1) {
          try {
            const canvas = document.createElement('canvas')
            width = Math.max(1, Math.round(originalWidth * scale))
            height = Math.max(1, Math.round(originalHeight * scale))
            canvas.width = width
            canvas.height = height
            const ctx = canvas.getContext('2d')
            if (ctx) {
              ctx.drawImage(image, 0, 0, width, height)
              dataUrl = canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9)
            } else {
              width = originalWidth
              height = originalHeight
            }
          } catch (err) {
            width = originalWidth
            height = originalHeight
          }
        }
        const cut = dataUrl.indexOf(',')
        const b64 = cut >= 0 ? dataUrl.slice(cut + 1) : dataUrl
        if (b64.length > 12 * 1024 * 1024) {
          say(t('图片过大，请压缩至约 9 MB 以内后重试', 'Image too large; compress it to about 9 MB and retry'), 'warn')
          return
        }
        const meta = {
          imageBytes: Math.floor(b64.length * 3 / 4),
          imageWidth: width,
          imageHeight: height,
          imageResized: width !== originalWidth || height !== originalHeight,
          originalWidth,
          originalHeight,
        }
        // Only b64 goes to the VLM. Keep the original for reverse overlays in session memory.
        const img = { id: nextImageId(), b64, dataUrl: kind === 'iterate' ? dataUrl : original, name: file.name || 'image', meta }
        if (kind === 'iterate') setIterImg(img)
        else setRevImg(img)
      }
      image.onerror = () => {
        const cut = original.indexOf(',')
        const b64 = cut >= 0 ? original.slice(cut + 1) : original
        if (b64.length > 12 * 1024 * 1024) {
          say(t('图片过大，请压缩至约 9 MB 以内后重试', 'Image too large; compress it to about 9 MB and retry'), 'warn')
          return
        }
        const img = { id: nextImageId(), b64, dataUrl: original, name: file.name || 'image', meta: null }
        if (kind === 'iterate') setIterImg(img)
        else setRevImg(img)
      }
      image.src = original
    }
    reader.readAsDataURL(file)
  }

  const imageStatus = (img, kind) => {
    if (!img) {
      return kind === 'iterate'
        ? t('请在此处选择本轮要参考的图片；与反推页分开，仅保存在当前页面内存，不写入服务器、磁盘或浏览器存储。', 'Choose the image for this round here; kept separate from Reverse in page memory only, never saved to the server, disk, or browser storage.')
        : t('反推图片独立选择；与迭代页分开，仅保存在当前页面内存，可随时清除。', 'The reverse image is chosen independently from Iteration, kept only in page memory, and can be cleared anytime.')
    }
    const prefix = kind === 'iterate' ? t('本轮图片：', 'Iteration image: ') : t('反推图片：', 'Reverse image: ')
    const m = img.meta
    let sizeNote
    if (m) {
      sizeNote = m.imageResized
        ? t('（已缩放 ' + m.originalWidth + '×' + m.originalHeight + ' → ' + m.imageWidth + '×' + m.imageHeight + '）', ' (resized ' + m.originalWidth + '×' + m.originalHeight + ' → ' + m.imageWidth + '×' + m.imageHeight + ')')
        : t('（' + m.imageWidth + '×' + m.imageHeight + '）', ' (' + m.imageWidth + '×' + m.imageHeight + ')')
    } else {
      sizeNote = t('（无法读取尺寸，未缩放）', ' (dimensions unavailable, not resized)')
    }
    return prefix + img.name + ' ' + sizeNote
      + t('（仅保存在当前页面内存，不会写入磁盘或浏览器存储）', ' (kept only in page memory; never written to disk or browser storage)')
  }

  const imagePicker = (kind, img, setImg, labelText) => h('div', { className: 'pl-field' },
    h('label', null, labelText),
    h('div', { className: 'pl-row' },
      h('input', {
        type: 'file',
        accept: 'image/*',
        disabled: isBusy,
        onChange: (e) => {
          const file = e.target.files && e.target.files[0]
          e.target.value = ''
          if (file) applyImageFile(file, kind)
        },
      }),
      img ? h('button', { type: 'button', disabled: isBusy, onClick: () => setImg(null) }, t('清除图片', 'Clear image')) : null),
    img && img.dataUrl
      ? h('img', { src: img.dataUrl, alt: t('已选图片预览', 'Selected image preview'), width: 240 })
      : null,
    h('div', { className: 'pl-muted' }, imageStatus(img, kind)))

  const runTask = (fn, label) => {
    if (typeof run === 'function') return run(fn, label)
    return Promise.resolve().then(() => fn(undefined)).catch((e) => {
      if (!promptLabAborted(e)) say(t('操作失败：', 'Operation failed: ') + msgOf(e), 'err')
      return undefined
    })
  }

  // ── 相机：从提示词反读机位（双向）───────────────────────────────────────
  const loadCameraFromPrompt = () => {
    const text = String(camImport || '').trim()
    if (!text) { say(t('请先粘贴提示词', 'Paste a prompt first'), 'warn'); return }
    runTask(async (signal) => {
      const r = await api('cameraFromPrompt', { text }, signal)
      const next = Object.assign({}, camState, { extras: Object.assign({}, camState.extras || {}) })
      let hits = 0
      if (r && r.azimuth !== null && r.azimuth !== undefined && Number.isFinite(Number(r.azimuth))) {
        next.azimuth = Number(r.azimuth)
        hits += 1
      }
      if (r && r.elevation !== null && r.elevation !== undefined && Number.isFinite(Number(r.elevation))) {
        next.elevation = Number(r.elevation)
        hits += 1
      }
      if (r && typeof r.distance === 'string' && r.distance) {
        next.distance = r.distance
        hits += 1
      }
      if (r && r.extras && typeof r.extras === 'object') {
        Object.keys(r.extras).forEach((gid) => {
          const tags = r.extras[gid]
          if (Array.isArray(tags) && tags.length) {
            next.extras[gid] = tags.map(String)
            hits += 1
          }
        })
      }
      if (!hits) { say(t('未识别到机位描述', 'No camera wording recognized'), 'warn'); return }
      setDraft({ camAzimuth: next.azimuth, camElevation: next.elevation, camDistance: next.distance, camExtras: next.extras })
      if (camCfg) await refreshCamNow(next, signal)
      setOpenCam(true)
      say(t('已读取机位', 'Camera settings loaded'))
    }, t('正在读取机位…', 'Reading camera settings…'))
  }

  const insertCameraText = () => {
    const text = String(camText || '')
    if (!text) return
    if (activeTab === 'gen') {
      const cur = d.idea || ''
      setDraft({ idea: cur ? cur + ', ' + text : text })
      say(t('已插入到需求描述', 'Inserted into the description'))
    } else if (activeTab === 'refine') {
      const cur = d.positive || ''
      setDraft({ positive: cur ? cur + ', ' + text : text })
      say(t('已插入到原始提示词', 'Inserted into the source prompt'))
    } else if (typeof copy === 'function') {
      copy(text)
    }
  }

  // ── 任务动作 ────────────────────────────────────────────────────────────
  const markResultStale = (reasonZh, reasonEn) => {
    if (!result || typeof result !== 'object' || typeof showResult !== 'function') return
    showResult(Object.assign({}, result, {
      _stale: true,
      _staleNoteZh: reasonZh || '',
      _staleNoteEn: reasonEn || '',
    }))
  }

  const runComposeTask = (modeKey, fn, label) => runTask(async (signal) => {
    try {
      await fn(signal)
    } catch (e) {
      if (!promptLabAborted(e) && !(signal && signal.aborted)) {
        markResultStale('本轮请求未成功，下方仍为上一轮结果。', 'This run failed; the output below is still from the previous run.')
      }
      throw e
    }
  }, label)

  const finishResult = (r, doneMsg, metaMode, attach) => {
    if (!r || typeof r !== 'object') throw new Error(t('服务返回为空', 'Empty response'))
    if (typeof showResult === 'function') {
      const extra = {
        _uiMode: metaMode || activeTab,
        _uiTab: activeTab,
        _uiFamily: family,
        _uiFamilyLabel: famMeta && famMeta.label ? String(famMeta.label) : String(r.familyLabel || family),
        _stale: false,
        _staleNoteZh: '',
        _staleNoteEn: '',
      }
      // 仅内存附带本次提交的画布 key / 图片引用（供过期提醒与预览叠加），不写入任何持久化存储。
      if (attach && attach.key !== undefined) extra._uiLayoutKey = String(attach.key || '')
      if (attach && attach.layoutPreview) extra.layoutPreview = attach.layoutPreview
      if (attach && attach.imageId !== undefined) extra._uiRevImageId = String(attach.imageId || '')
      showResult(Object.assign({}, r, extra))
    }
    say(doneMsg)
  }

  const doGen = () => runComposeTask('gen', async (signal) => {
    if (!String(d.idea || '').trim()) throw new Error(t('请填写需求描述', 'Enter a description'))
    const bboxOn = isMoss && d.genBboxStyle === true
    const payload = Object.assign({
      mode: 'gen',
      family,
      brief: d.idea || '',
      base: d.base || '',
      ...(bboxOn ? { bboxStyle: true } : {}),
      composition,
      artIntensity,
      hardNote,
      cabinetSelection: cabinetSelection(),
    }, modelOptions())
    let attach = null
    if (bboxOn) {
      const sub = canvasSubmission('gen', null)
      if (sub && sub.error) throw new Error(sub.error)
      if (sub && sub.canvas) payload.layoutCanvas = sub.canvas
      attach = { key: sub ? sub.key : '' }
    }
    const r = await api('compose', payload, signal)
    finishResult(r, t('生成完成', 'Generation completed'), 'gen', attach)
  }, t('正在生成提示词…', 'Generating prompt…'))

  const doRefine = () => runComposeTask('refine', async (signal) => {
    if (!String(d.positive || '').trim()) throw new Error(t('请先填写待润色的原始提示词', 'Enter the source prompt to refine'))
    const r = await api('compose', Object.assign({
      mode: 'refine',
      family,
      source: d.positive || '',
      base: d.refBase || '',
      composition,
      artIntensity,
      hardNote,
      cabinetSelection: cabinetSelection(),
    }, modelOptions()), signal)
    finishResult(r, t('润色完成', 'Refinement completed'), 'refine')
  }, t('正在润色提示词…', 'Refining prompt…'))

  const doIterate = () => runComposeTask('iterate', async (signal) => {
    if (!String(d.positive || '').trim()) throw new Error(t('请先填写当前提示词', 'Enter the current prompt'))
    if (!String(d.feedback || '').trim()) throw new Error(t('请填写本轮修改要求', 'Enter the requested changes'))
    const payload = Object.assign({
      mode: 'iterate',
      family,
      positive: d.positive || '',
      feedback: d.feedback || '',
      artIntensity,
      hardNote,
      ...(iterCabIds.length ? { cabinetSelection: cabinetSelectionFor(iterCabIds, iterCabModes) } : {}),
    }, modelOptions(), canvasApi()?.iterationOptions(iterLayout, iterLocked))
    if (d.imageAssist) {
      if (!iterImg || !iterImg.b64) throw new Error(t('请先在迭代页选择本轮图片，再启用图片辅助迭代', 'Select an iteration image before enabling image-assisted iteration'))
      payload.imageAssist = true
      payload.imageRole = d.imageRole || 'reference'
      payload.imageB64 = iterImg.b64
      if (iterImg.meta) payload.imageMeta = iterImg.meta
    }
    const r = await api('compose', payload, signal)
    finishResult(r, t('迭代完成', 'Iteration completed'), 'iterate')
  }, t('正在迭代提示词…', 'Iterating prompt…'))

  const doReverse = () => runComposeTask('reverse', async (signal) => {
    const engine = d.engine === 'vlm' || d.engine === 'wd14' ? d.engine : 'auto'
    const uploaded = revImg && revImg.b64 ? revImg : null
    const pathText = String(d.imgPath || '').trim()
    const payload = Object.assign({
      family,
      organize: d.organize !== false,
      artIntensity,
      hardNote,
      engine,
      cabinetSelection: cabinetSelection(),
    }, modelOptions())
    const note = String(d.note || '').trim()
    if (note) payload.note = note
    const bboxOn = isMoss && d.revBboxStyle === true && engine !== 'wd14'
    if (bboxOn) payload.bboxStyle = true
    if (uploaded) {
      // 图片优先本机上传：即使同时填了路径也只发上传图，避免 path 与 imageB64 同传被拒。
      payload.imageB64 = uploaded.b64
      if (uploaded.meta) payload.imageMeta = uploaded.meta
    } else if (pathText) {
      if (engine !== 'wd14') {
        throw new Error(t('「/images/ 路径」仅支持「强制 WD14」；请改用上方本机上传图片。', 'The /images/ path only works with forced WD14; upload a local image above instead.'))
      }
      if (!wd14Ready) {
        throw new Error(t('WD14 未配置或已停用，无法用路径反推；请先在设置里配置 WD14，或上传本机图片。', 'WD14 is not configured or disabled, so path reverse is unavailable; configure WD14 in Settings or upload a local image.'))
      }
      if (!/^\/images\/[A-Za-z0-9._\-]+$/.test(pathText) || pathText.includes('..')) {
        throw new Error(t('路径必须形如 /images/xxx.jpg，且不能包含 ..', 'Path must look like /images/xxx.jpg and must not contain ..'))
      }
      payload.path = pathText
    } else {
      throw new Error(t('请先上传本机图片；若使用「强制 WD14」，也可填写 /images/ 路径', 'Upload a local image first; with forced WD14 you may also enter an /images/ path'))
    }
    const attach = { imageId: uploaded ? (uploaded.id || '') : '' }
    if (bboxOn) {
      const sub = canvasSubmission('reverse', uploaded ? uploaded.meta : null)
      if (sub && sub.error) throw new Error(sub.error)
      if (sub && sub.canvas) payload.layoutCanvas = sub.canvas
      attach.key = sub ? sub.key : ''
      if (uploaded) {
        const m = uploaded.meta || {}
        attach.layoutPreview = {
          imageId: uploaded.id || '',
          key: sub ? sub.key : '',
          fit: sub && sub.canvas ? String(sub.canvas.fit || 'contain') : 'contain',
          sourceWidth: Number(m.originalWidth || m.imageWidth || 0) || 0,
          sourceHeight: Number(m.originalHeight || m.imageHeight || 0) || 0,
        }
      }
    }
    const r = await api('reverse', payload, signal)
    finishResult(r, t('反推完成', 'Reverse completed'), 'reverse', attach)
  }, t('正在反推图片…', 'Reversing image…'))

  const doAssemble = () => runComposeTask('assemble', async (signal) => {
    const brief = [d.idea || '', d.base || ''].filter(Boolean).join('\n')
    if (!brief.trim()) throw new Error(t('请填写画面描述', 'Enter a scene description'))
    const r = await api('nibbles/assemble', { brief }, signal)
    finishResult(r, t('本地编排完成', 'Local assembly completed'), 'assemble')
  }, t('正在本地编排…', 'Assembling locally…'))

  const doConvert = () => runComposeTask('convert', async (signal) => {
    const source = String(d.positive || '')
    if (!source.trim()) throw new Error(t('请填写 NAI 提示词', 'Enter a NAI prompt'))
    const profile = d.naiProfile === 'sd' ? 'sd' : 'native'
    const r = await api('nibbles/convert', { source, profile }, signal)
    finishResult(r, t('标签转换完成', 'Tag conversion completed'), 'convert')
  }, t('正在转换标签…', 'Converting tags…'))

  // ── 渲染：顶部模型族 ────────────────────────────────────────────────────
  const renderFamilyCard = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('目标模型族', 'Target model family')),
    families.length
      ? h('div', { className: 'pl-row' }, families.map((f) => {
        const active = f.id === family
        return h('button', {
          key: f.id,
          type: 'button',
          className: active ? 'pl-primary' : undefined,
          'aria-pressed': active,
          disabled: isBusy,
          onClick: () => setDraft({ family: f.id }),
        }, f.label ? String(f.label) : String(f.id))
      }))
      : h('div', { className: 'pl-muted' }, t('未读取到模型族配置。', 'No model family configuration loaded.')))

  // ── 渲染：画面设计 ──────────────────────────────────────────────────────
  const renderDesignCard = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('画面设计', 'Art direction')),
    h('div', { className: 'pl-field' },
      h('label', null, t('构图偏好', 'Composition preference')),
      h('select', {
        value: COMPOSITIONS.some((c) => c[0] === composition) ? composition : 'auto',
        disabled: isBusy || (activeTab !== 'gen' && activeTab !== 'refine'),
        onChange: (e) => setDraft({ composition: e.target.value }),
      }, COMPOSITIONS.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))),
    isMoss ? h('div', { className: 'pl-field' },
      h('label', null, t('艺术强度', 'Art intensity')),
      h('select', {
        value: artIntensity,
        disabled: isBusy,
        onChange: (e) => setDraft({ artIntensity: e.target.value }),
      }, ART_INTENSITIES.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))) : null,
    h('div', { className: 'pl-muted' }, t(
      '生成与润色按题材设计焦点、光色和材质。明确的动作、机位与画幅优先；反推保留原图，迭代按反馈修改。',
      'Generation and refinement design focus, light, color and materials for the subject. Explicit action, camera and aspect ratio take priority; reverse keeps the original image, and iteration follows the feedback.')))

  // ── 渲染：提示词柜选择 ──────────────────────────────────────────────────
  const renderCabinetCard = () => {
    if (activeTab === 'iterate') {
      const rows = cabList.map((entry) => {
        const order = iterCabIds.indexOf(entry.id)
        const checked = order >= 0
        const mode = iterCabModeOf(entry)
        return h('div', { key: 'iter-cab-' + entry.id, className: 'pl-row' },
          h('label', { className: 'pl-check', title: entry.text ? String(entry.text) : '' },
            h('input', {
              type: 'checkbox',
              checked,
              disabled: isBusy,
              onChange: (e) => toggleIterCab(entry, e.target.checked),
            }),
            ' ',
            (checked ? (order + 1) + '. ' : '') + String(entry.name || entry.id)),
          checked ? h('div', { className: 'pl-row' },
            h('button', {
              type: 'button', className: mode === 'blend' ? 'pl-primary' : undefined,
              'aria-pressed': mode === 'blend', disabled: isBusy,
              onClick: () => setIterCabMode(entry, 'blend'),
            }, t('融合', 'Blend')),
            h('button', {
              type: 'button', className: mode === 'prefix' ? 'pl-primary' : undefined,
              'aria-pressed': mode === 'prefix', disabled: isBusy,
              onClick: () => setIterCabMode(entry, 'prefix'),
            }, t('前置', 'Prefix')))
            : null)
      })
      return h('div', { className: 'pl-card pl-stack' },
        h('div', { className: 'pl-row' },
          h('h3', null, t('本轮迭代素材', 'Iteration materials')),
          h('button', {
            type: 'button', className: 'pl-small', disabled: isBusy,
            onClick: () => { if (typeof go === 'function') go('vault') },
          }, t('管理提示词柜', 'Manage cabinet'))),
        h('div', { className: 'pl-muted' }, t(
          '默认不使用提示词柜；仅勾选的条目会按勾选顺序用于本轮迭代。融合/前置设置与生成、润色分开保存。',
          'The prompt cabinet is off by default; only checked entries are used in this iteration, in the order checked. Blend/prefix settings are saved separately from generation and refinement.')),
        cabList.length
          ? h('div', { className: 'pl-stack pl-scroll' }, rows)
          : (cabinetLoading
            ? h('div', { className: 'pl-muted' }, t('正在加载提示词柜…', 'Loading prompt cabinet…'))
            : (cabinetError
              ? h('div', { className: 'pl-warn' }, t('提示词柜读取失败：', 'Failed to load prompt cabinet: ') + cabinetError)
              : h('div', { className: 'pl-muted' }, t('还没有条目，可点右上角「管理提示词柜」添加。', 'No entries yet. Click "Manage cabinet" above to add some.')))))
    }
    const selectedBar = cabIds.length
      ? h('div', { className: 'pl-sel-bar', role: 'region', 'aria-label': t('已选条目顺序', 'Selected entry order') },
        h('span', { className: 'pl-muted' }, t('已选顺序：', 'Order: ')),
        cabIds.map((id, idx) => {
          const entry = cabList.find((e) => e.id === id)
          if (!entry) return null
          const name = String(entry.name || entry.id)
          const isOver = dragSelOver && dragSelOver.id === id
          const cls = 'pl-sel-chip'
            + (dragSelId === id ? ' pl-dragging' : '')
            + (isOver ? (dragSelOver.after ? ' pl-drop-after' : ' pl-drop-before') : '')
          return h('div', {
            key: 'sel-' + id,
            className: cls,
            draggable: !isBusy && cabIds.length > 1,
            onDragStart: (e) => {
              setDragSelId(id)
              if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id) }
            },
            onDragOver: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const rect = e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : { left: 0, width: 1 }
              const after = (e.clientX - rect.left) > rect.width / 2
              setDragSelOver({ id, after })
            },
            onDragLeave: () => { if (dragSelOver && dragSelOver.id === id) setDragSelOver(null) },
            onDrop: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const after = !!(dragSelOver && dragSelOver.id === id && dragSelOver.after)
              const from = dragSelId
              setDragSelId(null)
              setDragSelOver(null)
              dropCabSelected(from, id, after)
            },
            onDragEnd: () => { setDragSelId(null); setDragSelOver(null) },
          },
          h('span', { title: name }, (idx + 1) + '. ' + name),
          h('button', { type: 'button', disabled: isBusy || idx === 0, 'aria-label': t('前移已选 ', 'Move selected earlier ') + name, onClick: () => moveCabSelected(id, -1) }, '←'),
          h('button', { type: 'button', disabled: isBusy || idx === cabIds.length - 1, 'aria-label': t('后移已选 ', 'Move selected later ') + name, onClick: () => moveCabSelected(id, 1) }, '→'),
          h('button', { type: 'button', disabled: isBusy, 'aria-label': t('取消勾选 ', 'Uncheck ') + name, onClick: () => toggleCab(entry, false) }, '×'))
        }))
      : null
    const rows = cabList.map((entry) => {
      const order = cabIds.indexOf(entry.id)
      const checked = order >= 0
      const mode = cabModeOf(entry)
      return h('div', { key: 'cab-' + entry.id, className: 'pl-row' },
        h('label', { className: 'pl-check', title: entry.text ? String(entry.text) : '' },
          h('input', { type: 'checkbox', checked, disabled: isBusy, onChange: (e) => toggleCab(entry, e.target.checked) }),
          ' ',
          (order < 0 ? '' : (order + 1) + '. ') + String(entry.name || entry.id)),
        h('button', {
          type: 'button',
          className: mode === 'blend' ? 'pl-primary' : undefined,
          'aria-pressed': mode === 'blend',
          disabled: isBusy,
          onClick: () => setCabMode(entry, 'blend'),
        }, t('融合', 'Blend')),
        h('button', {
          type: 'button',
          className: mode === 'prefix' ? 'pl-primary' : undefined,
          'aria-pressed': mode === 'prefix',
          disabled: isBusy,
          onClick: () => setCabMode(entry, 'prefix'),
        }, t('前置', 'Prefix')))
    })
    return h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-row' },
        h('h3', null, t('提示词柜', 'Prompt cabinet')),
        h('button', {
          type: 'button',
          className: 'pl-small',
          disabled: isBusy,
          onClick: () => { if (typeof go === 'function') go('vault') },
        }, t('管理提示词柜', 'Manage cabinet'))),
      selectedBar,
      cabList.length
        ? h('div', { className: 'pl-stack pl-scroll' }, rows)
        : (cabinetLoading
          ? h('div', { className: 'pl-muted' }, t('正在加载提示词柜…', 'Loading prompt cabinet…'))
          : (cabinetError
            ? h('div', { className: 'pl-warn' }, t('提示词柜读取失败：', 'Failed to load prompt cabinet: ') + cabinetError)
            : h('div', { className: 'pl-muted' }, t('还没有条目，可点右上角「管理提示词柜」添加。', 'No entries yet. Click "Manage cabinet" above to add some.')))),
      h('div', { className: 'pl-muted' }, t('勾选后可在上方调整生效顺序；永久排序请点右上角「管理提示词柜」。融合交给模型改写，前置按已选顺序原样插入开头；选择在创作与资料库之间共用并随草稿保留。', 'Adjust checked order above; click "Manage cabinet" to change permanent order. Blend lets the model rewrite them; Prefix inserts them verbatim at the start in checked order.')))
  }

  // ── 渲染：相机角度（折叠卡片）────────────────────────────────────────────
  const renderCameraCard = () => {
    if (!camCfg) return null
    const azMap = camCfg.方位 && typeof camCfg.方位 === 'object' ? camCfg.方位 : {}
    const elMap = camCfg.仰俯 && typeof camCfg.仰俯 === 'object' ? camCfg.仰俯 : {}
    const distMap = camCfg.景别 && typeof camCfg.景别 === 'object' ? camCfg.景别 : {}
    const groups = camCfg.补充 && Array.isArray(camCfg.补充.groups) ? camCfg.补充.groups.filter((g) => g && g.id) : []
    const degText = (n) => (n > 0 ? '+' : '') + n + '°'
    const elLabel = elMap[String(camElevation)] && elMap[String(camElevation)].label
      ? elMap[String(camElevation)].label : ''
    const distLabel = distMap[camDistance] && distMap[camDistance].label
      ? distMap[camDistance].label : camDistance
    const camRead = [
      t('方位 ', 'Azimuth ') + camAzimuth + '°',
      elLabel ? elLabel + ' ' + degText(camElevation) : degText(camElevation),
      distLabel,
    ].join(' · ')
    const conflictSep = t('；', '; ')
    const camFull = camText + (camConflicts.length ? (camText ? '\n' : '') + '⚠ ' + camConflicts.join(conflictSep) : '')

    const body = h('div', { className: 'pl-stack' },
      h('div', { className: 'pl-field' },
        h('label', null, t('方位（水平）', 'Azimuth (horizontal)')),
        h('div', { className: 'pl-row' }, AZIMUTHS.map((a) => {
          const entry = azMap[String(a)]
          const label = entry && entry.label ? String(entry.label) : a + '°'
          const active = Number(camAzimuth) === a
          return h('button', {
            key: 'az-' + a,
            type: 'button',
            className: active ? 'pl-primary' : undefined,
            'aria-pressed': active,
            onClick: () => updateCam({ azimuth: a }),
          }, label)
        }))),
      h('div', { className: 'pl-field' },
        h('label', null, t('仰俯', 'Elevation')),
        h('div', { className: 'pl-row' }, Object.keys(elMap).filter((k) => k !== '_comment').map((k) => {
          const value = Number(k)
          const entry = elMap[k]
          const label = entry && entry.label ? String(entry.label) : k
          const active = Number(camElevation) === value
          return h('button', {
            key: 'el-' + k,
            type: 'button',
            className: active ? 'pl-primary' : undefined,
            'aria-pressed': active,
            onClick: () => updateCam({ elevation: value }),
          }, label + ' ' + degText(value))
        }))),
      h('div', { className: 'pl-field' },
        h('label', null, t('景别', 'Shot distance')),
        h('div', { className: 'pl-row' }, Object.entries(distMap).filter(([k]) => k !== '_comment').map(([k, v]) => {
          const label = (v && v.native ? '●' : '○') + (v && v.hot ? '★' : '') + ((v && v.label) || k)
          const active = camDistance === k
          return h('button', {
            key: 'dist-' + k,
            type: 'button',
            className: active ? 'pl-primary' : undefined,
            'aria-pressed': active,
            onClick: () => updateCam({ distance: k }),
          }, label)
        }))),
      groups.map((g) => {
        const cur = Array.isArray(camExtras[g.id]) ? camExtras[g.id] : []
        const gItems = (Array.isArray(g.items) ? g.items.slice() : [])
          .filter((it) => it && it.tag)
          .sort((a, b) => (b.hot ? 1 : 0) - (a.hot ? 1 : 0))
        return h('div', { key: 'cam-group-' + g.id, className: 'pl-field' },
          h('label', null, String(g.label || g.id) + (g.multi ? t('（多选）', ' (multi)') : t('（单选）', ' (single)'))),
          h('div', { className: 'pl-row' }, gItems.map((it) => {
            const tag = String(it.tag)
            const active = cur.includes(tag)
            const label = (it.hot ? '★' : '') + (it.label || tag) + (it.elevationConflict ? ' ⚠' : '')
            const onClick = () => {
              const picked = active ? cur.filter((x) => x !== tag) : (g.multi ? cur.concat([tag]) : [tag])
              const nextExtras = Object.assign({}, camExtras, { [g.id]: picked })
              updateCam({ extras: nextExtras })
            }
            return h('button', {
              key: 'cam-item-' + g.id + '-' + tag,
              type: 'button',
              title: it.alias ? String(it.alias) : tag,
              className: active ? 'pl-primary' : undefined,
              'aria-pressed': active,
              onClick,
            }, label)
          })))
      }),
      camText ? h('div', { className: 'pl-result pl-grow' }, camText) : null,
      camConflicts.length
        ? h('div', { className: 'pl-warn' }, '⚠ ' + camConflicts.join(conflictSep))
        : null,
      camError ? h('div', { className: 'pl-error', role: 'alert' }, camError) : null,
      h('div', { className: 'pl-row' },
        h('button', {
          type: 'button',
          disabled: !camFull,
          onClick: () => { if (camFull && typeof copy === 'function') copy(camFull) },
        }, t('复制机位', 'Copy camera text')),
        h('button', {
          type: 'button',
          disabled: !camText || isBusy,
          onClick: insertCameraText,
        }, t('插入到输入', 'Insert into input'))),
      h('div', { className: 'pl-field' },
        h('label', null, t('从提示词读取机位', 'Read camera from a prompt')),
        h('div', { className: 'pl-row' },
          h('input', {
            type: 'text',
            className: 'pl-grow',
            value: camImport,
            placeholder: t('粘贴含机位描述的提示词', 'Paste a prompt containing camera wording'),
            onChange: (e) => setCamImport(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); loadCameraFromPrompt() } },
          }),
          h('button', { type: 'button', disabled: isBusy, onClick: loadCameraFromPrompt }, t('读取机位', 'Read camera')))))

    return promptLabCollapsibleCard('pl-camera-panel', t('相机角度', 'Camera angles'), camRead, openCam, () => setOpenCam((v) => !v), body)
  }

  // ── 渲染：高级（折叠卡片：模型 / 思考强度 / 额外要求）────────────────────
  const renderAdvancedCard = () => {
    const effortEntry = EFFORTS.find((e) => e[0] === currentEffort) || EFFORTS[0]
    const summary = (currentModel || t('未选择模型', 'No model')) + ' · ' + t(effortEntry[1], effortEntry[2])
    const body = h('div', { className: 'pl-stack' },
      h('div', { className: 'pl-field' },
        h('label', null, t('文本模型', 'Text model')),
        models.length
          ? h('select', { value: currentModel, onChange: (e) => setDraft({ model: e.target.value }) },
            !currentModel || !models.some((m) => m.id === currentModel)
              ? h('option', { key: 'current-model', value: currentModel }, currentModel || t('（未选择）', '(None selected)'))
              : null,
            models.map((m) => h('option', { key: m.id, value: m.id }, (m.label ? m.label + ' · ' : '') + m.id)))
          : h('select', { value: '', disabled: true },
            h('option', { value: '' }, t('（未配置模型，去「设置」里添加）', '(No model configured; add one in Settings)')))),
      h('div', { className: 'pl-field' },
        h('label', null, t('文本模型思考强度', 'Text model reasoning effort')),
        h('select', { value: currentEffort, onChange: (e) => setDraft({ effort: e.target.value }) },
          EFFORTS.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))),
      h('div', { className: 'pl-field' },
        h('label', null, t('额外要求（会并入系统提示）', 'Extra requirements (added to the system prompt)')),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: d.hardNote || '',
          placeholder: t('例：不要出现任何建筑', 'e.g. Do not include any buildings'),
          onChange: (e) => setDraft({ hardNote: e.target.value }),
        })))
    return promptLabCollapsibleCard('pl-advanced-panel', t('高级', 'Advanced'), summary, openAdv, () => setOpenAdv((v) => !v), body)
  }

  // ── 渲染：结果（复制 / 传递 / 引擎信息 / 长度与预算 / notes）───────────────
  const renderResultCard = () => {
    const r = result && typeof result === 'object' ? result : null
    const pos = r ? String(r.positive || '') : ''
    const len = r && r.length && typeof r.length === 'object' ? r.length : null
    const params = r && r.params && typeof r.params === 'object' ? r.params : {}
    const notes = r && Array.isArray(r.notes)
      ? r.notes.filter((n) => n !== null && n !== undefined && String(n).trim())
      : []
    const isBbox = !!(r && (r.bboxStyle === true || r.layoutLocked === true))
    const cApi = canvasApi()
    const curRevId = revImg && revImg.id ? String(revImg.id) : ''
    const curRevUrl = revImg && revImg.dataUrl ? String(revImg.dataUrl) : ''
    let pv = null
    if (r && cApi && typeof cApi.preview === 'function') {
      const image = r.layoutPreview && isMoss && d.revBboxStyle === true && d.engine !== 'wd14'
        ? { id: curRevId, dataUrl: curRevUrl, key: canvasInfoOf('reverse')?.key } : null
      try { pv = cApi.preview(r, !isZh, image) } catch (e) { pv = null }
    }

    const body = []
    if (isBbox && !pv) {
      body.push(h('div', { key: 'preview-unavailable', className: 'pl-muted', role: 'status' },
        r.layoutLocked && !r.layout
          ? t('已保留原框。缺少画布尺寸，暂不能预览；仍可复制正向。', 'Original boxes kept. Canvas size is unknown, so only the prompt is available to copy.')
          : t('布局文本仍可复制；预览仅在 Layout 结构和边界校验通过时显示。',
          'The Layout text is still available; preview appears only when structure and bounds validate.')))
    }
    if (!r) {
      body.push(h('div', { key: 'empty', className: 'pl-muted' }, t('填好下方输入或选择图片后运行，结果会显示在这里。', 'Fill in the input below or choose an image, then run the task to see the result here.')))
    } else {
      const resTab = r._uiTab || (r.mode === 'reverse' ? 'reverse' : (r.mode || ''))
      const resMode = r._uiMode || resTab
      const resModePair = MODE_LABELS[resMode] || null
      const resFamily = r._uiFamily || r.family || ''
      const resFamLabel = r._uiFamilyLabel || r.familyLabel || resFamily
      if (resModePair || resFamLabel) {
        const srcText = [
          resModePair ? t(resModePair[0], resModePair[1]) : '',
          resFamLabel ? t('族：', 'Family: ') + resFamLabel : '',
        ].filter(Boolean).join(' · ')
        body.push(h('div', { key: 'provenance', className: 'pl-muted' }, t('结果来源：', 'Result source: ') + srcText))
      }
      const tabChanged = !!(resTab && resTab !== activeTab)
      const famChanged = !!(resFamily && resFamily !== family)
      const selectedBbox = activeTab === 'gen' ? d.genBboxStyle === true : d.revBboxStyle === true && d.engine !== 'wd14'
      const resKey = r._uiLayoutKey !== undefined && r._uiLayoutKey !== null
        ? String(r._uiLayoutKey)
        : (r.layoutPreview && r.layoutPreview.key
          ? String(r.layoutPreview.key)
          : (r.layoutKey !== undefined && r.layoutKey !== null ? String(r.layoutKey) : ''))
      const curInfo = isMoss && (resMode === 'gen' || resMode === 'reverse') ? canvasInfoOf(resMode) : null
      const curKey = curInfo && curInfo.key !== undefined && curInfo.key !== null ? String(curInfo.key) : ''
      const layoutChanged = !!(isMoss && (resMode === 'gen' || resMode === 'reverse') && resKey && curKey && resKey !== curKey)
      const revImageChanged = !!(resMode === 'reverse' && r._uiRevImageId !== undefined && String(r._uiRevImageId || '') !== curRevId)
      if (r._stale) {
        body.push(h('div', { key: 'stale-run', className: 'pl-warn', role: 'status' },
          t(r._staleNoteZh || '下方仍为上一轮结果。', r._staleNoteEn || 'The output below is still from the previous run.')))
      } else if (tabChanged || famChanged) {
        body.push(h('div', { key: 'stale-mismatch', className: 'pl-warn', role: 'status' },
          t('注意：已切换模式或模型族，下方仍是上一轮结果（', 'Note: mode or family changed; the output below is from the previous run (')
          + [resModePair ? t(resModePair[0], resModePair[1]) : '', resFamLabel].filter(Boolean).join(' · ')
          + t('），重新运行后更新。', '). Run again to update.')))
      } else if (revImageChanged) {
        body.push(h('div', { key: 'stale-image', className: 'pl-warn', role: 'status' },
          t('反推图片已更换，下方仍是上一张图的结果，重新运行后更新。', 'The reverse image changed; the output below still belongs to the previous image. Run again to update.')))
      } else if (activeTab === 'reverse' && d.engine === 'wd14' && isBbox) {
        body.push(h('div', { key: 'stale-wd14', className: 'pl-warn', role: 'status' },
          t('反推引擎已切换到 WD14，下方仍是上次的 bbox 结果，重新运行后更新。', 'The reverse engine is now WD14; the output below is still the previous bbox result. Run again to update.')))
      } else if (isMoss && ['gen', 'reverse'].includes(resMode) && selectedBbox !== isBbox) {
        body.push(h('div', { key: 'stale-bbox', className: 'pl-warn', role: 'status' },
          t('bbox 开关已更改。下方仍是上次结果，重新运行后更新。', 'The bbox switch changed. Run again to update the previous result below.')))
      } else if (layoutChanged) {
        body.push(h('div', { key: 'stale-canvas', className: 'pl-warn', role: 'status' },
          t('画布设置已更改，下方仍是上次画布的结果，重新运行后更新。', 'Canvas settings changed; the output below still uses the previous canvas. Run again to update.')))
      }
      // 引擎信息（反推）
      if (r.engine === 'vlm') {
        body.push(h('div', { key: 'engine', className: 'pl-muted' }, t(
          '✓ VLM 反推（' + (r.vlmModel || '') + '，' + (r.vlmMs || 0) + 'ms）',
          '✓ VLM reverse (' + (r.vlmModel || '') + ', ' + (r.vlmMs || 0) + ' ms)')))
      } else if (r.engine === 'wd14') {
        const ratingZh = r.rating ? '，安全档 ' + r.rating : ''
        const ratingEn = r.rating ? ', rating ' + r.rating : ''
        body.push(h('div', { key: 'engine', className: 'pl-warn' }, t(
          'WD14 降级（' + (r.wd14Ms || 0) + 'ms，' + (r.wd14Count || 0) + ' 标签' + ratingZh + '）',
          'WD14 fallback (' + (r.wd14Ms || 0) + ' ms, ' + (r.wd14Count || 0) + ' tags' + ratingEn + ')')))
      }

      body.push(h('label', { key: 'pos-label' }, t('正向提示词', 'Positive prompt')))
      body.push(pos
        ? h('div', { key: 'pos', className: 'pl-result pl-grow' }, pos)
        : h('div', { key: 'pos-empty', className: 'pl-muted' }, t('（无正向内容）', '(No positive content)')))

      // 只标注当前结果，不用已切换的草稿状态判断格式。
      if (isBbox) {
        body.push(h('div', { key: 'bbox-note', className: 'pl-muted' }, t(
          'MOSS Layout JSON · abs_centralized / yxyx · 复制正向即可使用。',
          'MOSS Layout JSON · abs_centralized / yxyx · copy the positive prompt to use it.')))
      } else if (len && len.words) {
        const trimmed = pos.trim()
        const paras = trimmed && !trimmed.startsWith('{')
          ? trimmed.split(/\n\s*\n/).filter(Boolean).length : 0
        const words = len.words
        const value = len.value !== undefined && len.value !== null ? len.value : 0
        let line = t('正文 ' + words + ' 词 / 约 ' + value + ' token', 'Body: ' + words + ' words / approx. ' + value + ' tokens')
        if (paras > 1) line += ' · ' + t(paras + ' 段', paras + ' paragraphs')
        body.push(h('div', { key: 'len', className: 'pl-muted' }, line))
      }
      if (!isBbox && len) {
        const budget = len.budget && typeof len.budget === 'object' ? len.budget : null
        const enforced = !!(len.enforced || (budget && budget.enforced))
        const target = len.targetMax !== undefined && len.targetMax !== null
          ? len.targetMax
          : (budget && budget.targetMax !== undefined && budget.targetMax !== null ? budget.targetMax : null)
        const hard = len.hardMax !== undefined && len.hardMax !== null
          ? len.hardMax
          : (budget && budget.hardMax !== undefined && budget.hardMax !== null ? budget.hardMax : null)
        let budgetLine = ''
        let budgetWarn = false
        if (enforced && target !== null) {
          const value = Number(len.value) || 0
          const tgt = Number(target)
          const over = value > tgt
          const head = len.headroomWords !== undefined && len.headroomWords !== null
            ? Number(len.headroomWords) : Math.max(0, Math.floor((tgt - value) / 1.45))
          budgetLine = t('迭代预算：约 ' + value + ' / ' + tgt + ' token，剩余约 ' + head + ' 词',
            'Iteration budget: approx. ' + value + ' / ' + tgt + ' tokens, about ' + head + ' words left')
            + (over ? t('（已超出）', ' (over budget)') : t('（未超出）', ' (within budget)'))
          budgetWarn = over
        } else if (target !== null) {
          const value = Number(len.value) || 0
          const tgt = Number(target)
          budgetLine = t('长度预算：约 ' + value + ' / ' + tgt + ' token',
            'Length budget: approx. ' + value + ' / ' + tgt + ' tokens')
          if (hard !== null && Number(hard) !== tgt) {
            budgetLine += t('，告警线 ' + hard, ', warning at ' + hard)
          }
          if (len.over) { budgetLine += t('（超长）', ' (over limit)'); budgetWarn = true }
          else if (len.warn) { budgetLine += t('（偏长）', ' (long)'); budgetWarn = true }
        }
        if (budgetLine) body.push(h('div', { key: 'budget', className: budgetWarn ? 'pl-warn' : 'pl-muted' }, budgetLine))
      }

      // 复制 / 传递
      const copyPos = () => { if (pos && typeof copy === 'function') copy(pos) }
      const copyFull = () => { if (pv && pv.full && typeof copy === 'function') copy(pv.full) }
      // 结果画布预览：按目标比例绘制 bbox 矩形、序号与文字图例；反推可叠加本次对应原图。
      if (pv) {
        const num = (v) => {
          const n = Number(v)
          if (Number.isFinite(n) && n > 0) return n
          const f = parseFloat(String(v))
          return Number.isFinite(f) && f > 0 ? f : 0
        }
        const pw = num(pv.width)
        const ph = num(pv.height)
        const ratio = pw > 0 && ph > 0 ? (pw + ' / ' + ph) : '1 / 1'
        const pct = (v) => {
          const n = Number(v)
          return (Number.isFinite(n) ? n : 0) + '%'
        }
        const boxColor = (i) => 'hsl(' + ((i * 67 + 210) % 360) + ' 72% 45%)'
        const ov = pv.overlay
        const boxes = Array.isArray(pv.boxes) ? pv.boxes : []
        const rtW = pv.width
        const rtH = pv.height
        body.push(h('div', { key: 'preview', className: 'pl-preview' },
          h('div', { className: 'pl-canvas-meta' },
            h('span', null, t('画布 ', 'Canvas '), h('strong', null, String(rtW) + '×' + String(rtH))),
            h('span', null, t('元素 ', 'Elements '), h('strong', null, String(boxes.length))),
            h('span', { className: 'pl-canvas-chip pl-canvas-chip-ok' }, t('校验通过', 'Valid')),
            pv.summary ? h('span', null, String(pv.summary)) : null),
          h('div', { className: 'pl-preview-stage', 'aria-hidden': true, style: { aspectRatio: ratio, width: 'min(100%, 360px, ' + Math.max(1, Math.round(480 * pw / ph)) + 'px)' } },
            ov
              ? h('img', {
                className: 'pl-preview-bg',
                src: curRevUrl,
                alt: '',
                style: { left: pct(ov.left), top: pct(ov.top), width: pct(ov.width), height: pct(ov.height) },
              })
              : null,
            boxes.map((b, i) => h('div', {
              key: 'pv-box-' + i,
              className: 'pl-preview-box',
              style: { left: pct(b.left), top: pct(b.top), width: pct(b.width), height: pct(b.height), color: boxColor(i) },
            }, h('span', { className: 'pl-preview-box-num' }, String(i + 1))))),
          boxes.length
            ? h('div', { className: 'pl-preview-legend' }, boxes.map((b, i) => h('div', { key: 'pv-lg-' + i, className: 'pl-preview-legend-item' },
              h('span', { className: 'pl-preview-legend-num', style: { background: boxColor(i) } }, String(i + 1)),
              h('span', { className: 'pl-preview-legend-text' },
                b.label ? h('span', { className: 'pl-preview-legend-label' }, String(b.label)) : null,
                String(b.caption || '')))))
            : h('div', { className: 'pl-muted' }, t('此 Layout 没有可显示的框。', 'This layout has no boxes to display.'))))
      }
      const toRefine = () => {
        setDraft({ positive: pos })
        if (typeof go === 'function') go('refine')
        say(t('已带到润色', 'Moved to Refine'))
      }
      const toIterate = () => {
        setIterationInput(pos, true)
        if (typeof go === 'function') go('iterate')
        say(t('已带到迭代', 'Moved to Iterate'))
      }
      body.push(h('div', { key: 'actions', className: 'pl-row' },
        h('button', { key: 'copy', type: 'button', className: 'pl-primary', disabled: !pos, onClick: copyPos }, t('复制正向', 'Copy positive')),
        pv && pv.full
          ? h('button', {
            key: 'copy-full',
            type: 'button',
            onClick: copyFull,
            title: t('复制包含 width/height 的完整 Layout JSON', 'Copy the full Layout JSON including width/height'),
            'aria-label': t('复制完整 JSON（含 width 和 height）', 'Copy full JSON (including width and height)'),
          }, t('复制完整 JSON', 'Copy full JSON'))
          : null,
        h('button', { key: 'to-refine', type: 'button', disabled: !pos || isBusy, onClick: toRefine }, t('拿去润色', 'Send to Refine')),
        h('button', { key: 'to-iterate', type: 'button', disabled: !pos || isBusy, onClick: toIterate }, t('拿去迭代', 'Send to Iterate'))))

      // 参数摘要
      const kvParts = []
      const addKv = (key, zh, en, value) => {
        if (value === undefined || value === null || value === '') return
        kvParts.push(h('span', { key: 'kv-' + key, className: 'pl-muted' },
          t(zh, en) + ' ',
          h('strong', null, String(value))))
      }
      addKv('steps', 'steps', 'steps', params.steps || '-')
      addKv('cfg', 'cfg', 'cfg', params.cfg || '-')
      if (params.sampler) addKv('sampler', 'sampler', 'sampler', params.sampler)
      if (params.shift !== undefined && params.shift !== null && params.shift !== '') addKv('shift', 'shift', 'shift', params.shift)
      if (params.slg !== undefined && params.slg !== null && params.slg !== '') addKv('SLG', 'SLG', 'SLG', params.slg)
      addKv('size', '尺寸', 'Size', params.size || '-')
      if (r.familyLabel) addKv('family', '族', 'Family', r.familyLabel)
      if (r.model) addKv('model', '模型', 'Model', r.model)
      if (r.wd14Ms) addKv('wd14', 'WD14', 'WD14', r.wd14Ms + 'ms')
      if (r.rating) addKv('rating', '安全档', 'Rating', r.rating)
      if (kvParts.length) body.push(h('div', { key: 'kv', className: 'pl-row' }, kvParts))

      if (notes.length) {
        body.push(h('div', { key: 'notes', className: 'pl-stack' }, notes.map((n, i) => {
          const text = String(n)
          const warn = /^\s*⚠/.test(text)
          return h('div', { key: 'note-' + i, className: warn ? 'pl-warn' : 'pl-muted' }, text)
        })))
      }
    }

    return h('div', { className: 'pl-card pl-stack' },
      h('h3', null, t('结果', 'Result')),
      body)
  }

  // ── 渲染：MOSS bbox 画布设置块（仅对应 bbox 开关开启时展开；生成/反推独立记忆）──
  const renderCanvasBlock = (kind) => {
    const c = canvasApi()
    if (!c) return null
    const settings = canvasSettingsOf(kind)
    if (!settings) return null
    const meta = canvasMetaOf(kind)
    const info = canvasInfoOf(kind, meta) || {}
    const isReverse = kind === 'reverse'
    const mode = settings.mode
    const isCustom = mode === 'custom'
    const dimText = (w, h) => {
      const a = w === undefined || w === null ? '' : String(w)
      const b = h === undefined || h === null ? '' : String(h)
      if (!a && !b) return t('自动', 'Auto')
      if (a && b) return a + ' × ' + b
      return a || b
    }
    const applyEdit = (action, value, forceCustom) => {
      const cur = canvasSettingsOf(kind)
      if (!cur) return
      let s = cur
      if (forceCustom && s.mode !== 'custom') s = c.edit(s, 'mode', 'custom', meta)
      const next = c.edit(s, action, value, meta)
      setDraft({ [canvasDraftKey(kind)]: next })
    }
    const modes = isReverse
      ? [['original', t('跟随原图', 'Follow original')], ['custom', t('自定义', 'Custom')]]
      : [['auto', t('自动', 'Auto')], ['custom', t('自定义', 'Custom')]]
    const fitOptions = [
      ['contain', t('保持构图（等比适配）', 'Keep composition (contain)')],
      ['recompose', t('智能重构图', 'Smart recompose')],
      ['stretch', t('强制拉伸', 'Stretch')],
    ]
    const metaBits = []
    if (isReverse && meta) {
      const ow = Number(meta.originalWidth || meta.imageWidth || 0) || 0
      const oh = Number(meta.originalHeight || meta.imageHeight || 0) || 0
      const iw = Number(meta.imageWidth || 0) || 0
      const ih = Number(meta.imageHeight || 0) || 0
      if (ow && oh) metaBits.push(h('span', { key: 'meta-orig' }, t('原图 ', 'Original '), h('strong', null, ow + '×' + oh)))
      if (iw && ih) metaBits.push(h('span', { key: 'meta-seen' }, t('识图 ', 'Input '), h('strong', null, iw + '×' + ih)))
    }
    metaBits.push(h('span', { key: 'meta-target' }, t('目标 ', 'Target '), h('strong', null,
      info.error ? t('无效', 'Invalid') : dimText(info.width, info.height))))
    const presets = c.presets && Array.isArray(c.presets) ? c.presets : []
    const targetText = info.error ? t('无效', 'Invalid') : dimText(info.width, info.height)
    return h('div', { className: 'pl-canvas-block' },
      h('div', { className: 'pl-canvas-head' },
        h('span', { className: 'pl-canvas-title' }, t('画布尺寸', 'Canvas size')),
        modes.map(([value, label]) => h('button', {
          key: 'canvas-mode-' + value,
          type: 'button',
          className: mode === value ? 'pl-primary' : undefined,
          'aria-pressed': mode === value,
          disabled: isBusy,
          onClick: () => applyEdit('mode', value, false),
        }, label)),
        h('span', { className: 'pl-canvas-chip' }, t('目标 ', 'Target ') + targetText)),
      h('div', { className: 'pl-canvas-meta' }, metaBits),
      h('div', { className: 'pl-canvas-fields' },
        h('label', { className: 'pl-canvas-axis' }, t('宽', 'Width'),
          h('input', {
            type: 'text',
            inputMode: 'numeric',
            value: isCustom ? (settings.width === undefined || settings.width === null ? '' : String(settings.width)) : String(info.width || ''),
            placeholder: info.width ? String(info.width) : t('自动', 'Auto'),
            disabled: isBusy || !isCustom,
            onChange: (e) => applyEdit('width', e.target.value, true),
          })),
        h('label', { className: 'pl-canvas-axis' }, t('高', 'Height'),
          h('input', {
            type: 'text',
            inputMode: 'numeric',
            value: isCustom ? (settings.height === undefined || settings.height === null ? '' : String(settings.height)) : String(info.height || ''),
            placeholder: info.height ? String(info.height) : t('自动', 'Auto'),
            disabled: isBusy || !isCustom,
            onChange: (e) => applyEdit('height', e.target.value, true),
          })),
        h('button', { type: 'button', disabled: isBusy, onClick: () => applyEdit('swap', null, true) }, t('⇄ 交换宽高', '⇄ Swap')),
        h('label', { className: 'pl-check' },
          h('input', {
            type: 'checkbox',
            checked: !!settings.locked,
            disabled: isBusy || !isCustom,
            onChange: (e) => applyEdit('locked', e.target.checked, false),
          }), ' ', t('锁定比例', 'Lock ratio'))),
      presets.length
        ? h('div', { className: 'pl-canvas-presets' },
          h('span', { className: 'pl-muted' }, t('快捷尺寸：', 'Presets: ')),
          presets.map((p) => {
            const pw = Array.isArray(p) ? p[0] : p && p.width
            const ph = Array.isArray(p) ? p[1] : p && p.height
            if (!pw || !ph) return null
            const activePreset = isCustom && Number(settings.width) === Number(pw) && Number(settings.height) === Number(ph)
            return h('button', {
              key: 'canvas-preset-' + pw + 'x' + ph,
              type: 'button',
              className: activePreset ? 'pl-primary' : undefined,
              'aria-pressed': activePreset,
              disabled: isBusy,
              onClick: () => applyEdit('preset', [Number(pw), Number(ph)], true),
            }, pw + '×' + ph)
          }))
        : null,
      info.different
        ? h('div', { className: 'pl-field' },
          h('label', null, t('与原图比例不同时的处理方式', 'When aspect ratio differs from the source')),
          h('select', {
            value: ['contain', 'recompose', 'stretch'].includes(settings.fit) ? settings.fit : 'contain',
            disabled: isBusy,
            onChange: (e) => applyEdit('fit', e.target.value, false),
          }, fitOptions.map(([value, label]) => h('option', { key: value, value }, label))))
        : null,
      info.suggestion
        ? h('button', {
          type: 'button',
          className: 'pl-suggest',
          disabled: isBusy,
          onClick: () => applyEdit('align', null, true),
        }, t(
          '建议改为 ' + info.suggestion[0] + '×' + info.suggestion[1] + '（点击应用，不会自动修改）',
          'Suggested ' + info.suggestion[0] + '×' + info.suggestion[1] + ' (click to apply; not changed automatically)'))
        : null,
      h('div', { className: 'pl-muted' }, t('宽高须为 16 的正整数倍；不合法时请修改或点击建议应用，不会自动改写输入。', 'Width and height must be positive multiples of 16; correct invalid input or click the suggestion to apply it. Input is never changed automatically.')),
      info.notice ? h('div', { className: 'pl-muted', role: 'status' }, String(info.notice)) : null,
      info.summary ? h('div', { className: 'pl-muted' }, String(info.summary)) : null,
      info.error
        ? h('div', { className: 'pl-error', role: 'status' }, String(info.error))
        : info.canvas
          ? h('div', { className: 'pl-ok', role: 'status' }, t('画布校验通过', 'Canvas valid'))
          : h('div', { className: 'pl-muted', role: 'status' }, t('自动模式：由服务按内容决定画布，不提交固定尺寸。', 'Auto mode: the service decides the canvas from the content; no fixed size is submitted.')))
  }

  const renderBboxSwitch = (key, wd14 = false) => {
    if (!isMoss) return null
    const checked = !wd14 && d[key] === true
    const hint = key === 'genBboxStyle'
      ? t('按需求和构图安排元素，输出单行 JSON（bbox_coord_space: abs_centralized，bbox_format: yxyx）。', 'Place elements from the brief and composition. Output single-line JSON (bbox_coord_space: abs_centralized, bbox_format: yxyx).')
      : wd14
        ? t('WD14 不提供坐标。请选择自动或强制 VLM。', 'WD14 has no boxes. Select Auto or Force VLM.')
        : t('按图片定位元素，输出单行 JSON（bbox_coord_space: abs_centralized，bbox_format: yxyx）。开启后只用 VLM，不降级到 WD14。', 'Use the image to produce single-line JSON (bbox_coord_space: abs_centralized, bbox_format: yxyx). VLM only, without WD14 fallback.')
    return h('div', { className: 'pl-field' },
      h('label', { className: 'pl-bbox-line' },
        h('span', null, t('MOSS bbox（Layout JSON）', 'MOSS bbox (Layout JSON)')),
        h('input', {
          type: 'checkbox', role: 'switch', className: 'pl-switch', checked,
          'aria-checked': checked, 'aria-description': hint, disabled: isBusy || wd14,
          onChange: (e) => setDraft({ [key]: e.target.checked }),
        }),
        h('span', { 'aria-hidden': true }, checked ? t('开启', 'On') : t('关闭', 'Off'))),
      h('div', { className: 'pl-muted' }, hint))
  }

  // ── 渲染：① 生成 ────────────────────────────────────────────────────────
  const renderGen = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('① 生成', '① Generate')),
    h('div', { className: 'pl-field' },
      h('label', null, t('需求描述', 'Description')),
      h('textarea', {
        className: 'pl-grow',
        rows: 4,
        value: d.idea || '',
        disabled: isBusy,
        placeholder: t('例：成年女性画家坐在画室，左手托调色板、右手握画笔，侧面窗光，水彩插画，偏置留白构图', 'e.g. An adult female painter sits in a studio, holding a palette in her left hand and a brush in her right, side window light, watercolor illustration, off-center negative-space composition'),
        onChange: (e) => setDraft({ idea: e.target.value }),
      })),
    isNibbles
      ? h('div', { className: 'pl-muted' },
        t('可直接在描述里加权，例如 ', 'You can add weights directly in the description, e.g. '),
        h('code', null, '[@artist1::1.5]'),
        ' / ',
        h('code', null, '[young girl:: 1.3]'),
        t('。', '.'))
      : null,
    h('div', { className: 'pl-field' },
      h('label', null, t('基底词 / 触发词（可选）', 'Base words / trigger tags (optional)')),
      h('input', {
        type: 'text',
        className: 'pl-grow',
        value: d.base || '',
        disabled: isBusy,
        placeholder: t('例：my_oc, blue dress', 'e.g. my_oc, blue dress'),
        onChange: (e) => setDraft({ base: e.target.value }),
      })),
    renderBboxSwitch('genBboxStyle'),
    isMoss && d.genBboxStyle === true ? renderCanvasBlock('gen') : null,
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', className: 'pl-primary', disabled: isBusy, onClick: doGen }, t('生成提示词', 'Generate prompt')),
      isNibbles
        ? h('button', {
          type: 'button',
          disabled: isBusy,
          onClick: doAssemble,
          title: t('保留输入正文，按 Noob2 默认格式编排，无需文本模型', 'Keep the input text and format it in the Noob2 default layout without a text model'),
        }, t('本地编排', 'Local assemble'))
        : null))

  // ── 渲染：② 润色 ────────────────────────────────────────────────────────
  const renderRefine = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('② 润色', '② Refine')),
    h('div', { className: 'pl-field' },
      h('label', null, t('待润色的原始提示词', 'Source prompt to refine')),
      h('textarea', {
        className: 'pl-grow',
        rows: 5,
        value: d.positive || '',
        disabled: isBusy,
        placeholder: t('粘贴已有提示词', 'Paste an existing prompt'),
        onChange: (e) => setDraft({ positive: e.target.value }),
      })),
    isNibbles
      ? h('div', { className: 'pl-stack' },
        h('div', { className: 'pl-field' },
          h('label', null, t('NAI 标签转换格式', 'NAI tag conversion format')),
          h('select', {
            value: d.naiProfile === 'sd' ? 'sd' : 'native',
            disabled: isBusy,
            onChange: (e) => setDraft({ naiProfile: e.target.value }),
          }, NAI_PROFILES.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))),
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', disabled: isBusy, onClick: doConvert }, t('转换标签', 'Convert tags')),
          h('span', { className: 'pl-muted' }, t('无需调用文本模型', 'No text model needed'))))
      : null,
    h('div', { className: 'pl-field' },
      h('label', null, t('必须保留的基底词 / 触发词（可选）', 'Base words / trigger tags to keep (optional)')),
      h('input', {
        type: 'text',
        className: 'pl-grow',
        value: d.refBase || '',
        disabled: isBusy,
        placeholder: t('LoRA 触发词等', 'LoRA trigger tags, etc.'),
        onChange: (e) => setDraft({ refBase: e.target.value }),
      })),
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', className: 'pl-primary', disabled: isBusy, onClick: doRefine }, t('润色', 'Refine'))))

  // ── 渲染：④ 迭代 ────────────────────────────────────────────────────────
  const renderIterate = () => {
    const imageAssist = !!d.imageAssist
    const imageRole = d.imageRole || 'reference'
    return h('div', { className: 'pl-card pl-stack' },
      h('h3', null, t('④ 迭代', '④ Iterate')),
      h('div', { className: 'pl-field' },
        h('label', null, t('当前提示词（正向）', 'Current prompt (positive)')),
        h('textarea', {
          className: 'pl-grow',
          rows: 5,
          value: d.positive || '',
          disabled: isBusy,
          onChange: (e) => setIterationInput(e.target.value),
        })),
      iterLayout ? h('div', { className: 'pl-stack' },
        h('label', { className: 'pl-check' },
          h('input', { type: 'checkbox', checked: iterLocked, disabled: isBusy, 'aria-describedby': iterHintId,
            onChange: (e) => setDraft({ iterLayout, lockLayout: e.target.checked }) }),
          ' ', t('保持 Layout 几何', 'Keep Layout geometry')),
        h('div', { id: iterHintId, className: 'pl-muted', role: 'status' }, iterLocked
          ? t(`${iterLayout.count} 个框 · ${iterLayout.size || '缺少原尺寸，暂不能预览'}。只改文字，保持框的位置、大小和顺序。要调整布局，请取消勾选。`,
            `${iterLayout.count} boxes · ${iterLayout.size || 'no preview without original size'}. Only text changes. Uncheck to move, resize or reorder boxes.`)
          : t('已解锁，模型可按反馈移动、增删或重排框。', 'Unlocked. The model may move, add, remove or reorder boxes.'))) : null,
      h('div', { className: 'pl-field' },
        h('label', null, t('本轮修改要求', 'Requested changes for this round')),
        h('textarea', {
          className: 'pl-grow',
          rows: 3,
          value: d.feedback || '',
          disabled: isBusy,
          placeholder: t('例：把光线改成逆光，加一点雾气', 'e.g. Change the lighting to backlight and add a little mist'),
          onChange: (e) => setDraft({ feedback: e.target.value }),
        })),
      !iterLayout && h('div', { className: 'pl-muted' }, t('迭代会按目标族长度预算自动重组正文：保留上一版设定与本轮修改，输出完整最终状态。', 'Iteration rewrites the full prompt within the target family length budget, keeping the previous setting and this round of changes and returning a complete final state.')),
      h('label', { className: 'pl-check' },
        h('input', {
          type: 'checkbox',
          checked: imageAssist,
          disabled: isBusy,
          onChange: (e) => setDraft({ imageAssist: e.target.checked }),
        }),
        ' ',
        t('使用迭代页图片辅助迭代', 'Use an iteration image to assist')),
      imageAssist
        ? h('div', { className: 'pl-stack' },
          imagePicker('iterate', iterImg, setIterImg, t('本轮迭代图片（与反推页分开）', 'Iteration image (separate from reverse)')),
          h('div', { className: 'pl-field' },
            h('label', null, t('图片角色', 'Image role')),
            h('select', {
              value: IMAGE_ROLES.some((r) => r[0] === imageRole) ? imageRole : 'reference',
              disabled: isBusy,
              onChange: (e) => setDraft({ imageRole: e.target.value }),
            }, IMAGE_ROLES.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))))
        : null,
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', className: 'pl-primary', disabled: isBusy, onClick: doIterate }, t('迭代', 'Iterate'))))
  }

  // ── 渲染：③ 反推 ────────────────────────────────────────────────────────
  const renderReverse = () => {
    const engine = d.engine === 'vlm' || d.engine === 'wd14' ? d.engine : 'auto'
    const bboxChecked = isMoss && d.revBboxStyle === true && engine !== 'wd14'
    const organize = d.organize !== false
    const pathEnabled = engine === 'wd14' && wd14Ready
    const vlmBits = []
    if (vlm && typeof vlm === 'object') {
      vlmBits.push(vlm.useTextService
        ? t('VLM 沿用文本服务', 'VLM uses the text service')
        : t('VLM 使用独立服务', 'VLM uses a separate service'))
      if (vlm.defaultModel) vlmBits.push(t('模型：', 'Model: ') + vlm.defaultModel)
    }
    return h('div', { className: 'pl-card pl-stack' },
      h('h3', null, t('③ 反推', '③ Reverse')),
      h('div', { className: 'pl-muted' }, t('普通反推的自动模式优先看图，失败时可降级到 WD14。已选图片仅保存在当前页面内存，按需发送，不写入磁盘或浏览器存储。', 'In Auto, ordinary reverse can fall back to WD14 if vision fails. Selected images stay in page memory and are sent only on demand, not saved to disk or browser storage.')),
      imagePicker('reverse', revImg, setRevImg, t('图片（优先本机上传）', 'Image (local upload preferred)')),
      h('div', { className: 'pl-field' },
        h('label', null, t('或者（NAS 上的路径，仅强制 WD14 可用）', 'Or (a path on the NAS; forced WD14 only)')),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: d.imgPath || '',
          disabled: isBusy || !pathEnabled,
          placeholder: pathEnabled
            ? t('/images/xxx.jpg（留空则用上方本机图片）', '/images/xxx.jpg (leave empty to use the local image above)')
            : t('仅「强制 WD14」且已配置 WD14 时可用；请优先上传本机图片', 'Available only with forced WD14 and a configured WD14 service; upload a local image instead'),
          onChange: (e) => setDraft({ imgPath: e.target.value }),
        }),
        h('div', { className: 'pl-muted' }, engine !== 'wd14'
          ? t('「/images/ 路径」仅限「强制 WD14」；已上传本机图片时优先使用上传图片。', 'The /images/ path is limited to forced WD14; an uploaded local image always takes priority.')
          : (wd14Ready
            ? t('WD14 已配置：可填 /images/ 开头的路径；已上传本机图片时优先使用上传图片。', 'WD14 is configured: enter a path starting with /images/; an uploaded local image takes priority.')
            : t('WD14 未配置或已停用：请先在设置里填写 WD14 地址，或上传本机图片用 VLM 反推。', 'WD14 is not configured or disabled: set the WD14 address in Settings, or upload a local image for VLM reverse.')))),
      h('div', { className: 'pl-field' },
        h('label', null, t('反推引擎', 'Reverse engine')),
        h('select', {
          value: ENGINES.some((e) => e[0] === engine) ? engine : 'auto',
          disabled: isBusy,
          onChange: (e) => setDraft({ engine: e.target.value }),
        }, ENGINES.map(([value, zh, en]) => h('option', { key: value, value }, t(zh, en))))),
      h('div', { className: 'pl-row' },
        h('button', {
          type: 'button',
          disabled: isBusy,
          onClick: () => { if (typeof go === 'function') go('settings') },
        }, t('配置 VLM 服务', 'Configure VLM service'))),
      vlmBits.length ? h('div', { className: 'pl-muted' }, vlmBits.join(' · ')) : null,
      renderBboxSwitch('revBboxStyle', engine === 'wd14'),
      bboxChecked ? renderCanvasBlock('reverse') : null,
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', className: 'pl-primary', disabled: isBusy, onClick: doReverse }, t('反推', 'Reverse')),
        h('label', { className: 'pl-check' },
          h('input', {
            type: 'checkbox',
            checked: organize,
            disabled: isBusy,
            onChange: (e) => setDraft({ organize: e.target.checked }),
          }),
          ' ',
          bboxChecked ? t('格式有误时用原图重试一次', 'Retry once with the image on format errors')
            : t('用 LLM 整理成目标族', 'Use LLM to organize into the target family'))),
      h('div', { className: 'pl-field' },
        h('label', null, t('额外要求（可选）', 'Extra requirements (optional)')),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: d.note || '',
          disabled: isBusy,
          placeholder: t('例：保留水彩质感', 'e.g. Keep the watercolor texture'),
          onChange: (e) => setDraft({ note: e.target.value }),
        })))
  }

  const renderModeCard = () => {
    if (activeTab === 'reverse') return renderReverse()
    if (activeTab === 'refine') return renderRefine()
    if (activeTab === 'iterate') return renderIterate()
    return renderGen()
  }

  // ── 布局：模式页签 → 模型族 → 左（画面设计 / 提示词柜 / 可折叠相机与高级）与右（结果 → 当前模式输入）──
  return h('div', { className: 'pl-stack' },
    h('div', { className: 'pl-row pl-mode-tabs', role: 'tablist', 'aria-label': t('创作模式', 'Creation modes') }, MODE_TABS.map(([id, zh, en]) => {
      const active = activeTab === id
      return h('button', {
        key: id,
        type: 'button',
        role: 'tab',
        'aria-selected': active,
        className: active ? 'pl-primary' : undefined,
        disabled: isBusy,
        onClick: () => { if (typeof go === 'function') go(id) },
      }, t(zh, en))
    })),
    renderFamilyCard(),
    h('div', { className: 'pl-layout' },
      h('div', { className: 'pl-stack' },
        renderDesignCard(),
        renderCabinetCard(),
        renderCameraCard(),
        renderAdvancedCard()),
      h('div', { className: 'pl-stack' },
        renderResultCard(),
        renderModeCard())))
}

/* ---- library.js ---- */
/**
 * 提示词柜 / 标签查询 / 角色查询 —— DSH 版 Library 面板。
 * 对等独立版 web/public/index.html 的标签、角色与提示词柜交互：
 *   - 标签：Danbooru 搜索、释义（wiki）、相关标签、示例图、复制与插入到生成
 *   - 角色：Danbooru 核验（自动纠正语序）+ OpenViking 语义参考
 *   - 提示词柜：增删改、选入融合（blendIds）、带入创作、复制
 * 纯 JS（无 import/export/JSX），构建时放入同一闭包；顶层仅定义 Library。
 */
function Library({ ui }) {
  const { h, React, t, api, run, busy, notice, config, items, setItems, setCabinetError, tab, go, draft, patch, copy, thumb } = ui
  const { useState, useEffect, useRef } = React
  const isBusy = typeof busy === 'function' ? false : Boolean(busy)

  // ── 标签查询状态 ──────────────────────────────────────────────────────────
  const [tagQ, setTagQ] = useState('')
  const [tagResults, setTagResults] = useState(null)
  const [tagSearching, setTagSearching] = useState(false)
  const [tagMsg, setTagMsg] = useState(null)
  const [detail, setDetail] = useState(null)
  const [paneKind, setPaneKind] = useState('wiki')
  const [paneLoading, setPaneLoading] = useState(false)
  const [paneError, setPaneError] = useState(null)
  const [wiki, setWiki] = useState(null)
  const [related, setRelated] = useState(null)
  const [posts, setPosts] = useState(null)
  const [verifyList, setVerifyList] = useState(null)
  const paneSeq = useRef(0)

  // ── 角色查询状态 ──────────────────────────────────────────────────────────
  const [charQ, setCharQ] = useState('')
  const [charLoading, setCharLoading] = useState(false)
  const [charResult, setCharResult] = useState(null)
  const [charMsg, setCharMsg] = useState(null)

  // ── 提示词柜状态 ──────────────────────────────────────────────────────────
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [cabName, setCabName] = useState('')
  const [cabText, setCabText] = useState('')
  const [cabMsg, setCabMsg] = useState(null)
  const [cabNeedsReload, setCabNeedsReload] = useState(false)
  const [cabSaving, setCabSaving] = useState(false)
  const [cabLoading, setCabLoading] = useState(false)
  const [dragCabId, setDragCabId] = useState(null)
  const [dragCabOver, setDragCabOver] = useState(null)
  const [dragSelId, setDragSelId] = useState(null)
  const [dragSelOver, setDragSelOver] = useState(null)

  const msgOf = (e) => String(e && e.message ? e.message : e)

  const d = draft && typeof draft === 'object' ? draft : {}
  const families = config && Array.isArray(config.families) ? config.families : []
  const fam = families.find((f) => f && f.id === (d.family || 'moss'))
  const useSpace = !!(fam && ['tag+NL', 'NL', 'Nibbles'].includes(fam.kind))
  const rawTab = typeof tab === 'string' ? tab : ''
  // 内部视图 id 与容器 tab 名的映射：容器用 tags | chars | cabinet，另有 characters / vault / library 兼容。
  const VIEW_TAB = { tags: 'tags', characters: 'chars', vault: 'cabinet' }
  const activeView = rawTab === 'tags' ? 'tags' : (rawTab === 'characters' || rawTab === 'chars') ? 'characters' : 'vault'
  // 出参词表与外参保持一致：父级用 characters/vault 就用那套，否则用任务词表 chars/cabinet。
  const useLongTab = rawTab === 'characters' || rawTab === 'vault' || rawTab === 'library'
  const goTab = useLongTab ? { tags: 'tags', characters: 'characters', vault: 'vault' } : VIEW_TAB
  const switchTo = (view) => { if (typeof go === 'function') go(goTab[view] || view) }
  const offline = !!(ui && ui.online === false)
  const booruOff = !!(config && config.services && config.services.booru && config.services.booru.enabled === false)

  const catLabel = (cat) => {
    switch (cat) {
      case 'general': return t('通用', 'General')
      case 'character': return t('角色', 'Character')
      case 'copyright': return t('作品', 'Copyright')
      case 'artist': return t('画师', 'Artist')
      case 'meta': return t('元数据', 'Meta')
      default: return cat ? String(cat) : ''
    }
  }

  // 仅允许后端代理 https 的 Danbooru 图片，绝不直连远程地址。
  const safeImageUrl = (raw) => {
    const s = typeof raw === 'string' ? raw.trim() : ''
    if (!s) return ''
    try {
      const u = new URL(s)
      if (u.protocol !== 'https:') return ''
      const host = u.hostname.toLowerCase()
      if (host === 'donmai.us' || host.endsWith('.donmai.us')) return u.href
    } catch (e) { /* invalid URL */ }
    return ''
  }

  const proxyThumb = (raw) => {
    const safe = safeImageUrl(raw)
    if (!safe) return ''
    try {
      if (typeof thumb === 'function') {
        const u = thumb(safe)
        if (typeof u === 'string' && u) return u
      }
    } catch (e) { /* fall back to apiBase */ }
    const base = ui && typeof ui.apiBase === 'string' && ui.apiBase ? ui.apiBase : '/api/prompt-lab'
    return base.replace(/\/+$/, '') + '/thumb?u=' + encodeURIComponent(safe)
  }

  // 标签名按当前族的写法输出：tag 族保留下划线，其他族转空格。
  const tagOutName = () => {
    const name = detail ? detail.name : ''
    return useSpace ? name.replace(/_/g, ' ') : name
  }

  const insertTag = () => {
    if (!detail) return
    const name = tagOutName()
    const cur = typeof d.idea === 'string' ? d.idea : ''
    const next = (cur ? cur.replace(/\s+$/, '') + ', ' : '') + name
    if (typeof patch === 'function') patch({ idea: next })
    if (typeof notice === 'function') notice(t('已插入 ' + name, 'Inserted ' + name))
  }

  // ── 标签详情：wiki / 相关 / 示例图 ─────────────────────────────────────────
  const loadPane = (kind, name) => {
    const seq = ++paneSeq.current
    setPaneKind(kind)
    setPaneLoading(true)
    setPaneError(null)
    setWiki(null)
    setRelated(null)
    setPosts(null)
    setVerifyList(null)
    run(async () => {
      try {
        if (kind === 'wiki') {
          const r = await api('tag', { op: 'wiki', name })
          if (paneSeq.current === seq) setWiki(r && typeof r === 'object' ? r : {})
        } else if (kind === 'related') {
          const r = await api('tag', { op: 'related', name, limit: 18 })
          if (paneSeq.current === seq) setRelated(Array.isArray(r && r.tags) ? r.tags : [])
        } else if (kind === 'verify') {
          const r = await api('tag', { op: 'verify', name })
          if (paneSeq.current === seq) setVerifyList(Array.isArray(r && r.tags) ? r.tags : [])
        } else {
          const r = await api('tag', { op: 'posts', name, limit: 10, ratings: 'g,s' })
          if (paneSeq.current === seq) setPosts(Array.isArray(r && r.posts) ? r.posts : [])
        }
      } catch (e) {
        if (paneSeq.current === seq) setPaneError(msgOf(e))
      } finally {
        if (paneSeq.current === seq) setPaneLoading(false)
      }
    })
  }

  const openTag = (name, category, postCount) => {
    if (!name) return
    const nm = String(name)
    setDetail({ name: nm, category: category || '', postCount: Number(postCount) || 0 })
    loadPane('wiki', nm)
  }

  const doTagSearch = () => {
    const q = tagQ.trim()
    if (!q) {
      setTagMsg({ kind: 'warn', text: t('请输入标签名。', 'Enter a tag name.') })
      return
    }
    setTagSearching(true)
    setTagMsg(null)
    run(async () => {
      try {
        const r = await api('tags', { q, limit: 25 })
        const list = Array.isArray(r && r.tags) ? r.tags : []
        setTagResults(list)
        const norm = q.toLowerCase().replace(/\s+/g, '_')
        const exact = list.find((x) => x && x.name === norm)
        if (exact) openTag(exact.name, exact.category, exact.postCount)
      } catch (e) {
        setTagResults(null)
        setTagMsg({ kind: 'err', text: t('搜索失败：', 'Search failed: ') + msgOf(e) })
      } finally {
        setTagSearching(false)
      }
    })
  }

  // ── 角色检索：Danbooru 核验 + OpenViking 语义参考 ──────────────────────────
  const doCharSearch = () => {
    const q = charQ.trim()
    if (!q) {
      setCharMsg({ kind: 'warn', text: t('请输入角色名。', 'Enter a character name.') })
      return
    }
    setCharLoading(true)
    setCharMsg(null)
    setCharResult(null)
    run(async () => {
      try {
        const r = await api('character', { query: q, limit: 3 })
        setCharResult(r && typeof r === 'object' ? r : {})
      } catch (e) {
        setCharMsg({ kind: 'err', text: t('检索失败：', 'Search failed: ') + msgOf(e) })
      } finally {
        setCharLoading(false)
      }
    })
  }

  // ── 提示词柜：读取 / 保存 / 删除 ───────────────────────────────────────────
  const loadCabinet = () => {
    setCabLoading(true)
    setCabMsg(null)
    setCabNeedsReload(false)
    run(async () => {
      try {
        const r = await api('cabinet')
        const list = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(list)
        if (typeof setCabinetError === 'function') setCabinetError('')
      } catch (e) {
        setCabMsg({ kind: 'err', text: t('提示词柜读取失败。', 'Failed to read the prompt cabinet. ') + msgOf(e) })
        if (typeof setCabinetError === 'function') setCabinetError(msgOf(e))
        setCabNeedsReload(true)
      } finally {
        setCabLoading(false)
      }
    })
  }

  useEffect(() => {
    if (activeView === 'vault') loadCabinet()
  }, [activeView])

  const openEditor = (entry) => {
    setEditing(entry || null)
    setCabName(entry && entry.name ? entry.name : '')
    setCabText(entry && entry.text ? entry.text : '')
    setEditorOpen(true)
    setCabMsg(null)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setEditing(null)
  }

  const saveCabinet = (action) => {
    if (cabSaving) return
    if (action !== 'delete') {
      if (!cabName.trim() || !cabText.trim()) {
        setCabMsg({ kind: 'err', text: t('请填写条目名称和提示词内容。', 'Enter an entry name and prompt text.') })
        return
      }
    }
    setCabSaving(true)
    run(async () => {
      try {
        const body = { action, name: cabName, text: cabText }
        if (editing) {
          body.id = editing.id
          body.version = editing.version
        }
        const r = await api('cabinet', body)
        const next = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(next)
        if (typeof setCabinetError === 'function') setCabinetError('')
        setEditorOpen(false)
        setEditing(null)
        setCabNeedsReload(false)
        setCabMsg({ kind: 'ok', text: action === 'delete' ? t('已删除', 'Deleted') : t('已保存', 'Saved') })
        if (typeof notice === 'function') {
          notice(action === 'delete' ? t('条目已删除', 'Entry deleted') : t('条目已保存', 'Entry saved'))
        }
      } catch (e) {
        setCabMsg({ kind: 'err', text: msgOf(e) })
        setCabNeedsReload(true)
      } finally {
        setCabSaving(false)
      }
    })
  }

  const removeEntry = () => {
    if (!editing) return
    let ok = true
    try {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        ok = window.confirm(t('删除「' + editing.name + '」？', 'Delete "' + editing.name + '"? '))
      }
    } catch (e) { ok = true }
    if (ok) saveCabinet('delete')
  }

  const reorderCabinet = (nextIds) => {
    if (cabSaving || !Array.isArray(nextIds) || nextIds.length !== list.length) return
    if (nextIds.every((id, i) => list[i] && list[i].id === id)) return
    setCabSaving(true)
    run(async () => {
      try {
        const r = await api('cabinet', { action: 'reorder', ids: nextIds })
        const next = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(next)
        if (typeof setCabinetError === 'function') setCabinetError('')
        setCabNeedsReload(false)
        setCabMsg({ kind: 'ok', text: t('已调整顺序', 'Order updated') })
      } catch (e) {
        setCabMsg({ kind: 'err', text: msgOf(e) })
        setCabNeedsReload(true)
      } finally {
        setCabSaving(false)
      }
    })
  }

  const moveCabinet = (index, delta) => {
    const target = index + delta
    if (index < 0 || target < 0 || target >= list.length) return
    const ids = list.map((entry) => entry && entry.id).filter(Boolean)
    if (ids.length !== list.length) return
    const moved = ids.splice(index, 1)[0]
    ids.splice(target, 0, moved)
    reorderCabinet(ids)
  }

  const dropCabinet = (fromId, toId, after) => {
    if (!fromId || !toId || fromId === toId) return
    const ids = list.map((entry) => entry && entry.id).filter((id) => id && id !== fromId)
    const idx = ids.indexOf(toId)
    if (idx < 0) return
    ids.splice(after ? idx + 1 : idx, 0, fromId)
    reorderCabinet(ids)
  }

  const list = Array.isArray(items) ? items : []
  const rawBlend = Array.isArray(d.blendIds) ? d.blendIds : []
  const blendIds = rawBlend.filter((id) => list.some((entry) => entry && entry.id === id))
  // 每条用法（blend / prefix）统一存在草稿 blendModes 中，跨创作/资料库切换不丢。
  const draftModes = d.blendModes && typeof d.blendModes === 'object' ? d.blendModes : {}
  const modeOf = (entry) => {
    const m = (entry && draftModes[entry.id]) || (entry && entry.mode)
    return m === 'prefix' ? 'prefix' : 'blend'
  }

  const toggleBlend = (entry, checked) => {
    const next = blendIds.filter((id) => id !== entry.id)
    if (checked) next.push(entry.id)
    const nextModes = Object.assign({}, draftModes, { [entry.id]: modeOf(entry) })
    if (typeof patch === 'function') patch({ blendIds: next, blendModes: nextModes })
  }

  const moveBlendSelected = (id, delta) => {
    const idx = blendIds.indexOf(id)
    const target = idx + delta
    if (idx < 0 || target < 0 || target >= blendIds.length) return
    const next = blendIds.slice()
    const moved = next.splice(idx, 1)[0]
    next.splice(target, 0, moved)
    if (typeof patch === 'function') patch({ blendIds: next })
  }

  const dropBlendSelected = (fromId, toId, after) => {
    if (!fromId || !toId || fromId === toId) return
    const next = blendIds.filter((id) => id !== fromId)
    const idx = next.indexOf(toId)
    if (idx < 0) return
    next.splice(after ? idx + 1 : idx, 0, fromId)
    if (next.every((id, i) => id === blendIds[i])) return
    if (typeof patch === 'function') patch({ blendIds: next })
  }

  const setEntryMode = (entry, value) => {
    const nextModes = Object.assign({}, draftModes, { [entry.id]: value === 'prefix' ? 'prefix' : 'blend' })
    if (typeof patch === 'function') patch({ blendModes: nextModes })
  }

  const bringToGen = (entry) => {
    if (typeof patch === 'function') patch({ idea: entry.text })
    if (typeof go === 'function') go('gen')
    if (typeof notice === 'function') notice(t('已带入创作：' + entry.name, 'Loaded into creation: ' + entry.name))
  }

  // ── 渲染：公共提示 ────────────────────────────────────────────────────────
  const netWarn = offline
    ? h('div', { className: 'pl-warn' }, t('当前为离线模式，Danbooru 在线查询（标签/示例图）需要先在设置里开启联网；提示词柜仍可本地使用。', 'Offline mode: Danbooru online lookups (tags / samples) require enabling network access in settings; the prompt cabinet still works locally.'))
    : booruOff
      ? h('div', { className: 'pl-warn' }, t('Danbooru 已停用，标签查询与角色核验不可用。', 'Danbooru is disabled; tag lookups and character verification are unavailable.'))
      : null

  const paneTab = (kind, label) => h('button', {
    key: kind,
    type: 'button',
    className: paneKind === kind ? 'pl-primary' : '',
    'aria-pressed': paneKind === kind,
    onClick: () => { if (detail) loadPane(kind, detail.name) },
  }, label)

  const renderPane = () => {
    if (paneLoading) return h('div', { className: 'pl-muted' }, t('加载中…', 'Loading…'))
    if (paneError) return h('div', { className: 'pl-error', role: 'alert' }, paneError)
    if (paneKind === 'wiki') {
      if (!wiki) return null
      if (wiki.ok) return h('div', { className: 'pl-result' }, wiki.body || t('(无内容)', '(No content)'))
      return h('div', { className: 'pl-muted' }, wiki.error || t('无 wiki', 'No wiki'))
    }
    if (paneKind === 'verify') {
      const vv = Array.isArray(verifyList) ? verifyList : []
      if (!vv.length) return h('div', { className: 'pl-muted' }, t('Danbooru 无此精确标签', 'No exact tag match on Danbooru'))
      return h('div', { className: 'pl-stack' }, vv.map((x, i) => h('div', { key: 'vf-' + i, className: 'pl-row' },
        h('strong', null, x.name),
        h('span', { className: 'pl-muted' }, catLabel(x.category)),
        h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts')))))
    }
    if (paneKind === 'related') {
      const rel = Array.isArray(related) ? related : []
      if (!rel.length) return h('div', { className: 'pl-muted' }, t('无相关标签', 'No related tags'))
      return h('div', { className: 'pl-stack' },
        h('div', { className: 'pl-muted' }, t('单击查看，右键复制', 'Click to view, right-click to copy')),
        h('div', { className: 'pl-row' }, rel.map((x, i) => h('button', {
          key: 'rel-' + i,
          type: 'button',
          title: t('单击查看 / 右键复制', 'Click to view / right-click to copy'),
          onClick: () => { setTagQ(x.name); openTag(x.name, '', 0) },
          onContextMenu: (e) => { e.preventDefault(); copy(x.name) },
        }, x.name))))
    }
    const ps = Array.isArray(posts) ? posts : []
    if (!ps.length) return h('div', { className: 'pl-muted' }, t('无示例图', 'No sample posts'))
    return h('div', { className: 'pl-grid' }, ps.map((p, i) => {
      const src = proxyThumb(p && (p.large || p.preview))
      const full = proxyThumb(p && (p.original || p.large || p.preview)) || src
      const img = src
        ? h('img', { src, alt: t('示例图', 'Sample') + ' ' + String((p && p.id) || ''), loading: 'lazy' })
        : h('div', { className: 'pl-muted' }, t('图片不可用', 'Image unavailable'))
      const media = (src && full && full !== src)
        ? h('a', { href: full, target: '_blank', rel: 'noopener noreferrer' }, img)
        : img
      return h('div', { key: 'post-' + i, className: 'pl-card pl-stack' },
        media,
        p && p.score != null ? h('div', { className: 'pl-muted' }, String(p.score)) : null)
    }))
  }

  // ── 渲染：标签查询 ────────────────────────────────────────────────────────
  const renderTagPanel = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('标签查询', 'Tag lookup')),
    h('div', { className: 'pl-muted' }, t('查 Danbooru：搜索 / wiki 释义 / 相关标签 / 示例图', 'Look up Danbooru: search / wiki definition / related tags / sample posts')),
    netWarn,
    h('div', { className: 'pl-field' },
      h('label', null, t('标签名', 'Tag name')),
      h('div', { className: 'pl-row' },
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: tagQ,
          placeholder: t('标签名，例：long_hair', 'Tag name, e.g. long_hair'),
          onChange: (e) => setTagQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); doTagSearch() } },
        }),
        h('button', { type: 'button', className: 'pl-primary', onClick: doTagSearch, disabled: isBusy || tagSearching }, tagSearching ? t('搜索中…', 'Searching…') : t('搜索', 'Search')))),
    tagMsg ? h('div', { className: tagMsg.kind === 'err' ? 'pl-error' : 'pl-warn', role: tagMsg.kind === 'err' ? 'alert' : 'status' }, tagMsg.text) : null,
    tagResults !== null
      ? (tagResults.length
        ? h('div', { className: 'pl-stack' }, tagResults.map((x, i) => h('button', {
          key: 'tag-' + i,
          type: 'button',
          className: 'pl-row',
          onClick: () => openTag(x.name, x.category, x.postCount),
        },
        h('strong', null, x.name),
        h('span', { className: 'pl-muted' }, catLabel(x.category)),
        h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts')))))
        : h('div', { className: 'pl-muted' }, t('没有匹配的标签', 'No matching tags')))
      : null,
    detail ? h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-row' },
        h('strong', null, detail.name),
        detail.category ? h('span', { className: 'pl-muted' }, catLabel(detail.category)) : null,
        detail.postCount ? h('span', { className: 'pl-muted' }, (Number(detail.postCount) || 0).toLocaleString() + t(' 帖', ' posts')) : null),
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', onClick: () => copy(tagOutName()), disabled: isBusy }, t('复制标签名', 'Copy tag name')),
        h('button', { type: 'button', onClick: () => copy(tagOutName() + ', '), disabled: isBusy }, t('复制「tag, 」', 'Copy "tag, "')),
        h('button', { type: 'button', className: 'pl-primary', onClick: insertTag }, t('插入到生成', 'Insert into generation'))),
      h('div', { className: 'pl-row' },
        paneTab('wiki', t('释义', 'Wiki')),
        paneTab('related', t('相关', 'Related')),
        paneTab('verify', t('核验', 'Verify')),
        paneTab('posts', t('示例图', 'Samples'))),
      renderPane()) : null)

  // ── 渲染：角色结果 ────────────────────────────────────────────────────────
  const renderCharResult = () => {
    const r = charResult && typeof charResult === 'object' ? charResult : {}
    const chars = Array.isArray(r.characters) ? r.characters : []
    const works = Array.isArray(r.works) ? r.works : []
    const others = Array.isArray(r.others) ? r.others : []
    const notes = Array.isArray(r.notes) ? r.notes : []
    const refs = Array.isArray(r.refs) ? r.refs : []
    const kids = []
    if (r.suggested) {
      kids.push(h('div', { key: 'sug', className: 'pl-card pl-stack' },
        h('div', { className: 'pl-row' },
          h('span', null, t('推荐写法：', 'Suggested: ')),
          h('code', null, r.suggested),
          r.normalized && r.normalized !== r.suggested
            ? h('span', { className: 'pl-muted' }, t('（输入 ' + r.normalized + '）', '(input ' + r.normalized + ')'))
            : null),
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', onClick: () => copy(r.suggested), disabled: isBusy }, t('复制推荐写法', 'Copy suggested')),
          h('button', {
            type: 'button',
            className: 'pl-primary',
            onClick: () => {
              setTagQ(r.suggested)
              if (typeof go === 'function') go('tags')
              openTag(r.suggested, chars.length ? 'character' : (works.length ? 'copyright' : ''), 0)
            },
          }, t('查看标签详情', 'View tag details')))))
    }
    notes.forEach((n, i) => { kids.push(h('div', { key: 'note-' + i, className: 'pl-warn' }, String(n))) })
    const sections = [
      ['角色', 'Characters', chars, 'character'],
      ['作品', 'Copyrights', works, 'copyright'],
      ['其他匹配', 'Other matches', others, 'general'],
    ]
    sections.forEach(([zh, en, arr, cat]) => {
      if (!arr.length) return
      kids.push(h('h4', { key: 'h-' + cat }, t(zh + '（' + arr.length + '）', en + ' (' + arr.length + ')')))
      kids.push(h('div', { key: 'l-' + cat, className: 'pl-stack' }, arr.map((x, i) => h('button', {
        key: cat + '-' + i,
        type: 'button',
        className: 'pl-row',
        onClick: () => {
          setTagQ(x.name)
          if (typeof go === 'function') go('tags')
          openTag(x.name, cat, x.postCount)
        },
      },
      h('strong', null, x.name),
      h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts'))))))
    })
    if (refs.length) {
      kids.push(h('h4', { key: 'h-refs' }, t('知识库参考（Viking，' + refs.length + '）', 'Knowledge base references (Viking, ' + refs.length + ')')))
      refs.forEach((ref, i) => {
        const score = ref && ref.score != null && isFinite(Number(ref.score)) ? Number(ref.score).toFixed(3) : ''
        const abstract = ref && ref.abstract ? String(ref.abstract).slice(0, 300) : ''
        kids.push(h('div', { key: 'ref-' + i, className: 'pl-card pl-stack' },
          h('div', { className: 'pl-muted' }, String((ref && ref.uri) || '') + (score ? ' ' + score : '')),
          abstract ? h('div', { className: 'pl-result' }, abstract) : null))
      })
    }
    if (!r.suggested && !refs.length && !chars.length && !works.length && !others.length) {
      kids.push(h('div', { key: 'empty', className: 'pl-muted' }, t('没有找到结果', 'No results found')))
    }
    return h('div', { className: 'pl-stack' }, kids)
  }

  const renderCharPanel = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('角色查询', 'Character lookup')),
    h('div', { className: 'pl-muted' }, t('Danbooru 核验写法（自动纠正「姓前名后」语序）+ OpenViking 语义检索参考', 'Danbooru name verification (auto-corrects given/family name order) + OpenViking semantic references')),
    netWarn,
    h('div', { className: 'pl-field' },
      h('label', null, t('角色名', 'Character name')),
      h('div', { className: 'pl-row' },
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: charQ,
          placeholder: t('角色名，例：hatsune miku / subaru awa', 'Character name, e.g. hatsune miku / subaru awa'),
          onChange: (e) => setCharQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); doCharSearch() } },
        }),
        h('button', { type: 'button', className: 'pl-primary', onClick: doCharSearch, disabled: isBusy || charLoading }, charLoading ? t('检索中…', 'Searching…') : t('检索', 'Search')))),
    charLoading ? h('div', { className: 'pl-muted' }, t('检索中（Danbooru 核验 + Viking 语义）…', 'Searching (Danbooru verify + Viking semantic)…')) : null,
    charMsg ? h('div', { className: charMsg.kind === 'err' ? 'pl-error' : 'pl-warn', role: charMsg.kind === 'err' ? 'alert' : 'status' }, charMsg.text) : null,
    charResult ? renderCharResult() : null)

  // ── 渲染：提示词柜 ────────────────────────────────────────────────────────
  const renderCabinetPanel = () => {
    const selected = blendIds
    const selectedBar = selected.length
      ? h('div', { className: 'pl-sel-bar', role: 'region', 'aria-label': t('已选条目顺序', 'Selected entry order') },
        h('span', { className: 'pl-muted' }, t('已选顺序（' + selected.length + '）：', 'Selected order (' + selected.length + '): ')),
        selected.map((id, idx) => {
          const entry = list.find((e) => e && e.id === id)
          if (!entry) return null
          const name = String(entry.name || entry.id)
          const isOver = dragSelOver && dragSelOver.id === id
          const cls = 'pl-sel-chip'
            + (dragSelId === id ? ' pl-dragging' : '')
            + (isOver ? (dragSelOver.after ? ' pl-drop-after' : ' pl-drop-before') : '')
          return h('div', {
            key: 'sel-' + id,
            className: cls,
            draggable: !cabSaving && selected.length > 1,
            onDragStart: (e) => {
              setDragSelId(id)
              if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id) }
            },
            onDragOver: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const rect = e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : { left: 0, width: 1 }
              const after = (e.clientX - rect.left) > rect.width / 2
              setDragSelOver({ id, after })
            },
            onDragLeave: () => { if (dragSelOver && dragSelOver.id === id) setDragSelOver(null) },
            onDrop: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const after = !!(dragSelOver && dragSelOver.id === id && dragSelOver.after)
              const from = dragSelId
              setDragSelId(null)
              setDragSelOver(null)
              dropBlendSelected(from, id, after)
            },
            onDragEnd: () => { setDragSelId(null); setDragSelOver(null) },
          },
          h('span', { title: name }, (idx + 1) + '. ' + name),
          h('button', { type: 'button', disabled: cabSaving || idx === 0, 'aria-label': t('前移已选 ', 'Move selected earlier ') + name, onClick: () => moveBlendSelected(id, -1) }, '←'),
          h('button', { type: 'button', disabled: cabSaving || idx === selected.length - 1, 'aria-label': t('后移已选 ', 'Move selected later ') + name, onClick: () => moveBlendSelected(id, 1) }, '→'),
          h('button', { type: 'button', disabled: cabSaving, 'aria-label': t('取消勾选 ', 'Uncheck ') + name, onClick: () => toggleBlend(entry, false) }, '×'))
        }))
      : null
    const rows = list.map((entry, idx) => {
      if (!entry || typeof entry !== 'object') return null
      const order = selected.indexOf(entry.id)
      const mode = modeOf(entry)
      const preview = String(entry.text || '')
      const isOver = dragCabOver && dragCabOver.id === entry.id
      const cardClass = 'pl-card pl-stack'
        + (dragCabId === entry.id ? ' pl-dragging' : '')
        + (isOver ? (dragCabOver.after ? ' pl-drop-after' : ' pl-drop-before') : '')
      return h('div', {
        key: entry.id || ('cab-' + idx),
        className: cardClass,
        draggable: !cabSaving && list.length > 1,
        onDragStart: (e) => {
          setDragCabId(entry.id)
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', entry.id) }
        },
        onDragOver: (e) => {
          if (!dragCabId || dragCabId === entry.id) return
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : { top: 0, height: 1 }
          const after = (e.clientY - rect.top) > rect.height / 2
          setDragCabOver({ id: entry.id, after })
        },
        onDragLeave: () => { if (dragCabOver && dragCabOver.id === entry.id) setDragCabOver(null) },
        onDrop: (e) => {
          if (!dragCabId || dragCabId === entry.id) return
          e.preventDefault()
          const after = !!(dragCabOver && dragCabOver.id === entry.id && dragCabOver.after)
          const from = dragCabId
          setDragCabId(null)
          setDragCabOver(null)
          dropCabinet(from, entry.id, after)
        },
        onDragEnd: () => { setDragCabId(null); setDragCabOver(null) },
      },
        h('div', { className: 'pl-row' },
          h('span', { className: 'pl-drag-handle', title: t('拖动调整顺序', 'Drag to reorder'), 'aria-hidden': 'true' }, '⠿'),
          h('label', { className: 'pl-check', title: preview },
            h('input', {
              type: 'checkbox',
              checked: order >= 0,
              onChange: (e) => toggleBlend(entry, e.target.checked),
              disabled: cabSaving,
            }),
            (order >= 0 ? (order + 1) + '. ' : '') + (entry.name || '')),
          h('div', { className: 'pl-row', role: 'group', 'aria-label': (entry.name || '') + t('的用法', ' usage') },
            h('button', { type: 'button', className: mode === 'blend' ? 'pl-primary' : '', 'aria-pressed': mode === 'blend', onClick: () => setEntryMode(entry, 'blend'), disabled: cabSaving }, t('融合', 'Blend')),
            h('button', { type: 'button', className: mode === 'prefix' ? 'pl-primary' : '', 'aria-pressed': mode === 'prefix', onClick: () => setEntryMode(entry, 'prefix'), disabled: cabSaving }, t('前置', 'Prefix'))),
          h('div', { className: 'pl-row', role: 'group', 'aria-label': t('调整顺序：', 'Reorder ') + (entry.name || '') },
            h('button', { type: 'button', className: 'pl-small', 'aria-label': t('上移 ', 'Move up ') + (entry.name || ''), onClick: () => moveCabinet(idx, -1), disabled: cabSaving || idx === 0 }, '↑'),
            h('button', { type: 'button', className: 'pl-small', 'aria-label': t('下移 ', 'Move down ') + (entry.name || ''), onClick: () => moveCabinet(idx, 1), disabled: cabSaving || idx === list.length - 1 }, '↓')),
          h('button', { type: 'button', 'aria-label': t('编辑 ', 'Edit ') + (entry.name || ''), onClick: () => openEditor(entry), disabled: cabSaving }, t('编辑', 'Edit'))),
        order >= 0 ? h('div', { className: 'pl-muted' }, t('已选入融合', 'Selected for blending')) : null,
        preview ? h('div', { className: 'pl-muted' }, preview.length > 160 ? preview.slice(0, 160) + '…' : preview) : null,
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', className: 'pl-primary', onClick: () => bringToGen(entry), disabled: cabSaving }, t('带入创作', 'Bring into creation')),
          h('button', { type: 'button', onClick: () => copy(entry.text || ''), disabled: isBusy || cabSaving }, t('复制', 'Copy'))))
    })

    const editor = editorOpen
      ? h('form', {
        className: 'pl-card pl-stack',
        onSubmit: (e) => { e.preventDefault(); saveCabinet(editing ? 'update' : 'create') },
      },
      h('h4', null, editing ? t('编辑条目', 'Edit entry') : t('添加条目', 'Add entry')),
      h('div', { className: 'pl-field' },
        h('label', null, t('条目名称', 'Entry name')),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          maxLength: 100,
          required: true,
          value: cabName,
          onChange: (e) => setCabName(e.target.value),
        })),
      h('div', { className: 'pl-field' },
        h('label', null, t('提示词内容', 'Prompt text')),
        h('textarea', {
          className: 'pl-grow',
          rows: 6,
          maxLength: 8000,
          required: true,
          value: cabText,
          onChange: (e) => setCabText(e.target.value),
        })),
      h('div', { className: 'pl-row' },
        h('button', { type: 'submit', className: 'pl-primary', disabled: isBusy || cabSaving }, cabSaving ? t('保存中…', 'Saving…') : t('保存', 'Save')),
        h('button', { type: 'button', onClick: closeEditor, disabled: cabSaving }, t('取消', 'Cancel')),
        editing ? h('button', { type: 'button', onClick: removeEntry, disabled: isBusy || cabSaving }, t('删除', 'Delete')) : null))
      : null

    const msg = cabMsg
      ? h('div', { className: cabMsg.kind === 'err' ? 'pl-error' : 'pl-muted', role: cabMsg.kind === 'err' ? 'alert' : 'status' }, cabMsg.text)
      : null

    return h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-row' },
        h('h3', null, t('提示词柜', 'Prompt cabinet')),
        h('button', { type: 'button', className: 'pl-primary', onClick: () => openEditor(null), disabled: cabSaving || cabLoading }, t('添加条目', 'Add entry')),
        h('button', { type: 'button', onClick: loadCabinet, disabled: isBusy || cabLoading || cabSaving }, t('刷新', 'Refresh'))),
      h('div', { className: 'pl-muted' }, t('可拖动卡片或用 ↑/↓ 调整永久顺序；勾选后可在下方已选栏调整生效顺序。融合交给模型改写，前置按已选顺序原样插入开头。', 'Drag cards or use ↑/↓ to change permanent order; adjust checked order below. Blend lets the model rewrite it; Prefix inserts it verbatim at the start in checked order.')),
      selectedBar,
      editor,
      cabLoading && !rows.length
        ? h('div', { className: 'pl-muted' }, t('加载中…', 'Loading…'))
        : (rows.length ? h('div', { className: 'pl-stack' }, rows) : h('div', { className: 'pl-muted' }, t('还没有条目', 'No entries yet'))),
      msg,
      cabNeedsReload ? h('button', { type: 'button', onClick: loadCabinet, disabled: isBusy || cabLoading }, t('重新载入', 'Reload')) : null)
  }

  // ── 顶部二级切换条 ────────────────────────────────────────────────────────
  const switchBar = h('div', { className: 'pl-row' },
    [['tags', t('标签查询', 'Tags')], ['characters', t('角色查询', 'Characters')], ['vault', t('提示词柜', 'Prompt cabinet')]]
      .map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        className: activeView === id ? 'pl-primary' : '',
        'aria-pressed': activeView === id,
        onClick: () => switchTo(id),
      }, label)))

  return h('div', { className: 'pl-stack' },
    switchBar,
    activeView === 'tags'
      ? renderTagPanel()
      : activeView === 'characters'
        ? renderCharPanel()
        : renderCabinetPanel())
}

/* ---- settings.js ---- */
function Settings({ ui }) {
  const { h, React, t, api, run, busy, notice, config, vlm, tab, go, refresh } = ui
  const { useState, useEffect, useRef } = React
  const isBusy = typeof busy === 'function' ? false : Boolean(busy)

  const [textView, setTextView] = useState(null)
  const [textBase, setTextBase] = useState('')
  const [textUA, setTextUA] = useState('runtime')
  const [textTls, setTextTls] = useState('verify')
  const [textModel, setTextModel] = useState('')
  const [textModelsText, setTextModelsText] = useState('')
  const [textModels, setTextModels] = useState([])
  const [fetchedModels, setFetchedModels] = useState([])
  const [textKey, setTextKey] = useState('')
  const [textKeyClear, setTextKeyClear] = useState(false)
  const [textMsg, setTextMsg] = useState(null)

  const [vlmShared, setVlmShared] = useState(true)
  const [vlmBase, setVlmBase] = useState('')
  const [vlmKey, setVlmKey] = useState('')
  const [vlmKeyClear, setVlmKeyClear] = useState(false)
  const [vlmModel, setVlmModel] = useState('')
  const [vlmModels, setVlmModels] = useState([])
  const [vlmModelsLoaded, setVlmModelsLoaded] = useState(false)
  const [vlmEffort, setVlmEffort] = useState('auto')
  const [vlmTimeout, setVlmTimeout] = useState('180')
  const [vlmTls, setVlmTls] = useState('verify')
  const [vlmMsg, setVlmMsg] = useState(null)
  const [vlmView, setVlmView] = useState(null)
  const vlmFormRef = useRef('')

  const [svc, setSvc] = useState({ wd14: '', booru: '', viking: '', online: false })
  const [svcMsg, setSvcMsg] = useState(null)
  const [probeLines, setProbeLines] = useState([])
  const [probeMsg, setProbeMsg] = useState(null)

  const [rulesData, setRulesData] = useState(null)
  const [rulesText, setRulesText] = useState('')
  const [rulesMsg, setRulesMsg] = useState(null)
  const [rulePane, setRulePane] = useState('presets')
  const rulesRef = useRef(null)
  const textDirtyRef = useRef(false)
  const vlmDirtyRef = useRef(false)
  const svcDirtyRef = useRef(false)
  const rulesDirtyRef = useRef(false)
  const settingsLoadedRef = useRef(false)
  const rulesLoadedRef = useRef(false)

  const toModelList = (list) => (Array.isArray(list) ? list : [])
    .map((m) => (typeof m === 'string' ? { id: m } : m))
    .filter((m) => m && m.id)

  const showMsgs = (input) => {
    const list = Array.isArray(input) ? input : (input ? [input] : [])
    return list.map((m, i) => h('div', {
      key: 'msg-' + i,
      role: 'status',
      className: m.kind === 'warn' ? 'pl-warn' : m.kind === 'err' ? 'pl-error' : m.kind === 'muted' ? 'pl-muted' : '',
    }, m.text))
  }

  const applyText = (s) => {
    if (!s) return
    setTextView(s)
    setTextBase(s.baseURL || '')
    setTextUA(s.userAgentMode || 'runtime')
    setTextTls(s.tlsMode || 'verify')
    setTextModel(s.defaultModel || '')
    setTextModels(toModelList(s.models))
    setTextModelsText(Array.isArray(s.models) && s.models.length ? JSON.stringify(s.models, null, 2) : '')
    setTextKey('')
    setTextKeyClear(false)
    textDirtyRef.current = false
  }

  const applyVlm = (s) => {
    if (!s) return
    setVlmShared(s.useTextService !== false)
    setVlmBase(s.baseURL || '')
    setVlmKey('')
    setVlmKeyClear(false)
    setVlmModel(s.defaultModel || '')
    setVlmEffort(s.reasoningEffort || 'auto')
    setVlmTimeout(String(s.timeoutSeconds || 180))
    setVlmTls(s.tlsMode || 'verify')
    setVlmView(s)
    if (Array.isArray(s.models)) {
      setVlmModels(toModelList(s.models))
      setVlmModelsLoaded(true)
    } else {
      setVlmModels([])
      setVlmModelsLoaded(false)
    }
    vlmDirtyRef.current = false
  }

  const buildRulesNote = (r) => {
    const list = []
    const target = r.writeTarget || t('DSH 本地存储', 'DSH local storage')
    if (r.writable) {
      list.push({ kind: 'ok', text: t('可保存（写入 ' + target + '）', 'Writable (writes to ' + target + ')') })
    } else {
      list.push({ kind: 'warn', text: t('只读：' + target, 'Read-only: ' + target) })
    }
    if (r.source) list.push({ kind: 'muted', text: t('来源：', 'Source: ') + r.source })
    if (r.warning) list.push({ kind: 'warn', text: r.warning })
    return list
  }

  // ── 文本模型 ─────────────────────────────────────────────────────────────

  const markTextKeyClear = () => {
    textDirtyRef.current = true
    setTextKey('')
    setTextKeyClear(true)
    setTextMsg({ kind: 'warn', text: t('已标记清除密钥，点「保存」生效。', 'Key marked for removal. Click "Save" to apply.') })
  }

  const fetchTextModels = () => {
    const base = textBase.trim()
    if (!base) {
      setTextMsg({ kind: 'warn', text: t('先填 API 地址。', 'Enter the API URL first.') })
      return
    }
    setTextMsg({ kind: 'info', text: t('正在请求 /models …', 'Requesting /models …') })
    run(async () => {
      try {
        const body = { baseURL: base, userAgentMode: textUA, tlsMode: textTls }
        const k = textKey.trim()
        if (k) body.apiKey = k
        else if (textKeyClear) body.apiKey = ''
        const r = await api('models', body)
        if (!r.ok) {
          setTextMsg({ kind: 'err', text: t('获取失败：', 'Fetch failed: ') + (r.error || t('未知错误', 'Unknown error')) + '\n' + t('服务若不支持 /models，可直接手填模型名。', 'If the service does not support /models, type the model name manually.') })
          return
        }
        const list = toModelList(r.models)
        setFetchedModels(list)
        setTextModels(list)
        setTextMsg({ kind: 'ok', text: t('成功，共 ' + list.length + ' 个模型。选好默认模型后点「保存」。', 'Success, ' + list.length + ' models found. Choose a default model and click "Save".') })
      } catch (e) {
        setTextMsg({ kind: 'err', text: t('获取失败：', 'Fetch failed: ') + String(e && e.message || e) })
      }
    })
  }

  const useFetchedModels = () => {
    if (!fetchedModels.length) {
      setTextMsg({ kind: 'warn', text: t('先点「获取模型列表」。', 'Click "Fetch model list" first.') })
      return
    }
    textDirtyRef.current = true
    setTextModelsText(JSON.stringify(fetchedModels.map((m) => ({ id: m.id })), null, 2))
    setTextMsg({ kind: 'ok', text: t('已填入 ' + fetchedModels.length + ' 个模型，记得点「保存」。', 'Filled in ' + fetchedModels.length + ' models. Remember to click "Save".') })
  }

  const saveText = () => {
    const base = textBase.trim()
    if (!base) {
      setTextMsg({ kind: 'warn', text: t('API 地址不能为空。', 'API URL is required.') })
      return
    }
    const body = {
      baseURL: base,
      userAgentMode: textUA,
      tlsMode: textTls,
      defaultModel: textModel.trim(),
    }
    const k = textKey.trim()
    if (k) body.apiKey = k
    else if (textKeyClear) body.apiKey = ''
    const mj = textModelsText.trim()
    if (mj) {
      let parsed
      try {
        parsed = JSON.parse(mj)
      } catch (e) {
        setTextMsg({ kind: 'err', text: t('模型清单不是合法 JSON 数组：', 'Model list is not valid JSON: ') + String(e && e.message || e) })
        return
      }
      if (!Array.isArray(parsed)) {
        setTextMsg({ kind: 'err', text: t('模型清单不是合法 JSON 数组：必须是数组', 'Model list is not a valid JSON array: it must be an array') })
        return
      }
      body.models = parsed
    } else if (fetchedModels.length) {
      body.models = fetchedModels.map((m) => ({ id: m.id }))
    }
    setTextMsg({ kind: 'info', text: t('保存中…', 'Saving…') })
    run(async () => {
      try {
        const r = await api('settings', body)
        if (r.settings) applyText(r.settings)
        try { await refresh() } catch (e2) { /* saved; reload can be retried */ }
        const p = r.probe || {}
        if (p.ok) {
          setTextMsg({ kind: 'ok', text: t('已保存。连通性正常，服务返回 ' + (p.available || 0) + ' 个模型。', 'Saved. Connection OK, the service returned ' + (p.available || 0) + ' models.') })
          notice(t('文本模型设置已保存', 'Text model settings saved'))
        } else {
          setTextMsg({ kind: 'warn', text: t('已保存，但连通性检查失败：', 'Saved, but the connectivity check failed: ') + (p.error || t('未知错误', 'Unknown error')) + '\n' + t('配置已写入，可修正后重试。', 'The configuration was written; fix it and try again.') })
          notice(t('文本模型设置已保存，但连通性检查未通过', 'Text model settings saved, but the connectivity check failed'), 'warn')
        }
      } catch (e) {
        setTextMsg({ kind: 'err', text: t('保存失败：', 'Save failed: ') + String(e && e.message || e) })
      }
    })
  }

  // ── VLM ──────────────────────────────────────────────────────────────────

  const markVlmKeyClear = () => {
    vlmDirtyRef.current = true
    setVlmKey('')
    setVlmKeyClear(true)
    setVlmMsg({ kind: 'warn', text: t('已标记清除 VLM 密钥，保存后生效。', 'VLM key marked for removal. It takes effect after saving.') })
  }

  const vlmConnectionPayload = () => {
    const body = { useTextService: vlmShared }
    if (!vlmShared) {
      const base = vlmBase.trim()
      if (!base) throw new Error(t('请填写 VLM API 地址。', 'Enter the VLM API URL.'))
      body.baseURL = base
      const k = vlmKey.trim()
      if (k) body.apiKey = k
      else if (vlmKeyClear) body.apiKey = ''
    }
    return body
  }

  const fetchVlmModels = () => {
    let baseBody
    try {
      baseBody = Object.assign({}, vlmConnectionPayload(), { tlsMode: vlmTls, timeoutSeconds: Number(vlmTimeout) })
    } catch (e) {
      setVlmMsg({ kind: 'err', text: String(e && e.message || e) })
      return
    }
    const snapshot = vlmFormRef.current
    setVlmMsg({ kind: 'info', text: t('正在获取 VLM 模型列表…', 'Fetching the VLM model list…') })
    run(async () => {
      try {
        const r = await api('vlm/models', baseBody)
        if (vlmFormRef.current !== snapshot) {
          setVlmMsg({ kind: 'warn', text: t('连接配置已改变，请重新获取模型列表。', 'The connection configuration changed. Fetch the model list again.') })
          return
        }
        if (!r.ok) {
          setVlmMsg({ kind: 'err', text: t('获取失败：', 'Fetch failed: ') + (r.error || t('未知错误', 'Unknown error')) + ' ' + t('服务不支持模型列表时可手填模型名。', 'If the service does not support model listing, type the model name manually.') })
          return
        }
        const list = toModelList(r.models)
        setVlmModels(list)
        setVlmModelsLoaded(true)
        setVlmMsg({ kind: 'ok', text: t('已获取 ' + list.length + ' 个模型，选择后保存。', 'Fetched ' + list.length + ' models. Choose one and save.') })
      } catch (e) {
        setVlmMsg({ kind: 'err', text: t('获取失败：', 'Fetch failed: ') + String(e && e.message || e) + ' ' + t('服务不支持模型列表时可手填模型名。', 'If the service does not support model listing, type the model name manually.') })
      }
    })
  }

  const saveVlm = () => {
    let conn
    try {
      conn = vlmConnectionPayload()
    } catch (e) {
      setVlmMsg({ kind: 'err', text: String(e && e.message || e) })
      return
    }
    const body = Object.assign({}, conn, {
      defaultModel: vlmModel.trim(),
      reasoningEffort: vlmEffort,
      timeoutSeconds: Number(vlmTimeout),
      tlsMode: vlmTls,
    })
    if (vlmModelsLoaded) body.models = vlmModels.map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}) }))
    if (!Number.isInteger(body.timeoutSeconds) || body.timeoutSeconds < 30 || body.timeoutSeconds > 600) {
      setVlmMsg({ kind: 'err', text: t('VLM 超时时间必须是 30–600 秒的整数。', 'VLM timeout must be an integer between 30 and 600 seconds.') })
      return
    }
    if (!body.useTextService && !body.defaultModel) {
      setVlmMsg({ kind: 'err', text: t('请选择或手填 VLM 模型名。', 'Choose or type a VLM model name.') })
      return
    }
    setVlmMsg({ kind: 'info', text: t('正在保存 VLM 设置…', 'Saving VLM settings…') })
    run(async () => {
      try {
        const r = await api('vlm/settings', body)
        if (r.settings) applyVlm(r.settings)
        try { await refresh() } catch (e2) { /* saved; reload can be retried */ }
        const p = r.probe || {}
        if (p.ok) {
          setVlmMsg({ kind: 'ok', text: t('VLM 设置已保存，连接正常。', 'VLM settings saved. Connection OK.') })
          notice(t('VLM 设置已保存', 'VLM settings saved'))
        } else {
          setVlmMsg({ kind: 'warn', text: t('VLM 设置已保存，模型列表检查未通过。', 'VLM settings saved, but the model list check failed. ') + (p.error || '') })
          notice(t('VLM 设置已保存，但模型检查未通过', 'VLM settings saved, but the model check failed'), 'warn')
        }
      } catch (e) {
        setVlmMsg({ kind: 'err', text: t('保存 VLM 设置失败。', 'Failed to save VLM settings. ') + String(e && e.message || e) })
      }
    })
  }

  // ── 连接与地址 ───────────────────────────────────────────────────────────

  const isLoopbackHost = (hostname) => {
    const host = String(hostname || '').toLowerCase()
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  }
  // 离线默认允许本机与本地 Docker 宿主别名（与默认配置的 host.docker.internal 对齐）。
  const isLocalServiceHost = (hostname) => {
    const host = String(hostname || '').toLowerCase()
    return isLoopbackHost(host) || host === 'host.docker.internal'
  }

  const validateSvcAddresses = () => {
    const items = [
      {
        value: svc.wd14,
        bad: t('WD14 地址格式无效。', 'WD14 address is invalid.'),
        proto: t('WD14 地址必须使用 http 或 https。', 'WD14 address must use http or https.'),
        loop: t('WD14：离线模式只允许本机与本地服务地址（127.0.0.1 / localhost / [::1] / host.docker.internal）。', 'WD14: offline mode only allows local addresses (127.0.0.1 / localhost / [::1] / host.docker.internal).'),
      },
      {
        value: svc.booru,
        bad: t('Danbooru 地址格式无效。', 'Danbooru address is invalid.'),
        proto: t('Danbooru 地址必须使用 http 或 https。', 'Danbooru address must use http or https.'),
        loop: t('Danbooru：离线模式只允许本机与本地服务地址（127.0.0.1 / localhost / [::1] / host.docker.internal）。', 'Danbooru: offline mode only allows local addresses (127.0.0.1 / localhost / [::1] / host.docker.internal).'),
      },
      {
        value: svc.viking,
        bad: t('OpenViking 地址格式无效。', 'OpenViking address is invalid.'),
        proto: t('OpenViking 地址必须使用 http 或 https。', 'OpenViking address must use http or https.'),
        loop: t('OpenViking：离线模式只允许本机与本地服务地址（127.0.0.1 / localhost / [::1] / host.docker.internal）。', 'OpenViking: offline mode only allows local addresses (127.0.0.1 / localhost / [::1] / host.docker.internal).'),
      },
    ]
    for (const it of items) {
      const v = String(it.value || '').trim()
      if (!v) continue
      let u
      try { u = new URL(v) } catch (e) { return it.bad }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return it.proto
      if (!svc.online && !isLocalServiceHost(u.hostname)) return it.loop
    }
    return null
  }

  const saveServices = () => {
    const bad = validateSvcAddresses()
    if (bad) {
      setSvcMsg({ kind: 'err', text: bad })
      return
    }
    const body = { wd14: svc.wd14.trim(), booru: svc.booru.trim(), viking: svc.viking.trim(), online: svc.online === true }
    setSvcMsg({ kind: 'info', text: t('保存中…', 'Saving…') })
    run(async () => {
      try {
        const r = await api('services', body)
        const online = r.online === true
        setSvc({ wd14: r.wd14 || '', booru: r.booru || '', viking: r.viking || '', online })
        svcDirtyRef.current = false
        try { await refresh() } catch (e2) { /* saved; reload can be retried */ }
        setSvcMsg({ kind: 'ok', text: online
          ? t('连接设置已保存。已允许外网连接，请确认地址与密钥可信。', 'Connection settings saved. External connections are allowed; make sure addresses and keys are trusted.')
          : t('连接设置已保存。离线模式仅允许回环服务，外网访问被阻止。', 'Connection settings saved. Offline mode allows loopback services only; external access is blocked.') })
        notice(t('连接设置已保存', 'Connection settings saved'))
      } catch (e) {
        setSvcMsg({ kind: 'err', text: t('保存连接设置失败：', 'Failed to save connection settings: ') + String(e && e.message || e) })
      }
    })
  }

  const runProbe = () => {
    setProbeMsg({ kind: 'info', text: t('检测中…', 'Probing…') })
    setProbeLines([])
    run(async () => {
      try {
        const r = await api('probe', {})
        const lines = []
        const l = r.llm || {}
        lines.push(t('LLM：', 'LLM: ') + (l.ok
          ? t('可用（' + (l.base || '') + '，' + (l.available || 0) + ' 个模型）', 'OK (' + (l.base || '') + ', ' + (l.available || 0) + ' models)')
          : t('不可用 — ' + (l.error || '?'), 'Unavailable — ' + (l.error || '?'))))
        const v = r.vlm || {}
        lines.push(t('VLM：', 'VLM: ') + (v.disabled
          ? t('已停用', 'Disabled')
          : v.ok ? t('可用（' + (v.base || '') + '）', 'OK (' + (v.base || '') + ')')
            : t('连接失败 ' + (v.error || '?'), 'Connection failed: ' + (v.error || '?'))))
        const w = r.wd14 || {}
        lines.push(t('WD14：', 'WD14: ') + (w.ok
          ? t('可用（' + (w.model || '') + '，' + (w.loaded ? '模型已加载' : '未加载') + '）', 'OK (' + (w.model || '') + ', ' + (w.loaded ? 'model loaded' : 'not loaded') + ')')
          : t('不可用 — ' + (w.error || '?'), 'Unavailable — ' + (w.error || '?'))))
        const vk = Array.isArray(r.viking) ? r.viking : []
        const vkText = vk.length
          ? vk.map((item) => (item.name || '?') + ' ' + (item.ok
            ? (item.disabled ? t('已停用', 'disabled') : t('可用', 'OK'))
            : t('不可用 — ' + (item.error || '?'), 'unavailable — ' + (item.error || '?')))).join(t('；', '; '))
          : t('未配置', 'Not configured')
        lines.push(t('OpenViking：', 'OpenViking: ') + vkText)
        const b = r.booru || {}
        lines.push(t('Danbooru：', 'Danbooru: ') + (b.disabled
          ? t('已停用', 'Disabled')
          : b.ok ? t('可用（' + (b.base || '') + '）', 'OK (' + (b.base || '') + ')')
            : t('不可用 — ' + (b.error || '?'), 'Unavailable — ' + (b.error || '?'))))
        setProbeLines(lines)
        setProbeMsg(null)
      } catch (e) {
        setProbeMsg({ kind: 'err', text: t('检测失败：', 'Probe failed: ') + String(e && e.message || e) })
      }
    })
  }

  // ── 规则 ────────────────────────────────────────────────────────────────

  const saveRules = () => {
    let parsed
    try {
      parsed = JSON.parse(rulesText)
    } catch (e) {
      setRulesMsg({ kind: 'err', text: t('规则不是合法 JSON：', 'Rules are not valid JSON: ') + String(e && e.message || e) })
      return
    }
    setRulesMsg({ kind: 'info', text: t('保存中…', 'Saving…') })
    run(async () => {
      try {
        const r = await api('rules', { rules: parsed })
        const msgs = [{ kind: 'ok', text: r.note || t('已保存', 'Saved') }]
        if (r.saved) msgs.push({ kind: 'muted', text: t('写入：', 'Written to: ') + r.saved })
        if (r.backup) msgs.push({ kind: 'muted', text: t('备份：', 'Backup: ') + r.backup })
        setRulesMsg(msgs)
        if (r.presets) {
          setRulesData((prev) => Object.assign({}, prev || {}, { presets: r.presets, families: r.families || (prev && prev.families) }))
        }
        try {
          const fresh = await api('rules')
          setRulesData(fresh)
          setRulesText(JSON.stringify(fresh.rules, null, 2))
          rulesDirtyRef.current = false
          if (fresh.warning) msgs.push({ kind: 'warn', text: fresh.warning })
          setRulesMsg(msgs.slice())
        } catch (e2) { /* keep the saved acknowledgement */ }
        try { await refresh() } catch (e2) { /* saved; reload can be retried */ }
        notice(t('规则已保存', 'Rules saved'))
      } catch (e) {
        setRulesMsg({ kind: 'err', text: t('保存失败：', 'Save failed: ') + String(e && e.message || e) })
      }
    })
  }

  const reloadRules = () => {
    setRulesMsg({ kind: 'info', text: t('重新载入中…', 'Reloading…') })
    run(async () => {
      try {
        const r = await api('rules')
        setRulesData(r)
        setRulesText(JSON.stringify(r.rules, null, 2))
        rulesDirtyRef.current = false
        setRulesMsg(buildRulesNote(r))
      } catch (e) {
        setRulesMsg({ kind: 'err', text: t('读取规则失败：', 'Failed to load rules: ') + String(e && e.message || e) })
      }
    })
  }

  const copyRules = () => {
    run(async () => {
      const text = rulesText
      let ok = false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text)
          ok = true
        }
      } catch (e) { ok = false }
      if (!ok && rulesRef.current) {
        try {
          rulesRef.current.focus()
          rulesRef.current.select()
          ok = typeof document !== 'undefined' && typeof document.execCommand === 'function' && document.execCommand('copy')
        } catch (e) { ok = false }
      }
      setRulesMsg(ok
        ? { kind: 'ok', text: t('已复制规则全文。', 'Copied the full rules JSON.') }
        : { kind: 'warn', text: t('复制失败，请手动选择文本复制。', 'Copy failed; select the text and copy manually.') })
    })
  }

  // ── 副作用 ──────────────────────────────────────────────────────────────

  useEffect(() => {
    if (vlm && typeof vlm === 'object' && !vlmDirtyRef.current) applyVlm(vlm)
  }, [vlm])

  useEffect(() => {
    vlmFormRef.current = JSON.stringify({
      shared: vlmShared,
      base: vlmShared ? '' : vlmBase.trim(),
      tls: vlmTls,
      timeout: String(vlmTimeout),
      key: vlmShared ? '' : vlmKey.trim(),
      clear: vlmShared ? false : vlmKeyClear,
    })
  })

  useEffect(() => {
    let alive = true
    if (tab === 'settings' && !settingsLoadedRef.current) {
      const controller = new AbortController()
      ;(async () => {
        try {
          const r = await api('settings', undefined, controller.signal)
          if (!alive) return
          if (!textDirtyRef.current) applyText(r)
          if (!r.baseURL || !r.hasApiKey) {
            setTextMsg({ kind: 'warn', text: t('还没配置好。填 API 地址后点「获取模型列表」验证，再「保存」；本机服务密钥可留空。', 'Not configured yet. Enter the API URL, click "Fetch model list" to verify, then "Save"; the key can be left blank for local services.') })
          } else {
            setTextMsg(null)
          }
        } catch (e) {
          if (alive && !controller.signal.aborted && !promptLabAborted(e)) {
            setTextMsg({ kind: 'err', text: t('读取设置失败：', 'Failed to load settings: ') + String(e && e.message || e) })
          }
        }
        try {
          const r = await api('services', undefined, controller.signal)
          if (!alive) return
          if (!svcDirtyRef.current) {
            setSvc({ wd14: r.wd14 || '', booru: r.booru || '', viking: r.viking || '', online: r.online === true })
          }
          setSvcMsg(null)
        } catch (e) {
          if (alive && !controller.signal.aborted && !promptLabAborted(e)) {
            setSvcMsg({ kind: 'err', text: t('读取连接设置失败：', 'Failed to load connection settings: ') + String(e && e.message || e) })
          }
        }
        if (alive) settingsLoadedRef.current = true
      })()
      return () => { alive = false; controller.abort() }
    }
    if (tab === 'rules' && !rulesLoadedRef.current) {
      const controller = new AbortController()
      ;(async () => {
        try {
          const r = await api('rules', undefined, controller.signal)
          if (!alive) return
          setRulesData(r)
          if (!rulesDirtyRef.current) setRulesText(JSON.stringify(r.rules, null, 2))
          setRulesMsg(buildRulesNote(r))
          rulesLoadedRef.current = true
        } catch (e) {
          if (alive && !controller.signal.aborted && !promptLabAborted(e)) {
            setRulesMsg({ kind: 'err', text: t('读取规则失败：', 'Failed to load rules: ') + String(e && e.message || e) })
          }
        }
      })()
      return () => { alive = false; controller.abort() }
    }
    return () => { alive = false }
  }, [tab])

  // ── 渲染 ────────────────────────────────────────────────────────────────

  const textCur = textModel.trim()
  const textModelOptions = []
  if (!textModels.length) {
    textModelOptions.push(h('option', { key: 'tm-empty', value: '' }, t('（先获取模型列表）', '(Fetch the model list first)')))
  } else {
    textModelOptions.push(h('option', { key: 'tm-none', value: '' }, t('（选择模型或在右侧手填）', '(Choose a model or type on the right)')))
    textModels.forEach((m, i) => {
      textModelOptions.push(h('option', { key: 'tm-' + i, value: m.id }, m.label ? m.label + ' · ' + m.id : m.id))
    })
    if (textCur && !textModels.some((m) => m.id === textCur)) {
      textModelOptions.push(h('option', { key: 'tm-cur', value: textCur }, textCur + t('（当前默认，不在列表中）', ' (current default, not in list)')))
    }
  }

  const vlmCur = vlmModel.trim()
  const vlmModelOptions = [
    h('option', { key: 'vm-none', value: '' }, t('选择模型或在右侧手填', 'Choose a model or type on the right')),
  ]
  vlmModels.forEach((m, i) => {
    vlmModelOptions.push(h('option', { key: 'vm-' + i, value: m.id }, m.label ? m.label + ' · ' + m.id : m.id))
  })
  if (vlmCur && !vlmModels.some((m) => m.id === vlmCur)) {
    vlmModelOptions.push(h('option', { key: 'vm-cur', value: vlmCur }, vlmCur))
  }

  const textKeyState = textKeyClear
    ? t('（保存后清除）', '(will be cleared on save)')
    : (textView && textView.hasApiKey)
      ? t('（已由 DSH 凭据服务保管，留空不修改）', '(kept by DSH credentials; leave blank to keep)')
      : t('（未配置，可选）', '(not configured, optional)')
  const vlmKeyState = vlmKeyClear
    ? t('（保存后清除）', '(will be cleared on save)')
    : (vlmView && vlmView.hasApiKey)
      ? t('（已由 DSH 凭据服务保管，留空不修改）', '(kept by DSH credentials; leave blank to keep)')
      : t('（未配置，可选）', '(not configured, optional)')
  const textUrlChanged = !!(textView && textView.hasApiKey && textView.baseURL && textCur && textBase.trim() !== textView.baseURL)
  const vlmUrlChanged = !!(vlmView && vlmView.hasApiKey && vlmBase.trim() && vlmBase.trim() !== (vlmView.baseURL || ''))

  const renderPresets = () => {
    const presets = (rulesData && Array.isArray(rulesData.presets)) ? rulesData.presets : []
    if (!presets.length) return h('div', { className: 'pl-muted' }, t('没有族规则', 'No family rules'))
    return h('div', { className: 'pl-stack' }, presets.map((p, pi) => {
      const params = p.params || {}
      const kids = []
      kids.push(h('div', { key: 'head', className: 'pl-row' },
        h('strong', null, p.label || p.id || ''),
        p.kind ? h('span', { className: 'pl-muted' }, p.kind) : null))
      if (p.qualityPrefix) {
        kids.push(h('div', { key: 'qp', className: 'pl-muted' }, t('正向前缀：', 'Positive prefix: '), h('code', null, p.qualityPrefix)))
      }
      if (params.steps || params.cfg) {
        kids.push(h('div', { key: 'params', className: 'pl-muted' },
          t('参数：', 'Parameters: ') + 'steps=' + String(params.steps || '-') + '  cfg=' + String(params.cfg || '-') +
          (params.sampler ? '  sampler=' + String(params.sampler) : '') + '  size=' + String(params.size || '-')))
      }
      const styles = Array.isArray(p.styles) ? p.styles : []
      if (styles.length) {
        kids.push(h('div', { key: 'styles', className: 'pl-stack' },
          h('div', { className: 'pl-muted' }, t('风格档（预设）', 'Style presets')),
          styles.map((s, si) => h('div', { key: 'style-' + si, className: 'pl-card pl-stack' },
            h('div', null, h('strong', null, s.label || s.key || ''), ' ', h('span', { className: 'pl-muted' }, s.key || '')),
            s.qualityPrefix ? h('div', { className: 'pl-muted' }, t('前缀：', 'Prefix: '), h('code', null, s.qualityPrefix)) : null,
            Array.isArray(s.rules) && s.rules.length
              ? h('div', { className: 'pl-stack' }, s.rules.map((r, ri) => h('div', { key: 'r-' + ri }, '· ' + r)))
              : null))))
      }
      return h('div', { key: 'preset-' + pi, className: 'pl-card pl-stack' }, kids)
    }))
  }

  if (tab === 'rules') {
    return h('div', { className: 'pl-stack' },
      h('div', { className: 'pl-card pl-stack' },
        h('h3', null, t('⚙ 提示词规则与预设', '⚙ Prompt rules & presets')),
        h('div', { className: 'pl-muted' }, t('改完点保存即写入 DSH 本地存储（自动保留上一份有效备份），下次请求生效。', 'Click Save to write into DSH local storage (the previous valid copy is kept as backup); changes apply on the next request.')),
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', className: rulePane === 'presets' ? 'pl-primary' : '', onClick: () => setRulePane('presets') }, t('预设总览', 'Preset overview')),
          h('button', { type: 'button', className: rulePane === 'edit' ? 'pl-primary' : '', onClick: () => setRulePane('edit') }, t('编辑 JSON', 'Edit JSON'))),
        showMsgs(rulesMsg),
        rulePane === 'presets'
          ? h('div', { className: 'pl-stack' },
            h('div', { className: 'pl-muted' }, t('上方是各族的风格档与推荐参数，只读展示。', 'Above are each family\'s style presets and recommended parameters, shown read-only.')),
            renderPresets())
          : h('div', { className: 'pl-stack' },
            h('div', { className: 'pl-field' },
              h('label', null, t('规则原文（JSON）', 'Rules source (JSON)')),
              h('textarea', {
                ref: rulesRef,
                className: 'pl-grow',
                rows: 18,
                spellCheck: false,
                value: rulesText,
                onChange: (e) => { rulesDirtyRef.current = true; setRulesText(e.target.value) },
              })),
            h('div', { className: 'pl-row' },
              h('button', { type: 'button', className: 'pl-primary', onClick: saveRules, disabled: isBusy || !(rulesData && rulesData.writable) }, t('保存规则', 'Save rules')),
              h('button', { type: 'button', onClick: reloadRules, disabled: isBusy }, t('重新载入', 'Reload')),
              h('button', { type: 'button', onClick: copyRules, disabled: isBusy }, t('复制全文', 'Copy all'))))))
  }

  if (tab !== 'settings') return null

  const modelCard = h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('🔌 模型服务设置', '🔌 Model service settings')),
    h('div', { className: 'pl-muted' }, t('填任何 OpenAI 兼容服务的地址与密钥（本机服务密钥非必填，可留空）。保存后立即生效，无需重启。密钥由 DSH 凭据服务保管，界面只显示是否已配置。', 'Enter the URL and key of any OpenAI-compatible service (the key is optional for local services). Changes take effect immediately after saving, no restart needed. Keys are kept by the DSH credentials service; the UI only shows whether one is configured.')),
    h('div', { className: 'pl-muted' }, t('密钥留空表示不修改已保存的密钥；切换 API 地址会清除旧密钥。', 'Leave the key blank to keep the saved key; changing the API URL clears the old key.')),
    h('h4', null, t('文本模型服务', 'Text model service')),
    h('div', { className: 'pl-field' },
      h('label', null, t('API 地址（baseURL，通常以 /v1 结尾）', 'API URL (baseURL, usually ends with /v1)')),
      h('input', {
        type: 'text',
        value: textBase,
        placeholder: t('例：http://127.0.0.1:11434/v1 或 https://api.openai.com/v1', 'e.g. http://127.0.0.1:11434/v1 or https://api.openai.com/v1'),
        onChange: (e) => { textDirtyRef.current = true; setTextBase(e.target.value) },
      }),
      h('div', { className: 'pl-muted' }, t('更换服务地址时，请填写新服务的 Key。', 'When changing the service URL, enter the key for the new service.')),
      textUrlChanged ? h('div', { className: 'pl-warn' }, t('服务地址已变更：不会沿用旧密钥，请填写新服务的 API Key。', 'The service URL changed: the old key will not be reused. Enter the API key for the new service.')) : null,
      textView && textView.offlineBlocked ? h('div', { className: 'pl-warn' }, t('离线模式：当前文本模型地址不是本机或本地服务地址，已保存的远程服务配置暂不生效。可开启「允许外网连接」或改为本机地址。', 'Offline mode: the saved text model URL is not a local address, so the remote configuration is not used. Allow external connections or switch to a local address.')) : null),
    h('div', { className: 'pl-field' },
      h('label', null, t('User-Agent', 'User-Agent')),
      h('select', { value: textUA, onChange: (e) => { textDirtyRef.current = true; setTextUA(e.target.value) } },
        h('option', { value: 'runtime' }, t('运行时默认', 'Runtime default')),
        h('option', { value: 'prompt-lab' }, t('Prompt Lab（带版本号）', 'Prompt Lab (with version)')),
        h('option', { value: 'codex-desktop' }, t('本机 Codex Desktop（0.174.0-alpha.17）', 'Local Codex Desktop (0.174.0-alpha.17)')),
        h('option', { value: 'codex-cli' }, t('本机 Codex CLI（codex_cli_rs/0.174.0-alpha.17）', 'Local Codex CLI (codex_cli_rs/0.174.0-alpha.17)')))),
    h('div', { className: 'pl-field' },
      h('label', null, t('证书校验', 'Certificate verification')),
      h('select', { value: textTls, onChange: (e) => { textDirtyRef.current = true; setTextTls(e.target.value) } },
        h('option', { value: 'verify' }, t('严格校验（推荐）', 'Strict verification (recommended)')),
        h('option', { value: 'allowSelfSigned' }, t('允许自签证书', 'Allow self-signed certificates'))),
      h('div', { className: 'pl-muted' }, t('公网服务保持严格校验；只有对端是已确认可信的内网自签网关时才放宽。', 'Keep strict verification for public services; relax it only for a trusted internal self-signed gateway.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('API Key', 'API Key') + ' ' + textKeyState),
      h('div', { className: 'pl-row' },
        h('input', {
          type: 'password',
          autoComplete: 'new-password',
          className: 'pl-grow',
          value: textKey,
          placeholder: textView && textView.hasApiKey ? t('已保存（留空则不修改）', 'Saved (leave blank to keep)') : t('未设置', 'Not set'),
          onChange: (e) => { textDirtyRef.current = true; setTextKey(e.target.value); if (e.target.value.trim()) setTextKeyClear(false) },
        }),
        h('button', { type: 'button', onClick: markTextKeyClear, disabled: isBusy }, t('清除', 'Clear')))),
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', onClick: fetchTextModels, disabled: isBusy }, t('获取模型列表', 'Fetch model list')),
      h('button', { type: 'button', className: 'pl-primary', onClick: saveText, disabled: isBusy }, t('保存', 'Save'))),
    showMsgs(textMsg),
    h('div', { className: 'pl-field' },
      h('label', null, t('默认模型', 'Default model')),
      h('div', { className: 'pl-row' },
        h('select', {
          className: 'pl-grow',
          value: textModels.length ? textCur : '',
          onChange: (e) => { if (e.target.value) { textDirtyRef.current = true; setTextModel(e.target.value) } },
        }, textModelOptions),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: textModel,
          placeholder: t('或手填模型名', 'Or type a model name'),
          onChange: (e) => { textDirtyRef.current = true; setTextModel(e.target.value) },
        })),
      h('div', { className: 'pl-muted' }, t('下拉框来自「获取模型列表」；服务不支持该接口时可直接手填模型名。', 'The dropdown comes from "Fetch model list"; if the service does not support that endpoint, type the model name manually.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('已保存的模型清单（可选，手动维护）', 'Saved model list (optional, manual)')),
      h('textarea', {
        className: 'pl-grow',
        rows: 6,
        value: textModelsText,
        placeholder: t('留空则使用服务返回的列表。手填格式（JSON 数组）：\n[\n  {"id": "gpt-4o-mini", "label": "GPT-4o mini"},\n  {"id": "claude-sonnet-4", "label": "Claude Sonnet 4"}\n]', 'Leave blank to use the list returned by the service. Manual format (JSON array):\n[\n  {"id": "gpt-4o-mini", "label": "GPT-4o mini"},\n  {"id": "claude-sonnet-4", "label": "Claude Sonnet 4"}\n]'),
        onChange: (e) => { textDirtyRef.current = true; setTextModelsText(e.target.value) },
      }),
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', onClick: useFetchedModels, disabled: isBusy }, t('把刚才获取的列表填进来', 'Use the fetched list')))),
    h('h4', null, t('VLM 图像反推服务', 'VLM image reverse service')),
    h('div', { className: 'pl-field' },
      h('label', null, t('服务连接', 'Service connection')),
      h('select', {
        value: vlmShared ? 'shared' : 'independent',
        onChange: (e) => { vlmDirtyRef.current = true; setVlmShared(e.target.value === 'shared'); setVlmModels([]); setVlmModelsLoaded(false) },
      },
        h('option', { value: 'shared' }, t('沿用文本服务的地址与 Key', 'Reuse the text service URL and key')),
        h('option', { value: 'independent' }, t('独立配置', 'Independent configuration')))),
    !vlmShared ? h('div', { className: 'pl-stack' },
      h('div', { className: 'pl-field' },
        h('label', null, t('VLM API 地址（通常以 /v1 结尾）', 'VLM API URL (usually ends with /v1)')),
        h('input', {
          type: 'text',
          value: vlmBase,
          placeholder: 'https://example.com/v1',
          onChange: (e) => { vlmDirtyRef.current = true; setVlmBase(e.target.value); setVlmModels([]); setVlmModelsLoaded(false) },
        }),
        h('div', { className: 'pl-muted' }, t('更换服务地址时，请填写新服务的 Key。', 'When changing the service URL, enter the key for the new service.')),
        vlmUrlChanged ? h('div', { className: 'pl-warn' }, t('服务地址已变更：不会沿用旧密钥，请填写新服务的 API Key。', 'The service URL changed: the old key will not be reused. Enter the API key for the new service.')) : null),
      h('div', { className: 'pl-field' },
        h('label', null, t('VLM API Key', 'VLM API Key') + ' ' + vlmKeyState),
        h('div', { className: 'pl-row' },
          h('input', {
            type: 'password',
            autoComplete: 'new-password',
            className: 'pl-grow',
            value: vlmKey,
          placeholder: vlmView && vlmView.hasApiKey ? t('已保存（留空则不修改）', 'Saved (leave blank to keep)') : t('未设置', 'Not set'),
          onChange: (e) => { vlmDirtyRef.current = true; setVlmKey(e.target.value); if (e.target.value.trim()) setVlmKeyClear(false) },
        }),
          h('button', { type: 'button', onClick: markVlmKeyClear, disabled: isBusy }, t('清除', 'Clear'))))) : null,
    h('div', { className: 'pl-field' },
      h('label', null, t('VLM 模型', 'VLM model')),
      h('div', { className: 'pl-row' },
        h('select', { className: 'pl-grow', value: vlmCur, onChange: (e) => { vlmDirtyRef.current = true; setVlmModel(e.target.value) } }, vlmModelOptions),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: vlmModel,
          placeholder: t('或手填支持图片输入的模型名', 'Or type a vision-capable model name'),
          onChange: (e) => { vlmDirtyRef.current = true; setVlmModel(e.target.value) },
        })),
      h('div', { className: 'pl-muted' }, t('沿用文本连接时，模型留空可使用文本服务的默认模型。', 'When reusing the text connection, leave the model blank to use the text service default model.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('VLM 思考强度', 'VLM reasoning effort')),
      h('select', { value: vlmEffort, onChange: (e) => { vlmDirtyRef.current = true; setVlmEffort(e.target.value) } },
        h('option', { value: 'auto' }, t('模型默认', 'Model default')),
        h('option', { value: 'low' }, t('低', 'Low')),
        h('option', { value: 'medium' }, t('中', 'Medium')),
        h('option', { value: 'high' }, t('高', 'High')))),
    h('div', { className: 'pl-field' },
      h('label', null, t('VLM 请求超时（秒）', 'VLM request timeout (seconds)')),
      h('input', { type: 'number', min: 30, max: 600, step: 1, value: vlmTimeout, onChange: (e) => { vlmDirtyRef.current = true; setVlmTimeout(e.target.value) } }),
      h('div', { className: 'pl-muted' }, t('范围 30–600 秒。上传图片会在浏览器按长边 1536px 等比缩放；NAS 路径图片保持原尺寸。', 'Range 30–600 seconds. Uploaded images are scaled proportionally to a 1536px long edge in the browser; NAS-path images keep their original size.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('证书校验', 'Certificate verification')),
      h('select', { value: vlmTls, onChange: (e) => { vlmDirtyRef.current = true; setVlmTls(e.target.value) } },
        h('option', { value: 'verify' }, t('严格校验（推荐）', 'Strict verification (recommended)')),
        h('option', { value: 'allowSelfSigned' }, t('允许自签证书', 'Allow self-signed certificates'))),
      h('div', { className: 'pl-muted' }, t('内网网关常是自签证书，且证书里的地址与访问地址不一致，此时严格校验会报 fetch failed。仅在确认对端可信时改为「允许自签证书」。', 'Internal gateways often use self-signed certificates whose host does not match the access URL; strict verification then fails with "fetch failed". Switch to "Allow self-signed certificates" only when the peer is trusted.'))),
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', onClick: fetchVlmModels, disabled: isBusy }, t('获取 VLM 模型列表', 'Fetch VLM model list')),
      h('button', { type: 'button', className: 'pl-primary', onClick: saveVlm, disabled: isBusy }, t('保存 VLM 设置', 'Save VLM settings'))),
    showMsgs(vlmMsg))

  const servicesCard = h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('连接与地址', 'Connections & addresses')),
    h('div', { className: 'pl-muted' }, t('独立管理外部连接开关与各辅助服务的地址。留空表示禁用对应服务。修改后点「保存连接设置」生效。', 'Manage the external connection switch and auxiliary service addresses independently. Leave an address blank to disable that service. Changes take effect after clicking "Save connection settings".')),
    h('label', { className: 'pl-check' },
      h('input', { type: 'checkbox', checked: svc.online === true, onChange: (e) => { svcDirtyRef.current = true; setSvc(Object.assign({}, svc, { online: e.target.checked })) } }),
      t('允许外网连接（online）', 'Allow external network connections (online)')),
    svc.online
      ? h('div', { className: 'pl-warn' }, t('已开启外网连接：可访问公网服务，请确认地址与密钥可信。', 'External connections enabled: public services are reachable. Make sure the addresses and keys are trusted.'))
      : h('div', { className: 'pl-muted' }, t('离线模式（默认）：允许本机与本地服务（127.0.0.1 / localhost / [::1] / host.docker.internal），外网访问会被阻止。', 'Offline mode (default): local services (127.0.0.1 / localhost / [::1] / host.docker.internal) are allowed; external access is blocked.')),
    h('div', { className: 'pl-field' },
      h('label', null, t('WD14 地址', 'WD14 address')),
      h('input', { type: 'text', value: svc.wd14, placeholder: 'http://127.0.0.1:7863', onChange: (e) => { svcDirtyRef.current = true; setSvc(Object.assign({}, svc, { wd14: e.target.value })) } }),
      h('div', { className: 'pl-muted' }, t('留空则禁用 WD14。', 'Leave blank to disable WD14.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('Danbooru 地址', 'Danbooru address')),
      h('input', { type: 'text', value: svc.booru, placeholder: 'https://danbooru.donmai.us', onChange: (e) => { svcDirtyRef.current = true; setSvc(Object.assign({}, svc, { booru: e.target.value })) } }),
      h('div', { className: 'pl-muted' }, t('留空则禁用 Danbooru。', 'Leave blank to disable Danbooru.'))),
    h('div', { className: 'pl-field' },
      h('label', null, t('OpenViking 地址', 'OpenViking address')),
      h('input', { type: 'text', value: svc.viking, placeholder: 'http://127.0.0.1:1933', onChange: (e) => { svcDirtyRef.current = true; setSvc(Object.assign({}, svc, { viking: e.target.value })) } }),
      h('div', { className: 'pl-muted' }, t('留空则禁用 OpenViking。', 'Leave blank to disable OpenViking.'))),
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', className: 'pl-primary', onClick: saveServices, disabled: isBusy }, t('保存连接设置', 'Save connection settings'))),
    showMsgs(svcMsg))

  const probeCard = h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('连通性检测', 'Connectivity probe')),
    h('div', { className: 'pl-muted' }, t('同时检测 LLM、VLM、WD14、OpenViking 与 Danbooru 的连通性。', 'Checks connectivity for LLM, VLM, WD14, OpenViking and Danbooru.')),
    h('div', { className: 'pl-row' },
      h('button', { type: 'button', onClick: runProbe, disabled: isBusy }, t('检测服务', 'Probe services'))),
    showMsgs(probeMsg),
    probeLines.length ? h('div', { className: 'pl-result' }, probeLines.join('\n')) : null)

  return h('div', { className: 'pl-stack' }, servicesCard, modelCard, probeCard)
}

    function PromptLabView(props) {
      const sessionId = props && props.sessionId ? String(props.sessionId) : 'default';
      return h(PromptLabApp, { key: sessionId, ctx: hostCtx, sessionId });
    }
    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        hostCtx = ctx;
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'prompt-lab',
          order: 40,
          label: () => promptLabLabel(hostCtx),
        }, PromptLabView));
      },
    };
  },
});
