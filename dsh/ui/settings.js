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
