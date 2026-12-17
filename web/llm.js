/**
 * LLM 客户端 —— OpenAI 兼容。
 *
 * 为什么不用 SDK：只用 /v1/chat/completions 与 /v1/models 两个端点，
 * 自己发 fetch 更透明，也少一个依赖（能少则少）。
 *
 * 配置是**运行时可变的**：createLLM(provider) 每次调用都向 provider 取最新配置，
 * 所以在界面上改完 URL/key/模型立即生效，不需要重启。
 */

import { createRequire } from 'node:module'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { logModelCall } from './diagnostics.js'

const DEFAULT_TIMEOUT = 180000

/**
 * TLS 证书校验策略。
 *
 * verify：默认，校验证书链与主机名（公网服务都该用这个）。
 * allowSelfSigned：内网网关常用自签证书，且证书里的 SAN 往往是内网 IP
 *   （例：10.147.18.100:3443 的证书只写了 192.168.5.100），
 *   此时浏览器/curl -k 能过，但 Node 内置 fetch 一定失败。
 *   该档位同时跳过链校验与主机名校验，**只应在明确知道对端是谁时开启**。
 */
export const TLS_MODES = Object.freeze(['verify', 'allowSelfSigned'])

export function resolveTlsMode(value) {
  return TLS_MODES.includes(value) ? value : 'verify'
}

export function validateTlsMode(value) {
  if (!TLS_MODES.includes(value)) {
    throw Object.assign(new Error('TLS 证书校验请选择「严格校验」或「允许自签证书」。'), { status: 400 })
  }
  return value
}

/**
 * 带 TLS 选项的极简 HTTP 客户端。
 *
 * 为什么不用内置 fetch：fetch 不接受 rejectUnauthorized，要绕过只能塞
 * dispatcher（undici.Agent），而运行镜像是打包产物，容器里 `import('undici')`
 * 是 ERR_MODULE_NOT_FOUND，不能依赖。node:https 是内置模块，零新增依赖。
 *
 * 内置 fetch 会自动跟随重定向，这里补上同样的行为（最多 3 跳），
 * 否则网关做 http→https 跳转时行为会和以前不一致。
 *
 * @returns {Promise<{status:number, ok:boolean, text:string}>}
 */
function sendRequest(url, opts = {}) {
  return sendOnce(url, opts, 0)
}

function sendOnce(url, { method = 'GET', headers = {}, body = null, signal, tlsMode } = {}, hop) {
  const u = new URL(url)
  const isHttps = u.protocol === 'https:'
  if (!isHttps && u.protocol !== 'http:') {
    return Promise.reject(Object.assign(new Error('仅支持 http/https 地址'), { networkError: true }))
  }
  const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
  const abortReason = () => signal?.reason ?? Object.assign(new Error('请求已取消'), { name: 'AbortError' })

  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortReason()); return }
    const req = (isHttps ? httpsRequest : httpRequest)({
      hostname: u.hostname.replace(/^\[|\]$/g, ''),
      port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search,
      method,
      ...(isHttps && tlsMode === 'allowSelfSigned' ? { rejectUnauthorized: false } : {}),
      headers: { ...(payload ? { 'Content-Length': payload.length } : {}), ...headers },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('error', (e) => { cleanup(); reject(Object.assign(e, { networkError: true })) })
      res.on('end', () => {
        cleanup()
        const status = res.statusCode || 0
        const location = res.headers.location
        if (location && [301, 302, 303, 307, 308].includes(status)) {
          if (hop >= 3) {
            reject(Object.assign(new Error('重定向次数过多'), { networkError: true }))
            return
          }
          let next
          try { next = new URL(location, u).href }
          catch { reject(Object.assign(new Error('重定向地址无效'), { networkError: true })); return }
          // 303 与 301/302 的 POST 按浏览器惯例降级为 GET 且不带 body
          const downgrade = status === 303 || ((status === 301 || status === 302) && method === 'POST')
          sendOnce(next, { method: downgrade ? 'GET' : method, headers, body: downgrade ? null : body, signal, tlsMode }, hop + 1)
            .then(resolve, reject)
          return
        }
        resolve({ status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') })
      })
    })
    const onAbort = () => req.destroy(abortReason())
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort) }
    req.on('error', (e) => { cleanup(); reject(Object.assign(e, { networkError: true })) })
    signal?.addEventListener('abort', onAbort, { once: true })
    if (payload) req.write(payload)
    req.end()
  })
}

/** 把「自签证书」这类底层 code 带进文案，避免只剩一句 fetch failed。 */
function describeNetworkError(e) {
  const code = e?.code || e?.cause?.code || ''
  const base = String(e?.message || e)
  if (!code || base.includes(code)) return base
  // 可操作的建议放最前面：接口层的 notes 会截断长度，尾巴容易被切掉。
  if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') {
    return `对端是自签证书，可在 VLM 设置里把「证书校验」改为「允许自签证书」（${code}）`
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return `证书域名与访问地址不一致，可改用证书里的地址或「允许自签证书」（${code}）`
  }
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT') {
    return `连不上对端服务（${code}）：请检查地址、端口与容器内网络`
  }
  return `${base}（${code}）`
}

const { version } = createRequire(import.meta.url)('./package.json')
const APP_USER_AGENT = 'PromptLab/' + version
export const USER_AGENT_HEADERS = Object.freeze({
  'prompt-lab': APP_USER_AGENT,
  'codex-desktop': 'Codex Desktop/0.174.0-alpha.17 (Windows 10.0.19045; x86_64) unknown (codex_desktop; 26.1201.41126)',
  'codex-cli': 'codex_cli_rs/0.174.0-alpha.17 (Windows 10.0.19045; x86_64) WindowsTerminal',
})

export function validateReasoningEffort(value) {
  if (!['auto', 'low', 'medium', 'high'].includes(value)) {
    throw Object.assign(new Error('未知思考强度'), { status: 400 })
  }
  return value
}

export function resolveUserAgentMode(mode) {
  return mode === 'runtime' || Object.hasOwn(USER_AGENT_HEADERS, mode) ? mode : 'runtime'
}

export function validateUserAgentMode(mode) {
  if (mode !== 'runtime' && !Object.hasOwn(USER_AGENT_HEADERS, mode)) {
    throw Object.assign(new Error('User-Agent 请选择运行时默认、Prompt Lab 或本机 Codex。'), { status: 400 })
  }
  return mode
}

function userAgentHeader(mode) {
  const ua = Object.hasOwn(USER_AGENT_HEADERS, mode) ? USER_AGENT_HEADERS[mode] : ''
  return ua ? { 'User-Agent': ua } : {}
}

export function normalizeBaseURL(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  let url
  try { url = new URL(text) } catch { throw Object.assign(new Error('API 地址无效'), { status: 400 }) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('API 地址必须是无用户名、查询参数的 http/https URL'), { status: 400 })
  }
  return url.href.replace(/\/+$/, '')
}

/**
 * @param {() => object} provider 返回 { baseURL, apiKey, defaultModel, timeoutSeconds, userAgentMode }
 */
export function createLLM(provider) {
  const current = () => (typeof provider === 'function' ? provider() : provider) || {}

  const base = () => normalizeBaseURL(current().baseURL)
  const key = () => String(current().apiKey || '')
  const defaultModel = () => String(current().defaultModel || '')
  const timeout = () => (Number(current().timeoutSeconds) * 1000) || DEFAULT_TIMEOUT

  /**
   * 调一次模型，返回文本。
   *
   * 支持多模态：传 opts.image 时，user content 变成
   * [{type:'text'}, {type:'image_url'}]（OpenAI 兼容）。
   *
   * @param {object} opts {system, user, image, model, reasoningEffort, temperature, timeoutMs, signal}
   */
  async function chat(opts = {}) {
    opts.signal?.throwIfAborted()
    const cfg = current()
    const b = base()
    if (!b) throw new Error('LLM 地址未配置：请在「设置」里填写 API URL')

    const model = opts.model || defaultModel()
    if (!model) throw new Error('未指定模型：请在「设置」里选择默认模型')

    // 纯文本时 content 是字符串；带图时是数组（OpenAI vision 格式）
    let userContent = opts.user
    if (opts.image) {
      let url = opts.image
      if (typeof opts.image === 'object' && opts.image.b64) {
        const mt = opts.image.mediaType || 'image/jpeg'
        url = `data:${mt};base64,${opts.image.b64}`
      } else if (typeof opts.image === 'object' && opts.image.url) {
        url = opts.image.url
      }
      userContent = [
        { type: 'text', text: String(opts.user || '') },
        { type: 'image_url', image_url: { url } },
      ]
    }

    const body = {
      model,
      messages: [
        ...(opts.system ? [{ role: 'system', content: opts.system }] : []),
        { role: 'user', content: userContent },
      ],
      temperature: opts.temperature === undefined ? 0.7 : Number(opts.temperature),
      stream: false,
    }
    if (opts.reasoningEffort && opts.reasoningEffort !== 'auto') body.reasoning_effort = opts.reasoningEffort

    const thisTimeout = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : timeout()
    const ctrl = new AbortController()
    const cancel = () => ctrl.abort()
    opts.signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => ctrl.abort(), thisTimeout)
    const t0 = Date.now()
    const k = key()
    const knownModel = model === cfg.defaultModel || cfg.models?.some(m => (m.id || m) === model)
    const trace = { model: knownModel && /^[\w./:-]{1,96}$/.test(model) ? model : 'custom',
      input: opts.image ? 'image' : 'text', reasoningEffort: body.reasoning_effort || 'auto',
      timeoutMs: thisTimeout, outcome: 'network_error' }
    if (opts.imageMeta && typeof opts.imageMeta === 'object') {
      for (const key of ['imageBytes', 'imageWidth', 'imageHeight', 'imageResized']) {
        const value = opts.imageMeta[key]
        if (typeof value === 'number' && Number.isFinite(value)) trace[key] = value
        else if (typeof value === 'boolean') trace[key] = value
      }
    } else if (opts.image && typeof opts.image === 'object' && typeof opts.image.b64 === 'string') {
      trace.imageBytes = Math.floor(opts.image.b64.length * 3 / 4)
    }
    try {
      const res = await sendRequest(`${b}/chat/completions`, {
        method: 'POST',
        tlsMode: resolveTlsMode(cfg.tlsMode),
        headers: {
          'Content-Type': 'application/json',
          ...userAgentHeader(cfg.userAgentMode),
          ...(k ? { Authorization: `Bearer ${k}` } : {}),
        },
        body,
        signal: ctrl.signal,
      })

      trace.status = res.status
      const text = res.text
      if (!res.ok) {
        trace.outcome = 'gateway_http'
        if (body.reasoning_effort && [400, 422].includes(res.status) && /reasoning[_ -]effort/i.test(text)) {
          throw Object.assign(new Error('模型接口 ' + res.status + '：当前模型未接受所选思考强度，请切换到「模型默认」或选择其他档位。'),
            { status: 400, code: 'UNSUPPORTED_REASONING_EFFORT' })
        }
        throw new Error(`模型接口 ${res.status}：${text.slice(0, 300)}`)
      }
      let json
      try {
        json = JSON.parse(text)
      } catch {
        trace.outcome = 'gateway_non_json'
        throw new Error(`模型返回非 JSON：${text.slice(0, 200)}`)
      }
      const choice = (json.choices && json.choices[0]) || {}
      const content = (choice.message && choice.message.content) || ''
      trace.finishReason = ['stop', 'length', 'content_filter', 'tool_calls', 'function_call'].includes(choice.finish_reason) ? choice.finish_reason : 'unknown'
      trace.contentChars = typeof content === 'string' ? content.length : 0
      trace.hasReasoning = Boolean(choice.message?.reasoning_content || choice.message?.reasoning)
      if (Number.isSafeInteger(json.usage?.completion_tokens)) trace.completionTokens = json.usage.completion_tokens
      if (Number.isSafeInteger(json.usage?.prompt_tokens)) trace.promptTokens = json.usage.prompt_tokens
      const empty = !content || (typeof content === 'string' && !content.trim())
      trace.outcome = empty ? 'model_empty' : 'ok'
      if (empty && trace.finishReason === 'length' && trace.hasReasoning) {
        trace.outcome = 'reasoning_budget_exhausted'
        throw Object.assign(new Error('模型推理达到上游服务的输出上限，未生成正文。请降低思考强度后重试。'),
          { status: 502, code: 'REASONING_BUDGET_EXHAUSTED' })
      }
      if (empty) throw Object.assign(new Error('模型返回空内容'), { status: 502 })

      return {
        text: content,
        model: json.model || model,
        ms: Date.now() - t0,
        usage: json.usage || null,
      }
    } catch (e) {
      if (ctrl.signal.aborted) trace.outcome = opts.signal?.aborted ? 'client_cancelled' : 'timeout'
      if (opts.signal?.aborted) throw opts.signal.reason
      if (e.name === 'AbortError') throw new Error(`模型调用超时（${thisTimeout / 1000}s）`)
      if (e.networkError) throw Object.assign(new Error(describeNetworkError(e)), { networkError: true, code: e.code })
      throw e
    } finally {
      logModelCall({ ...trace, ms: Date.now() - t0 })
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', cancel)
    }
  }

  /**
   * 拉取模型列表（GET /models）。
   *
   * 允许传入临时覆盖，用于「先在界面上填好再点测试」——
   * 此时还没保存，不能依赖 provider 的当前值。
   *
   * @param {{baseURL?:string, apiKey?:string, userAgentMode?:string}} override
   * @returns {{ok:boolean, base:string, models:Array<{id:string}>, raw?:number, error?:string}}
   */
  async function listModels(override = {}) {
    const cfg = current()
    const uaMode = override.userAgentMode === undefined ? cfg.userAgentMode : validateUserAgentMode(override.userAgentMode)
    const activeBase = base()
    const b = normalizeBaseURL(override.baseURL || activeBase)
    const k = override.apiKey !== undefined && override.apiKey !== '' && override.apiKey !== '••••••••'
      ? String(override.apiKey)
      : (b === activeBase ? key() : '')

    if (!b) return { ok: false, base: b, models: [], error: 'API URL 未配置' }

    try {
      const res = await sendRequest(`${b}/models`, {
        tlsMode: resolveTlsMode(override.tlsMode === undefined ? cfg.tlsMode : override.tlsMode),
        headers: {
          ...userAgentHeader(uaMode),
          ...(k ? { Authorization: `Bearer ${k}` } : {}),
        },
        signal: AbortSignal.timeout(20000),
      })
      const text = res.text
      if (!res.ok) {
        return { ok: false, base: b, models: [], error: `HTTP ${res.status}：${text.slice(0, 200)}` }
      }
      let ids = []
      try {
        const j = JSON.parse(text)
        // 兼容 OpenAI（data[]）、Anthropic 风格、以及裸数组
        const arr = Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : [])
        ids = arr
          .map((m) => (typeof m === 'string' ? m : (m && (m.id || m.name))))
          .filter(Boolean)
          .map(String)
      } catch {
        return { ok: false, base: b, models: [], error: `返回非 JSON：${text.slice(0, 150)}` }
      }
      return { ok: true, base: b, models: ids.map((id) => ({ id })), raw: ids.length }
    } catch (e) {
      const msg = e.name === 'TimeoutError' ? '请求超时（20s）'
        : (e.networkError ? describeNetworkError(e) : String(e.message || e))
      return { ok: false, base: b, models: [], error: msg }
    }
  }

  /** 探测：地址 + key 是否可用（顺便带回模型数）。 */
  async function probe(override = {}) {
    const r = await listModels(override)
    const cfg = current()
    return {
      ok: r.ok,
      base: r.base,
      model: cfg.defaultModel || '',
      tlsMode: resolveTlsMode(cfg.tlsMode),
      available: r.models.length,
      sample: r.models.slice(0, 20).map((m) => m.id),
      error: r.error,
    }
  }

  return {
    chat,
    listModels,
    probe,
    get base() { return base() },
    get defaultModel() { return defaultModel() },
    get hasKey() { return !!key() },
  }
}
