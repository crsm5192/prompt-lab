/**
 * DSH 模型连接设置 —— 默认使用本机 OpenAI-compatible 服务（127.0.0.1:1234/v1）。
 *
 * 与 web/settings.js 的 NAS 版接口保持一致：
 *   - 同步 resolve() / publicView()
 *   - await save(patch)
 *
 * 存储（全部由调用方注入，本模块不读 process.env、不碰文件系统）：
 *   - table       DSH storageDomain.table('state')：同步 get(key)、异步 put(key, JSON 值)，键仅 'llm' 与 'vlm'
 *   - credentials DSH ctx.credentials：resolve/set/unset 字符串 ref
 *                 DSH_PROMPT_LAB_LLM_KEY / DSH_PROMPT_LAB_VLM_KEY；任何接口都不返回明文或掩码预览
 *
 * 密钥绑定：table 记录里的 apiKeyURL 记下密钥是为哪个生效地址写的。
 *   - 生效地址（含默认地址）变化后，旧密钥立即失效（保存时同步从凭据服务移除）
 *   - 同一保存里带了非空 apiKey，则新密钥绑定到新地址
 *   - apiKey 未提供（或回传掩码）= 不改；'' = 明确清除
 *
 * 离线（online !== true）：只允许 http/https 回环地址（127.0.0.1 / localhost / [::1]）。
 *   - 已存的远程 URL 在 publicView() 里照常展示（offlineBlocked: true）
 *   - resolve() 的 baseURL 返回 ''（绝不向远程发请求），apiKey 也强制为 ''
 *   - save() 提交非回环地址直接抛 400
 *
 * 每次业务调用都应独立 await createModelSettings(...)，它每次都从 table + credentials 读现值。
 */

export const CREDENTIAL_REFS = Object.freeze({
  llm: 'DSH_PROMPT_LAB_LLM_KEY',
  vlm: 'DSH_PROMPT_LAB_VLM_KEY',
})

export const MASK = '••••••••'

const PROFILES = ['llm', 'vlm']
const TLS_MODES = ['verify', 'allowSelfSigned']
const USER_AGENT_MODES = ['runtime', 'prompt-lab', 'codex-desktop', 'codex-cli']
const REASONING_EFFORTS = ['auto', 'low', 'medium', 'high']
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

const DEFAULTS = {
  llm: {
    baseURL: 'http://127.0.0.1:1234/v1',
    defaultModel: '',
    models: [],
    timeoutSeconds: 180,
    temperature: { gen: 0.8, refine: 0.4, reverse: 0.4, iterate: 0.4 },
    tlsMode: 'verify',
    userAgentMode: 'runtime',
  },
  vlm: {
    baseURL: '',
    defaultModel: '',
    models: [],
    timeoutSeconds: 120,
    temperature: 0.3,
    tlsMode: 'verify',
    userAgentMode: 'runtime',
    // 未单独配置 VLM 地址时默认复用文本连接（由调用方合并 settings.resolve()）
    useTextService: true,
    reasoningEffort: 'auto',
  },
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 })
}

function clone(value) {
  return structuredClone(value)
}

/** 标准化 API 地址（与 web/llm.js 的 normalizeBaseURL 同规则）：空串返回 ''，非法抛 400。 */
function normalizeURL(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  let url
  try { url = new URL(text) } catch { throw badRequest('API 地址无效') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw badRequest('API 地址必须是不含用户名、密码、查询参数与片段的 http/https URL')
  }
  return url.href.replace(/\/+$/, '')
}

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname || '').toLowerCase())
}

/**
 * 供设置/试探等接口复用的地址校验：返回标准化 URL 字符串（空输入返回 ''），非法或离线远程抛 400。
 * online === true 才视为允许联网；其余一律按离线处理。
 */
export function checkedURL(value, online) {
  const normalized = normalizeURL(value)
  if (!normalized) return ''
  if (online !== true && !isLoopbackHost(new URL(normalized).hostname)) {
    throw badRequest('当前为离线模式，API 地址仅允许本机回环地址（127.0.0.1、localhost 或 [::1]）；如需访问远程服务，请先开启允许联网。')
  }
  return normalized
}

function validateTimeoutSeconds(value) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 30 || n > 600) throw badRequest('VLM 超时时间必须是 30–600 秒的整数。')
  return n
}

/** 读已存的值时只做净化：损坏的旧值回落默认，不能把整个设置拖成 500。 */
function sanitizeTimeoutSeconds(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 30 && n <= 600 ? n : fallback
}

function resolveTlsMode(value) {
  return TLS_MODES.includes(value) ? value : 'verify'
}

function validateTlsMode(value) {
  if (!TLS_MODES.includes(value)) throw badRequest('TLS 证书校验请选择「严格校验」或「允许自签证书」。')
  return value
}

function resolveUserAgentMode(mode) {
  return USER_AGENT_MODES.includes(mode) ? mode : 'runtime'
}

function validateUserAgentMode(mode) {
  if (!USER_AGENT_MODES.includes(mode)) throw badRequest('User-Agent 请选择运行时默认、Prompt Lab 或本机 Codex。')
  return mode
}

function resolveReasoningEffort(value) {
  return REASONING_EFFORTS.includes(value) ? value : 'auto'
}

function validateReasoningEffort(value) {
  if (!REASONING_EFFORTS.includes(value)) throw badRequest('未知思考强度')
  return value
}

function cleanModels(list) {
  return list
    .map((m) => {
      if (typeof m === 'string') return { id: m.trim() }
      if (m && typeof m === 'object' && m.id) {
        const out = { id: String(m.id).trim() }
        if (m.label) out.label = String(m.label)
        if (m.contextWindow) out.contextWindow = Number(m.contextWindow)
        if (m.maxTokens) out.maxTokens = Number(m.maxTokens)
        return out
      }
      return null
    })
    .filter((m) => m && m.id)
}

/**
 * 读表记录时只保留声明过的字段并逐项校验；未知字段一律丢弃，不会原样回写。
 * 这里不认识 apiKey（密钥只住在 credentials）。
 */
function sanitizeRecord(raw, profile) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  if (raw.baseURL !== undefined) {
    try { const v = normalizeURL(raw.baseURL); if (v) out.baseURL = v } catch { /* 丢弃损坏旧值 */ }
  }
  if (typeof raw.defaultModel === 'string') {
    const v = raw.defaultModel.trim()
    if (v || profile === 'vlm') out.defaultModel = v
  }
  if (raw.models !== undefined) {
    const clean = Array.isArray(raw.models) ? cleanModels(raw.models) : []
    if (clean.length || profile === 'vlm') out.models = clean
  }
  if (USER_AGENT_MODES.includes(raw.userAgentMode)) out.userAgentMode = raw.userAgentMode
  if (TLS_MODES.includes(raw.tlsMode)) out.tlsMode = raw.tlsMode
  if (profile === 'vlm') {
    if (raw.timeoutSeconds !== undefined) {
      const n = Number(raw.timeoutSeconds)
      if (Number.isInteger(n) && n >= 30 && n <= 600) out.timeoutSeconds = n
    }
    if (typeof raw.useTextService === 'boolean') out.useTextService = raw.useTextService
    if (REASONING_EFFORTS.includes(raw.reasoningEffort)) out.reasoningEffort = raw.reasoningEffort
  }
  if (typeof raw.apiKeyURL === 'string') {
    if (raw.apiKeyURL === '') out.apiKeyURL = ''
    else { try { const v = normalizeURL(raw.apiKeyURL); if (v) out.apiKeyURL = v } catch { /* 丢弃损坏绑定 */ } }
  }
  return out
}

/** 读凭据只取可用值，不取 describe（避免任何掩码/预览）。读失败按未配置处理。 */
async function readCredential(credentials, ref) {
  try {
    const result = await credentials.resolve(ref)
    if (typeof result === 'string') return result
    if (result && typeof result.value === 'string') return result.value
    return ''
  } catch {
    return ''
  }
}

/** 同一凭据服务上的保存串行执行（LLM 与 VLM 共用一把队列，禁止隐式交错）。 */
const saveQueues = new WeakMap()
function enqueueSave(credentials, task) {
  const previous = saveQueues.get(credentials) || Promise.resolve()
  const run = previous.then(task)
  const tail = run.then(() => {}, () => {})
  saveQueues.set(credentials, tail)
  tail.then(() => { if (saveQueues.get(credentials) === tail) saveQueues.delete(credentials) })
  return run
}

/**
 * @param {object} table       storageDomain.table('state')：get(key) 同步，put(key, value) 异步
 * @param {object} credentials ctx.credentials：resolve/set/unset
 * @param {boolean} online     true 才允许非回环地址；其余按离线严格限制
 * @returns {Promise<{ settings: object, vlmSettings: object }>}
 */
export async function createModelSettings(table, credentials, online) {
  if (!table || typeof table.get !== 'function' || typeof table.put !== 'function') {
    throw new TypeError('createModelSettings 需要 storageDomain.table("state")')
  }
  if (!credentials || typeof credentials.resolve !== 'function' || typeof credentials.set !== 'function' || typeof credentials.unset !== 'function') {
    throw new TypeError('createModelSettings 需要 ctx.credentials')
  }
  const isOnline = online === true
  const handles = {}
  for (const profile of PROFILES) {
    let raw
    try { raw = table.get(profile) } catch { raw = undefined }
    const record = sanitizeRecord(raw, profile)
    const key = await readCredential(credentials, CREDENTIAL_REFS[profile])
    handles[profile] = makeProfileHandle(profile, record, key, table, credentials, isOnline)
  }
  return { settings: handles.llm, vlmSettings: handles.vlm }
}

function makeProfileHandle(profile, initialRecord, initialKey, table, credentials, isOnline) {
  const d = DEFAULTS[profile]
  let record = initialRecord
  let cachedKey = initialKey

  /** 生效前的原始地址：显式保存的地址优先，否则回落到出厂默认（LLM 为本机，VLM 为空）。 */
  function rawBase() {
    return record.baseURL || d.baseURL || ''
  }

  /** 离线且原始地址不是回环地址 → 阻断实际使用（但仍可展示）。 */
  function isBlocked(raw) {
    if (isOnline || !raw) return false
    try { return !isLoopbackHost(new URL(raw).hostname) } catch { return true }
  }

  function hasStoredModels() {
    return Array.isArray(record.models) && (profile === 'vlm' || record.models.length > 0)
  }

  /** 同步解析出生效配置（与 NAS 版字段一致，另加 offlineBlocked）。 */
  function resolve() {
    const raw = rawBase()
    const blocked = isBlocked(raw)
    const modelsSource = hasStoredModels() ? record.models : (Array.isArray(d.models) ? d.models : [])
    // 密钥只在「未阻断 + 绑定地址与当前生效地址一致」时可用
    const apiKey = !blocked && cachedKey && record.apiKeyURL === raw ? cachedKey : ''
    return {
      baseURL: blocked ? '' : raw,
      apiKey,
      apiKeyEnv: '',
      defaultModel: String(profile === 'vlm' ? (record.defaultModel ?? d.defaultModel ?? '') : (record.defaultModel || d.defaultModel || '')),
      userAgentMode: resolveUserAgentMode(record.userAgentMode),
      models: clone(modelsSource),
      timeoutSeconds: profile === 'vlm'
        ? sanitizeTimeoutSeconds(record.timeoutSeconds, Number(d.timeoutSeconds) || 180)
        : (Number(d.timeoutSeconds) || 180),
      temperature: clone(d.temperature || {}),
      tlsMode: resolveTlsMode(record.tlsMode ?? d.tlsMode),
      ...(profile === 'vlm' ? {
        useTextService: record.useTextService ?? d.useTextService ?? !raw,
        reasoningEffort: resolveReasoningEffort(record.reasoningEffort ?? d.reasoningEffort ?? 'auto'),
      } : {}),
      source: {
        baseURL: record.baseURL ? 'settings' : 'config',
        apiKey: apiKey ? 'settings' : 'none',
        models: hasStoredModels() ? 'settings' : 'config',
      },
      offlineBlocked: blocked,
    }
  }

  /** 给界面的视图：只给布尔与掩码，绝不给明文/预览；被离线阻断的远程地址仍展示原值。 */
  function publicView() {
    const r = resolve()
    return {
      baseURL: rawBase(),
      defaultModel: r.defaultModel,
      userAgentMode: r.userAgentMode,
      models: r.models,
      tlsMode: r.tlsMode,
      ...(profile === 'vlm' ? { useTextService: r.useTextService, reasoningEffort: r.reasoningEffort || 'auto', timeoutSeconds: r.timeoutSeconds } : {}),
      hasApiKey: !!r.apiKey,
      apiKeyMask: r.apiKey ? MASK : '',
      source: { ...r.source },
      offlineBlocked: r.offlineBlocked,
      note: '密钥由 DSH 凭据服务保管，界面只显示是否已配置；切换 API 地址后会清除旧密钥，离线模式仅允许连接本机回环地址。',
    }
  }

  async function reloadFromStore() {
    let raw
    try { raw = table.get(profile) } catch { raw = undefined }
    record = sanitizeRecord(raw, profile)
    cachedKey = await readCredential(credentials, CREDENTIAL_REFS[profile])
  }

  async function doSave(input) {
    const patch = input === undefined || input === null ? {} : input
    if (typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('设置参数无效')

    const cur = record
    const next = { ...cur }

    // —— 先完成全部校验（任何一项失败都不写表、不动凭据）——
    if (profile === 'vlm') {
      if (patch.timeoutSeconds !== undefined) next.timeoutSeconds = validateTimeoutSeconds(patch.timeoutSeconds)
      if (patch.useTextService !== undefined) {
        if (typeof patch.useTextService !== 'boolean') throw badRequest('请选择 VLM 服务连接方式')
        next.useTextService = patch.useTextService
      }
      if (patch.reasoningEffort !== undefined) next.reasoningEffort = validateReasoningEffort(patch.reasoningEffort)
    }
    if (patch.tlsMode !== undefined) next.tlsMode = validateTlsMode(patch.tlsMode)
    if (patch.userAgentMode !== undefined) next.userAgentMode = validateUserAgentMode(patch.userAgentMode)
    if (patch.baseURL !== undefined) {
      const v = checkedURL(patch.baseURL, isOnline)
      if (v) next.baseURL = v
      else delete next.baseURL
    }
    if (patch.defaultModel !== undefined) {
      const v = String(patch.defaultModel || '').trim()
      if (v || profile === 'vlm') next.defaultModel = v
      else delete next.defaultModel
    }
    if (patch.models !== undefined) {
      const clean = cleanModels(Array.isArray(patch.models) ? patch.models : [])
      if (clean.length || profile === 'vlm') next.models = clean
      else delete next.models
    }

    const rawBefore = rawBase()
    const rawAfter = next.baseURL || d.baseURL || ''
    const urlChanged = rawAfter !== rawBefore

    // 密钥语义：未提供 = 不改；'' = 清除；掩码 = 忽略（不改）；其他非空 = 写入
    let keyMode = 'keep'
    let newKey = ''
    if (patch.apiKey !== undefined) {
      const k = String(patch.apiKey || '').trim()
      if (k === '') keyMode = 'clear'
      else if (k === MASK) keyMode = 'keep'
      else { keyMode = 'set'; newKey = k }
    }
    const mustTouchKey = urlChanged || keyMode !== 'keep'

    let wrote = false
    try {
      if (!mustTouchKey) {
        // 地址未变且密钥保持/清除之外无动作：只落设置；顺带清掉与当前地址不符的失效绑定
        if (next.apiKeyURL !== rawAfter) delete next.apiKeyURL
        wrote = true
        await table.put(profile, next)
        record = next
        return resolve()
      }

      // 顺序很重要：先让表里的旧绑定消失，再动凭据，最后才写入新绑定。
      // 任何一步失败，表里都不会出现「新地址 + 旧密钥」的可用组合。
      const withoutBinding = { ...next }
      delete withoutBinding.apiKeyURL
      wrote = true
      await table.put(profile, withoutBinding)
      if (keyMode === 'set') {
        await credentials.set(CREDENTIAL_REFS[profile], newKey)
        const bound = { ...withoutBinding, apiKeyURL: rawAfter }
        await table.put(profile, bound)
        record = bound
        cachedKey = newKey
      } else {
        // 明确清除，或换了地址但没给新密钥：旧密钥一律作废，必须重新填写
        await credentials.unset(CREDENTIAL_REFS[profile])
        record = withoutBinding
        cachedKey = ''
      }
      return resolve()
    } catch (err) {
      if (wrote) {
        try { await reloadFromStore() } catch { /* 保留上次已知状态 */ }
      }
      throw err
    }
  }

  /** 保存设置；返回 Promise<resolve() 结果>。同一凭据服务上的调用串行执行。 */
  function save(patch) {
    return enqueueSave(credentials, () => doSave(patch))
  }

  return { resolve, save, publicView, MASK }
}
