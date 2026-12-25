/**
 * prompt-lab NAS 版 Web 服务。
 *
 * 与本机 DSH 插件的区别：
 *   - 本机版是 Cordis 插件，依赖 ctx.llm / ctx.webServer / ctx.attachments
 *   - 这里是独立 HTTP 服务，自带路由与 LLM 客户端
 *   - VLM 经外部 API 调用；失败时按配置降级到本地 WD14
 *
 * 接口（前缀 /api）：
 *   GET  /api/config          -> 族列表、相机映射、预算
 *   POST /api/camera          -> 角度描述
 *   POST /api/compose         -> 生成/润色/迭代/整理
 *   POST /api/reverse         -> 图片反推（WD14 -> 可选 LLM 整理）
 *   POST /api/probe           -> 探测 LLM 网关与 WD14
 *   GET  /api/tags/search     -> Danbooru 标签查询（可选）
 *   GET  /                    -> 单页界面
 */
import express from 'express'
import { taskDiagnostics } from './diagnostics.js'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createLLM, validateTlsMode } from './llm.js'
import { createViking, createBooru } from './services.js'
import { createSettings } from './settings.js'
import { createCabinet } from './cabinet.js'
import { createRuleStore } from './rule-store.js'
import { asString } from './engine.js'
import { inputError } from './output.js'
import { createPromptRuntime } from './runtime.js'

const HERE = dirname(fileURLToPath(import.meta.url))

// ── 配置 ────────────────────────────────────────────────────────────────────

function loadConfig() {
  const p = process.env.CONFIG_PATH || join(HERE, 'config.json')
  if (!existsSync(p)) throw new Error(`配置缺失：${p}`)
  return JSON.parse(readFileSync(p, 'utf8'))
}

function rulesSource() {
  // 先选择来源，再由规则存储校验或恢复备份；损坏文件不能绕过恢复入口。
  if (process.env.RULES_READ_PATH) return process.env.RULES_READ_PATH
  const separate = join(HERE, 'rules.json')
  if (existsSync(separate)) return separate
  return process.env.CONFIG_PATH || join(HERE, 'config.json')
}

const config = loadConfig()
const rulesPath = rulesSource()
const RULES_WRITE_PATH = process.env.RULES_WRITE_PATH || ''

// 运行时设置：LLM 的 URL / key / 模型可在界面里改，改完立即生效（无需重启）
const settingsDir = process.env.SETTINGS_DIR || join(HERE, 'data')
const cabinet = createCabinet(join(settingsDir, 'prompt-cabinet.json'))
const ruleStore = createRuleStore({ readPath: rulesPath, writePath: RULES_WRITE_PATH, backupDir: join(settingsDir, 'rules-backups') })
let rules = ruleStore.refresh()
const settings = createSettings({ dir: settingsDir, defaults: config.llm })
const llm = createLLM(() => settings.resolve())
const vlmSettings = createSettings({ dir: settingsDir, profile: 'vlm',
  defaults: { ...config.vlm, defaultModel: config.vlm?.defaultModel || config.vlm?.model } })
function resolveVlmSettings() {
  const own = vlmSettings.resolve()
  const text = settings.resolve()
  // tlsMode 两种连接方式都跟着 VLM 自己的设置走：即使沿用文本服务的地址，
  // 证书策略也是这条图像链路自己的事。
  if (!own.useTextService) return { ...own, userAgentMode: text.userAgentMode }
  return { ...text, useTextService: true, defaultModel: own.defaultModel || text.defaultModel,
    reasoningEffort: own.reasoningEffort, timeoutSeconds: own.timeoutSeconds, tlsMode: own.tlsMode }
}
const vlm = createLLM(resolveVlmSettings)

const viking = createViking(config.viking)
const booru = createBooru(config.booru)

function runtime(signal) {
  return createPromptRuntime({ config, rules, ruleStore, cabinet, llm, vlm, booru, viking, resolveVlmSettings, signal })
}
const familyList = () => runtime().familyList()
const { buildPresets, wd14Base } = runtime()

// ── HTTP ────────────────────────────────────────────────────────────────────

const app = express()
app.use('/api', taskDiagnostics(join(settingsDir, 'logs')))
app.use(express.json({ limit: '40mb' }))   // 图片 base64 可能较大

app.use('/api', (_req, _res, next) => { rules = ruleStore.refresh(); next() })

// 统一错误处理：任何路由抛错都回 {ok:false, error}
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (e) {
    if (res.destroyed || res.writableEnded) return
    res.status(e.status || 500).json({ ok: false, error: String(e && e.message ? e.message : e),
      ...(e.code ? { code: e.code } : {}), ...(e.length ? { length: e.length } : {}) })
  }
}

// ── 设置：LLM 地址 / 密钥 / 模型 ─────────────────────────────────────────────
//
// 安全约定：
//   - GET 只回「有没有 key」和掩码，绝不回真值
//   - POST 接受 apiKey，但原样回传掩码时表示「不修改」
//   - 密钥落单独文件（权限 600），不写进 settings.json

app.get('/api/cabinet', wrap(async (_req, res) => {
  res.json({ ok: true, items: cabinet.list() })
}))

app.post('/api/cabinet', wrap(async (req, res) => {
  const body = req.body || {}
  if (!['create', 'update', 'delete', 'reorder'].includes(body.action)) throw inputError('未知的提示词柜操作')
  res.json({ ok: true, items: cabinet.change(body.action, body) })
}))

app.get('/api/settings', wrap(async (_req, res) => {
  res.json({ ok: true, ...settings.publicView() })
}))

app.post('/api/settings', wrap(async (req, res) => {
  const body = req.body || {}
  const next = settings.save({
    baseURL: body.baseURL,
    apiKey: body.apiKey,
    defaultModel: body.defaultModel,
    models: body.models,
    userAgentMode: body.userAgentMode,
    tlsMode: body.tlsMode === undefined ? undefined : validateTlsMode(body.tlsMode),
  })
  // 保存后顺手探测一次，让界面立刻知道配得对不对
  let probeInfo = null
  try {
    probeInfo = await llm.probe()
  } catch (e) {
    probeInfo = { ok: false, error: String(e.message || e) }
  }
  res.json({ ok: true, saved: true, settings: settings.publicView(), probe: probeInfo })
}))

// 拉取模型列表。支持临时覆盖（还没保存也能测）
app.post('/api/models', wrap(async (req, res) => {
  const body = req.body || {}
  const r = await llm.listModels({
    baseURL: asString(body.baseURL).trim() || undefined,
    apiKey: body.apiKey === undefined ? undefined : String(body.apiKey),
    userAgentMode: body.userAgentMode,
    ...(body.tlsMode === undefined ? {} : { tlsMode: validateTlsMode(body.tlsMode) }),
  })
  res.json({ ok: r.ok, base: r.base, models: r.models || [], count: (r.models || []).length, error: r.error })
}))

app.get('/api/vlm/settings', wrap(async (_req, res) => {
  res.json({ ok: true, ...vlmSettings.publicView() })
}))

app.post('/api/vlm/settings', wrap(async (req, res) => {
  vlmSettings.save(req.body || {})
  const probe = await vlm.probe()
  res.json({ ok: true, saved: true, settings: vlmSettings.publicView(), probe })
}))

app.post('/api/vlm/models', wrap(async (req, res) => {
  const body = req.body || {}
  const useTextService = body.useTextService ?? vlmSettings.resolve().useTextService
  if (typeof useTextService !== 'boolean') throw inputError('请选择 VLM 服务连接方式')
  const independentVlm = createLLM({ ...vlmSettings.resolve(), userAgentMode: settings.resolve().userAgentMode,
    ...(body.tlsMode === undefined ? {} : { tlsMode: validateTlsMode(body.tlsMode) }),
    ...(body.apiKey === '' ? { apiKey: '' } : {}) })
  // 沿用文本连接时也走 vlm 客户端：证书策略是这条图像链路自己的设置，
  // 用 llm.listModels() 会把它丢掉，导致「允许自签证书」在共享模式下不生效。
  const r = useTextService ? await vlm.listModels({
    ...(body.tlsMode === undefined ? {} : { tlsMode: validateTlsMode(body.tlsMode) }),
    ...(body.apiKey === '' ? { apiKey: '' } : {}),
  }) : await independentVlm.listModels({
    baseURL: asString(body.baseURL).trim() || undefined,
    apiKey: body.apiKey === undefined ? undefined : String(body.apiKey),
  })
  res.json({ ok: r.ok, base: r.base, models: r.models || [], count: (r.models || []).length, error: r.error })
}))

app.get('/api/config', wrap(async (_req, res) => {
  const s = settings.resolve()
  res.json({
    ok: true,
    families: familyList(),
    camera: config.camera,
    models: s.models || [],
    defaultModel: s.defaultModel || '',
    llmBase: s.baseURL || '',
    hasApiKey: !!s.apiKey,
    rulesPath,
    rulesWarning: ruleStore.warning,
    services: { booru: { enabled: booru.enabled }, viking: { enabled: viking.enabled } },
  })
}))

// Both the Web routes and the DSH RPC adapter use the same named operations.
for (const name of Object.keys(runtime().calls)) {
  const method = name === 'tags' ? 'get' : 'post'
  app[method]('/api/' + name, wrap(async (req, res) => {
    const controller = new AbortController()
    const cancel = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', cancel)
    try { res.json(await runtime(controller.signal).calls[name](method === 'get' ? req.query : req.body || {})) }
    finally { res.off('close', cancel) }
  }))
}

// ── 规则读写（预设可见 / 可改）───────────────────────────────────────────
//
// ⚠️ 规则是 mount 进容器的只读文件（compose 里 ./rules.json:/app/rules.json:ro），
// 所以「保存」不能直接写容器内路径。做法：写回挂载源目录。
// 容器内 /app/rules.json 是只读的，但宿主机上的 ./rules.json 可写——
// 这里通过 /data/rules.json（另一处可写挂载）落盘。


app.get('/api/rules', wrap(async (_req, res) => {
  // 每次都重读文件，保证与磁盘同步（rules.json 支持热改）
  const cur = ruleStore.refresh()
  res.json({
    ok: true,
    source: rulesPath,
    writable: !!RULES_WRITE_PATH,
    writeTarget: RULES_WRITE_PATH || '(只读挂载，需在宿主机改文件)',
    families: familyList(),
    presets: buildPresets(cur),
    rules: cur,
    warning: ruleStore.warning,
  })
}))

app.post('/api/rules', wrap(async (req, res) => {
  const saved = ruleStore.save(req.body?.rules)
  const next = saved.rules
  rules = next
  res.json({
    ok: true,
    saved: RULES_WRITE_PATH,
    backup: saved.backup,
    families: familyList(),
    presets: buildPresets(next),
    note: '已写回；下次请求即用新规则',
  })
}))

// 缩略图代理：浏览器直连 danbooru CDN 会被 DNS 污染，服务端转一手
app.get('/api/thumb', wrap(async (req, res) => {
  const url = asString(req.query.u)
  if (!url) throw new Error('需要 u 参数')
  const r = await fetch(url, {
    headers: { 'User-Agent': 'prompt-lab-nas/1.0' },
    signal: AbortSignal.timeout(20000),
  })
  if (!r.ok) throw new Error(`CDN ${r.status}`)
  const type = r.headers.get('content-type') || 'image/jpeg'
  if (!/^image\//.test(type)) throw new Error('不是图片')
  const buf = Buffer.from(await r.arrayBuffer())
  res.set('Content-Type', type)
  res.set('Cache-Control', 'public, max-age=86400')
  res.send(buf)
}))

// 静态界面
app.use('/', express.static(join(HERE, 'public')))
app.use((error, _req, res, _next) => {
  res.status(error.status || 500).json({ ok: false, error: error.message || '请求失败' })
})

// 端口：环境变量 PORT 优先（容器编排常用），否则用 config.json
const port = Number(process.env.PORT) || Number(config.server?.port) || 33002
const host = process.env.HOST || config.server?.host || '0.0.0.0'

app.listen(port, host, () => {
  console.log(`[web] 监听 http://${host}:${port}`)
  console.log(`[web] LLM 网关 ${llm.base}（模型 ${llm.defaultModel}，key ${llm.hasKey ? '已配置' : '**缺失**'}）`)
  console.log(`[web] WD14 ${wd14Base}`)
  console.log(`[web] 规则 ${rulesPath}`)
  console.log(`[web] 族：${familyList().map((f) => f.id).join(', ')}`)
})
