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
