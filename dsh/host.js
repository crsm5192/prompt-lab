/**
 * DSH Host 插件入口（Cordis / DeepSeek Harness）。
 *
 * 与独立 Web 版（web/server.js）共用同一套 web/runtime.js 提示词引擎，
 * 区别仅在于存储与网络边界：
 *   - 存储：DSH storageDomain.open(STATE_DOMAIN_SPEC) → table('state')，键为 'llm' | 'vlm' | 'cabinet' | 'rules' | 'services'
 *   - 密钥：DSH ctx.credentials（DSH_PROMPT_LAB_LLM_KEY / DSH_PROMPT_LAB_VLM_KEY），不读环境变量、不回显明文或前后缀
 *   - 通信：ctx.connection.rpc.handle('/prompt-lab', ...)，仅允许 principal.kind === 'owner'
 *   - 缩略图代理：ctx.connection.fetch.register('/api/prompt-lab/thumb')，仅在 online === true 时代理 https://*.donmai.us
 *   - 工具：可选挂载 prompt_lab_compose（ctx.inject(['tools']) 或直接 ctx.tools）
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLLM, validateTlsMode } from '../web/llm.js'
import { createPromptRuntime } from '../web/runtime.js'
import { createBooru, createViking } from '../web/services.js'
import { asString } from '../web/engine.js'
import { inputError } from '../web/output.js'
import { createModelSettings, checkedURL } from './model-settings.js'
import { createStores } from './stores.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_DIR = join(HERE, '..', 'web')
const DEFAULT_CONFIG = JSON.parse(readFileSync(join(WEB_DIR, 'config.json'), 'utf8'))
const DEFAULT_RULES = JSON.parse(readFileSync(join(WEB_DIR, 'rules.json'), 'utf8'))

const SERVICES_KEY = 'services'
const THUMB_MAX_BYTES = 10 * 1024 * 1024

export const name = 'prompt-lab'
export const inject = ['connection', 'storageDomain', 'credentials', 'webServer']

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 解析 VLM 生效配置（与 web/server.js 的 resolveVlmSettings 对齐）。
 * 共用文本服务时继承 text 的连接与模型列表，同时保留 VLM 自己的 tlsMode、
 * 默认模型优先、reasoningEffort、timeoutSeconds；独立模式使用 VLM 自己的连接。
 * forceShared 供 vlm/models 预览使用：尚未保存的“共用”选择也必须走文本服务。
 */
export function resolveVlmConnection(own, text, { forceShared = false } = {}) {
  if (!forceShared && !own.useTextService) {
    return { ...own, userAgentMode: text.userAgentMode }
  }
  return {
    ...text,
    useTextService: true,
    defaultModel: own.defaultModel || text.defaultModel,
    reasoningEffort: own.reasoningEffort,
    timeoutSeconds: own.timeoutSeconds,
    tlsMode: own.tlsMode,
  }
}

// rc.4 在重新打开 domain 时逐条调用 valueSchema.parse。这里不依赖宿主
// node_modules 的提升结构；具体业务字段仍由各 store 校验（包括规则备份恢复）。
function parseStateRecord(raw) {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isPlainObject(item) || typeof item.id !== 'string' || !Number.isSafeInteger(item.version)
        || typeof item.name !== 'string' || typeof item.text !== 'string' || !['blend', 'prefix'].includes(item.mode)) {
        throw new TypeError('提示词柜存储记录无效')
      }
    }
    return raw
  }
  if (isPlainObject(raw) && [Object.prototype, null].includes(Object.getPrototypeOf(raw))
    && !Object.hasOwn(raw, 'apiKey')) return raw
  throw new TypeError('提示词工作台存储记录无效')
}

export const STATE_DOMAIN_SPEC = Object.freeze({
  name: 'prompt_lab',
  version: 1,
  tables: Object.freeze({
    state: Object.freeze({
      valueSchema: Object.freeze({
        parse: parseStateRecord,
        safeParse(raw) {
          try {
            return { success: true, data: parseStateRecord(raw) }
          } catch (error) {
            return { success: false, error }
          }
        },
      }),
    }),
  }),
})

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return host === 'localhost' || host === '[::1]' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/**
 * 服务连接地址校验（WD14 / Danbooru / OpenViking）：
 * 离线模式允许回环地址与本机容器宿主别名 host.docker.internal；online === true 允许任意有效 http/https 地址。
 */
function validateServiceURL(label, rawValue, online) {
  const text = asString(rawValue).trim()
  if (!text) return ''
  let url
  try {
    url = new URL(text)
  } catch {
    throw inputError(`${label} 地址格式无效`)
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw inputError(`${label} 地址必须是不含用户名、密码、查询参数与片段的 http/https URL`)
  }
  const host = url.hostname.toLowerCase()
  const localAllowed = isLoopbackHost(host) || host === 'host.docker.internal'
  if (online !== true && !localAllowed) {
    throw inputError(`${label}：离线模式仅允许本机服务地址（127.0.0.1 / localhost / [::1] / host.docker.internal）；如需访问外部服务，请先开启允许联网`)
  }
  return url.href.replace(/\/+$/, '')
}

function readServicesRecord(table) {
  let raw
  try { raw = table.get(SERVICES_KEY) } catch { raw = undefined }
  if (!isPlainObject(raw)) {
    return { online: false, wd14: '', booru: '', viking: '' }
  }
  const online = raw.online === true
  const safeField = (val) => {
    const s = asString(val).trim()
    if (!s) return ''
    try {
      const u = new URL(s)
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return ''
      return u.href.replace(/\/+$/, '')
    } catch {
      return ''
    }
  }
  return {
    online,
    wd14: safeField(raw.wd14),
    booru: safeField(raw.booru),
    viking: safeField(raw.viking),
  }
}

function effectiveServiceURL(url, online) {
  if (!url) return ''
  if (online === true) return url
  try {
    const host = new URL(url).hostname.toLowerCase()
    return (isLoopbackHost(host) || host === 'host.docker.internal') ? url : ''
  } catch {
    return ''
  }
}

function validateReversePath(pathValue) {
  const p = asString(pathValue)
  if (!p) return
  if (!p.startsWith('/images/') || p.includes('..') || p.includes('\\') || p.includes('\0')) {
    throw inputError('图片路径必须在 /images/ 下且不能包含路径穿越')
  }
}

function makeSerialQueue() {
  let tail = Promise.resolve()
  return (fn) => {
    const run = tail.then(fn, fn)
    tail = run.then(() => {}, () => {})
    return run
  }
}

function rpcOk(value) {
  return { ok: true, value }
}

function rpcFail(code, message, details = {}) {
  return {
    ok: false,
    error: {
      code: String(code || 'INTERNAL_ERROR'),
      message: String(message || '请求失败'),
      details: isPlainObject(details) ? details : {},
    },
  }
}

function isDonmaiHttpsUrl(raw) {
  const s = asString(raw).trim()
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    const host = u.hostname.toLowerCase()
    if (host === 'donmai.us' || host.endsWith('.donmai.us')) return u.href
    return null
  } catch {
    return null
  }
}

async function readBoundedImageBytes(response, maxBytes) {
  const lenHeader = Number(response.headers.get('content-length'))
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw Object.assign(new Error('缩略图体积超出限制'), { status: 413 })
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) throw Object.assign(new Error('缩略图体积超出限制'), { status: 413 })
    return buf
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw Object.assign(new Error('缩略图体积超出限制'), { status: 413 })
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(STATE_DOMAIN_SPEC)
  ctx.effect(() => () => domain.close())
  const table = domain.table('state')
  const stores = createStores(table, DEFAULT_RULES)

  const enqueueCabinet = makeSerialQueue()
  const enqueueRules = makeSerialQueue()
  const enqueueServices = makeSerialQueue()

  const serializedCabinet = {
    list: () => stores.cabinet.list(),
    select: (selection, mode) => stores.cabinet.select(selection, mode),
    change: (action, body) => enqueueCabinet(() => Promise.resolve(stores.cabinet.change(action, body))),
  }

  const serializedRuleStore = {
    refresh: () => stores.ruleStore.refresh(),
    save: (next) => enqueueRules(() => Promise.resolve(stores.ruleStore.save(next))),
    get warning() { return stores.ruleStore.warning },
  }

  /** 构造一次请求所需的隔离运行时上下文（实时读取存储与凭据）。 */
  async function buildCallEnv(signal) {
    const svc = readServicesRecord(table)
    const online = svc.online === true
    const { settings, vlmSettings } = await createModelSettings(table, ctx.credentials, online)

    const resolveVlm = () => resolveVlmConnection(vlmSettings.resolve(), settings.resolve())
    const resolveSharedVlm = () => resolveVlmConnection(vlmSettings.resolve(), settings.resolve(), { forceShared: true })

    const llm = createLLM(() => settings.resolve())
    const vlm = createLLM(resolveVlm)
    const sharedVlm = createLLM(resolveSharedVlm)
    const independentVlm = createLLM(() => vlmSettings.resolve())

    const wd14Url = effectiveServiceURL(svc.wd14, online)
    const booruUrl = effectiveServiceURL(svc.booru, online)
    const vikingUrl = effectiveServiceURL(svc.viking, online)

    const runtimeConfig = {
      llm: {
        temperature: DEFAULT_CONFIG.llm?.temperature || { gen: 0.8, refine: 0.4, reverse: 0.4, iterate: 0.4 },
        timeoutSeconds: DEFAULT_CONFIG.llm?.timeoutSeconds || 180,
      },
      vlm: {
        enabled: true,
        temperature: DEFAULT_CONFIG.vlm?.temperature ?? 0.3,
        timeoutSeconds: resolveVlm().timeoutSeconds || 120,
        fallbackToWd14: true,
      },
      wd14: {
        enabled: Boolean(wd14Url),
        host: wd14Url || 'http://127.0.0.1:33001',
        threshold: DEFAULT_CONFIG.wd14?.threshold ?? 0.35,
        charThreshold: DEFAULT_CONFIG.wd14?.charThreshold ?? 0.85,
        top: DEFAULT_CONFIG.wd14?.top ?? 80,
        timeoutSeconds: DEFAULT_CONFIG.wd14?.timeoutSeconds ?? 120,
      },
      booru: {
        enabled: Boolean(booruUrl),
        baseURL: booruUrl || 'https://danbooru.donmai.us',
        timeoutSeconds: DEFAULT_CONFIG.booru?.timeoutSeconds ?? 30,
        maxPosts: DEFAULT_CONFIG.booru?.maxPosts ?? 8,
        userAgent: 'PromptLab-DSH/1.0',
      },
      viking: {
        enabled: Boolean(vikingUrl),
        active: 'default',
        instances: vikingUrl ? [{ name: 'default', baseURL: vikingUrl }] : [],
        maxRefs: DEFAULT_CONFIG.viking?.maxRefs ?? 5,
        refTextChars: DEFAULT_CONFIG.viking?.refTextChars ?? 800,
        timeoutMs: DEFAULT_CONFIG.viking?.timeoutMs ?? 60000,
      },
      camera: DEFAULT_CONFIG.camera || {},
    }

    const booru = createBooru(runtimeConfig.booru)
    const viking = createViking(runtimeConfig.viking)
    const activeRules = serializedRuleStore.refresh()

    const runtime = createPromptRuntime({
      config: runtimeConfig,
      rules: activeRules,
      ruleStore: serializedRuleStore,
      cabinet: serializedCabinet,
      llm,
      vlm,
      booru,
      viking,
      resolveVlmSettings: resolveVlm,
      signal,
      plugin: true,
    })

    return {
      svc,
      online,
      settings,
      vlmSettings,
      resolveVlm,
      llm,
      vlm,
      sharedVlm,
      independentVlm,
      runtimeConfig,
      activeRules,
      runtime,
    }
  }

  const ACTIONS = Object.freeze({
    async config(_body, signal) {
      const env = await buildCallEnv(signal)
      const resolved = env.settings.resolve()
      return {
        ok: true,
        families: env.runtime.familyList(),
        camera: env.runtimeConfig.camera,
        models: resolved.models,
        defaultModel: resolved.defaultModel,
        llmBase: resolved.baseURL,
        hasApiKey: Boolean(resolved.apiKey),
        online: env.online,
        rulesPath: 'DSH storageDomain (state.rules)',
        rulesWarning: serializedRuleStore.warning,
        services: {
          wd14: { enabled: env.runtimeConfig.wd14.enabled },
          booru: { enabled: env.runtimeConfig.booru.enabled },
          viking: { enabled: env.runtimeConfig.viking.enabled },
        },
      }
    },

    async settings(body, signal) {
      const env = await buildCallEnv(signal)
      if (body === undefined) {
        return { ok: true, ...env.settings.publicView() }
      }
      if (!isPlainObject(body)) throw inputError('设置参数无效')
      await env.settings.save(body)
      const probe = await env.llm.probe()
      return {
        ok: true,
        saved: true,
        settings: env.settings.publicView(),
        probe,
      }
    },

    async models(body, signal) {
      const env = await buildCallEnv(signal)
      const input = isPlainObject(body) ? body : {}
      const tlsMode = input.tlsMode === undefined ? undefined : validateTlsMode(input.tlsMode)
      const baseURL = input.baseURL === undefined ? undefined : checkedURL(input.baseURL, env.online)
      const r = await env.llm.listModels({
        baseURL,
        apiKey: input.apiKey,
        userAgentMode: input.userAgentMode,
        ...(tlsMode ? { tlsMode } : {}),
      })
      if (!r.ok) throw inputError(r.error || '无法读取模型列表')
      return { ok: true, base: r.base, count: r.models.length, models: r.models }
    },

    async 'vlm/settings'(body, signal) {
      const env = await buildCallEnv(signal)
      if (body === undefined) {
        return { ok: true, ...env.vlmSettings.publicView() }
      }
      if (!isPlainObject(body)) throw inputError('VLM 设置参数无效')
      await env.vlmSettings.save(body)
      const probe = await env.vlm.probe()
      return {
        ok: true,
        saved: true,
        settings: env.vlmSettings.publicView(),
        probe,
      }
    },

    async 'vlm/models'(body, signal) {
      const env = await buildCallEnv(signal)
      const input = isPlainObject(body) ? body : {}
      const useTextService = input.useTextService ?? env.vlmSettings.resolve().useTextService
      if (typeof useTextService !== 'boolean') throw inputError('请选择 VLM 服务连接方式')
      const tlsMode = input.tlsMode === undefined ? undefined : validateTlsMode(input.tlsMode)
      const client = useTextService ? env.sharedVlm : env.independentVlm
      const baseURL = useTextService
        ? undefined
        : (input.baseURL === undefined ? undefined : checkedURL(input.baseURL, env.online))
      const r = await client.listModels({
        ...(useTextService ? {} : {
          baseURL,
          apiKey: input.apiKey,
          userAgentMode: input.userAgentMode,
        }),
        ...(tlsMode ? { tlsMode } : {}),
      })
      if (!r.ok) throw inputError(r.error || '无法读取 VLM 模型列表')
      return { ok: true, base: r.base, count: r.models.length, models: r.models }
    },

    async services(body) {
      if (body === undefined) {
        return { ok: true, ...readServicesRecord(table) }
      }
      if (!isPlainObject(body)) throw inputError('连接设置参数无效')
      return enqueueServices(async () => {
        const cur = readServicesRecord(table)
        const online = body.online === undefined ? cur.online : body.online === true
        const next = {
          online,
          wd14: body.wd14 === undefined ? validateServiceURL('WD14', cur.wd14, online) : validateServiceURL('WD14', body.wd14, online),
          booru: body.booru === undefined ? validateServiceURL('Danbooru', cur.booru, online) : validateServiceURL('Danbooru', body.booru, online),
          viking: body.viking === undefined ? validateServiceURL('OpenViking', cur.viking, online) : validateServiceURL('OpenViking', body.viking, online),
        }
        await table.put(SERVICES_KEY, next)
        return { ok: true, ...next }
      })
    },

    async cabinet(body) {
      if (body === undefined) {
        return { ok: true, items: serializedCabinet.list() }
      }
      if (!isPlainObject(body)) throw inputError('提示词柜请求格式无效')
      const action = asString(body.action)
      if (!['create', 'update', 'delete', 'reorder'].includes(action)) {
        throw inputError(`未知提示词柜操作：${action || '(空)'}`)
      }
      const items = await serializedCabinet.change(action, body)
      return { ok: true, items }
    },

    async rules(body, signal) {
      if (body === undefined) {
        const env = await buildCallEnv(signal)
        return {
          ok: true,
          source: 'DSH storageDomain (state.rules)',
          writable: true,
          writeTarget: 'DSH 本地存储（state.rules）',
          families: env.runtime.familyList(),
          presets: env.runtime.buildPresets(env.activeRules),
          rules: env.activeRules,
          warning: serializedRuleStore.warning,
        }
      }
      if (!isPlainObject(body) || !Object.hasOwn(body, 'rules')) throw inputError('缺少 rules 字段')
      const saved = await serializedRuleStore.save(body.rules)
      const env = await buildCallEnv(signal)
      return {
        ok: true,
        saved: 'DSH storageDomain (state.rules)',
        backup: saved.backup,
        families: env.runtime.familyList(),
        presets: env.runtime.buildPresets(saved.rules),
        note: '已保存至 DSH 本地存储；下次请求即用新规则',
      }
    },

    async compose(body, signal) {
      if (!isPlainObject(body)) throw inputError('请求格式无效')
      const env = await buildCallEnv(signal)
      return env.runtime.calls.compose(body)
    },

    async reverse(body, signal) {
      if (!isPlainObject(body)) throw inputError('请求格式无效')
      if (body.path !== undefined) validateReversePath(body.path)
      const env = await buildCallEnv(signal)
      return env.runtime.calls.reverse(body)
    },

    async camera(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.camera(isPlainObject(body) ? body : {})
    },

    async cameraFromPrompt(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.cameraFromPrompt(isPlainObject(body) ? body : {})
    },

    async 'nibbles/assemble'(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls['nibbles/assemble'](isPlainObject(body) ? body : {})
    },

    async 'nibbles/convert'(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls['nibbles/convert'](isPlainObject(body) ? body : {})
    },

    async tags(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.tags(isPlainObject(body) ? body : {})
    },

    async tag(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.tag(isPlainObject(body) ? body : {})
    },

    async character(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.character(isPlainObject(body) ? body : {})
    },

    async viking(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.viking(isPlainObject(body) ? body : {})
    },

    async probe(body, signal) {
      const env = await buildCallEnv(signal)
      return env.runtime.calls.probe(isPlainObject(body) ? body : {})
    },
  })

  async function handleRpc(endpoint, payload, signal, peer) {
    if (peer?.principal?.kind !== 'owner') {
      return rpcFail('FORBIDDEN', '仅限会话所有者（owner）调用 Prompt Lab')
    }
    if (endpoint !== 'invoke') {
      return rpcFail('UNKNOWN_ENDPOINT', `未知 RPC 方法：${String(endpoint)}`)
    }
    if (!isPlainObject(payload) || typeof payload.action !== 'string') {
      return rpcFail('BAD_REQUEST', '缺少有效的 action 参数')
    }
    const action = payload.action
    if (!Object.hasOwn(ACTIONS, action)) {
      return rpcFail('UNKNOWN_ACTION', `未知操作：${action}`)
    }
    try {
      const value = await ACTIONS[action](payload.body, signal)
      return rpcOk(value)
    } catch (err) {
      const status = Number(err?.status) || 500
      const code = err?.code || (status === 400 ? 'BAD_REQUEST' : status === 403 ? 'FORBIDDEN' : 'EXECUTION_ERROR')
      return rpcFail(code, String(err?.message || err || '请求失败'), { status })
    }
  }

  async function handleThumbFetch(request) {
    const svc = readServicesRecord(table)
    if (svc.online !== true) {
      return new Response('离线模式已禁用外部缩略图代理', { status: 403 })
    }
    let reqUrl
    try {
      reqUrl = new URL(request.url, 'http://127.0.0.1')
    } catch {
      return new Response('请求地址无效', { status: 400 })
    }
    const target = isDonmaiHttpsUrl(reqUrl.searchParams.get('u'))
    if (!target) {
      return new Response('仅允许代理 https://*.donmai.us 图片地址', { status: 400 })
    }
    try {
      const upstream = await fetch(target, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: { 'User-Agent': 'PromptLab-DSH/1.0' },
        redirect: 'error',
        signal: request.signal
          ? AbortSignal.any([request.signal, AbortSignal.timeout(20000)])
          : AbortSignal.timeout(20000),
      })
      if (!upstream.ok) {
        return new Response(`上游返回 HTTP ${upstream.status}`, { status: 502 })
      }
      const contentType = upstream.headers.get('content-type') || ''
      if (!/^image\//i.test(contentType)) {
        return new Response('上游响应不是图片类型', { status: 502 })
      }
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'private, max-age=86400',
          },
        })
      }
      const bytes = await readBoundedImageBytes(upstream, THUMB_MAX_BYTES)
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'private, max-age=86400',
        },
      })
    } catch (err) {
      const status = Number(err?.status) === 413 ? 413 : 502
      return new Response(String(err?.message || '缩略图获取失败'), { status })
    }
  }

  // Connection 自行将两个注册绑定到当前 Cordis scope。
  ctx.connection.rpc.handle('/prompt-lab', handleRpc)
  ctx.connection.fetch.register({
    path: '/api/prompt-lab/thumb',
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: handleThumbFetch,
  })

  const composeTool = {
    name: 'prompt_lab_compose',
    description: 'Generate, refine, or iterate stable-diffusion / anime / MOSS image prompts using Prompt Lab family rules (moss, anima, nibbles, noobai, illustrious, pony, generic) and optional camera framing.',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['gen', 'refine', 'iterate'],
          description: 'gen: create from brief; refine: clean/translate existing tags or text; iterate: revise positive prompt with feedback.',
        },
        family: {
          type: 'string',
          description: 'Target model family id, e.g. moss, anima, nibbles, noobai, illustrious, pony, generic.',
        },
        brief: {
          type: 'string',
          description: 'Scene description for mode="gen".',
        },
        source: {
          type: 'string',
          description: 'Existing prompt or tags for mode="refine".',
        },
        positive: {
          type: 'string',
          description: 'Previous positive prompt for mode="iterate".',
        },
        feedback: {
          type: 'string',
          description: 'Requested revision for mode="iterate".',
        },
        lockLayout: { type: 'boolean', description: 'Keep MOSS Layout geometry when iterating (default for Layout input). Set false to allow repositioning.' },
        params: {
          type: 'object', description: 'Original canvas when iterating a compact MOSS Layout without dimensions.',
          properties: { size: { type: 'string', description: 'Original WIDTHxHEIGHT in pixels.' } }, additionalProperties: false,
        },
        composition: {
          type: 'string',
          description: 'Optional composition preset (e.g. auto, preserve, framed_depth, negative_space).',
        },
        bboxStyle: { type: 'boolean', description: 'Return MOSS Layout JSON (mode=gen, family=moss only).' },
        layoutCanvas: {
          type: 'object', description: 'Target pixels with bboxStyle=true. Both dimensions must be multiples of 16.',
          properties: {
            width: { type: 'integer', minimum: 16, multipleOf: 16 },
            height: { type: 'integer', minimum: 16, multipleOf: 16 },
          },
          required: ['width', 'height'], additionalProperties: false,
        },
        hardNote: {
          type: 'string',
          description: 'Optional strict constraint that must be preserved.',
        },
      },
      required: ['mode', 'family'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    timeoutMs: 180000,
    async execute(args, exec) {
      const env = await buildCallEnv(exec?.signal)
      return env.runtime.calls.compose(isPlainObject(args) ? args : {})
    },
  }

  ctx.inject(['tools'], (toolsCtx) => {
    toolsCtx.tools.register(composeTool)
  })
}
