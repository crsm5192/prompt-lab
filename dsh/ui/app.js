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
