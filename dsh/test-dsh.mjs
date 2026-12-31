/**
 * dsh/host.js 集成测试（Node 22+ node:test，无第三方依赖，无真实凭据、无外网、无 DOM）。
 * 运行：node --test dsh/test-dsh.mjs
 *
 * 只通过宿主契约调用：apply(ctx) 后取 ctx.connection.rpc.handle('/prompt-lab', handler)；
 * 模型与 WD14 由本机 127.0.0.1 随机端口的内存桩模拟；密钥运行时随机生成，只留在内存。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { apply, inject, resolveVlmConnection, STATE_DOMAIN_SPEC } from './host.js'
import { buildClient, checkSyntax } from './build-client.mjs'

const OWNER = { principal: { kind: 'owner' } }
const fakeKey = (tag) => `sk-synthetic-${tag}-${randomBytes(9).toString('base64url')}`
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const GOOD_ANIMA = '1girl, solo, white shirt,\nThe woman reads an open book by the window. Warm sunlight falls across the quiet room.'

const MOSS_BBOX = {
  width: 864, height: 1536, bbox_coord_space: 'abs', bbox_format: 'xyxy',
  summary: { caption: 'An illustrated library.', canvas: 'single' },
  items: [{ label: 'object', caption: 'Vaulted ceilings and warm light.', bbox: [0, 0, 864, 1536] },
    { label: 'character', caption: 'A librarian in a cream dress.', bbox: [200, 288, 680, 1400] }],
}

const MOSS_PLAIN = 'A silver-haired librarian in a long cream dress sits behind a wooden desk, turning the page of an open book. Warm window lighting falls across her hands and the book, with the tall walnut shelves softly blurred in the background.'

/** 最小 PNG 头（含 IHDR 尺寸），只用于图片元数据与多模态载荷，不含真实画面。 */
const pngB64 = (width = 64, height = 96) => {
  const head = Buffer.alloc(24)
  head.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return head.toString('base64')
}

function ok(result, label) {
  assert.ok(result && typeof result === 'object', label + ': 缺少返回信封')
  assert.equal(result.ok, true, label + ': ' + JSON.stringify(result.error ?? result).slice(0, 300))
  assert.ok(result.value && typeof result.value === 'object', label + ': 缺少 value')
  return result.value
}

function fail(result, label) {
  assert.ok(result && typeof result === 'object', label + ': 缺少返回信封')
  assert.equal(result.ok, false, label + ': 预期失败')
  assert.ok(result.error && typeof result.error.message === 'string' && result.error.message.length > 0, label + ': 缺少 error.message')
  return result.error
}

/** 内存表：同步 get、异步 put；记录写入、并发峰值；peek 供断言直接看存储内容。 */
function makeTable(state) {
  return {
    get(key) {
      return state.data.has(key) ? structuredClone(state.data.get(key)) : undefined
    },
    async put(key, value) {
      const inFlight = (state.inFlight.get(key) || 0) + 1
      state.inFlight.set(key, inFlight)
      state.maxInFlight.set(key, Math.max(state.maxInFlight.get(key) || 0, inFlight))
      try {
        if (state.putDelayMs > 0) await delay(state.putDelayMs)
        const copy = state.spec.tables.state.valueSchema.parse(structuredClone(value))
        state.data.set(key, copy)
        state.writes.push({ key, value: structuredClone(copy) })
      } finally {
        state.inFlight.set(key, (state.inFlight.get(key) || 1) - 1)
      }
    },
    peek(key) {
      return state.data.has(key) ? structuredClone(state.data.get(key)) : undefined
    },
  }
}

/** 内存凭据：只按 ref 存取；describe 被调用即失败（界面不得取明文/掩码预览）。 */
function makeCredentials() {
  const map = new Map()
  const calls = []
  return {
    map,
    calls,
    async resolve(ref) {
      calls.push(['resolve', ref])
      return map.has(ref) ? { value: map.get(ref), source: 'memory' } : undefined
    },
    async set(ref, value) {
      calls.push(['set', ref])
      if (typeof value !== 'string' || !value) throw new Error('empty credential')
      map.set(ref, value)
    },
    async unset(ref) {
      calls.push(['unset', ref])
      map.delete(ref)
    },
    async describe(ref) {
      calls.push(['describe', ref])
      throw new Error('describe must not be called')
    },
  }
}

/** 最小宿主上下文：只实现本插件契约用到的服务。 */
function createMockContext() {
  const state = {
    data: new Map(),
    writes: [],
    inFlight: new Map(),
    maxInFlight: new Map(),
    putDelayMs: 0,
    opens: 0,
  }
  const table = makeTable(state)
  const credentials = makeCredentials()
  const rpc = { path: '', handler: null }
  const fetchRoutes = []
  const tools = []
  const disposers = []
  const listeners = new Map()
  const ctx = {
    storageDomain: {
      async open(spec) {
        assert.equal(spec.name, 'prompt_lab')
        assert.equal(spec.version, 1)
        assert.equal(typeof spec.tables.state.valueSchema.parse, 'function')
        assert.equal(state.opens, state.closes || 0, '重开前必须释放存储域')
        state.spec = spec
        for (const raw of state.data.values()) spec.tables.state.valueSchema.parse(raw)
        state.opens += 1
        return {
          table(name) {
            if (name !== 'state') throw new Error('unexpected table: ' + name)
            return table
          },
          async close() { state.closes = (state.closes || 0) + 1 },
        }
      },
    },
    credentials,
    inject(names, ready) {
      assert.deepEqual(names, ['tools'])
      if (ctx.tools) ready(ctx)
    },
    effect(fn) {
      const result = fn()
      if (typeof result === 'function') disposers.push(result)
      else if (result && typeof result.then === 'function') {
        disposers.push(async () => {
          const dispose = await result
          if (typeof dispose === 'function') dispose()
        })
      }
      return () => {}
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {
        const list = listeners.get(name) || []
        const index = list.indexOf(fn)
        if (index >= 0) list.splice(index, 1)
      }
    },
    get() { return undefined },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    connection: {
      rpc: {
        handle(path, handler) {
          rpc.path = path
          rpc.handler = handler
          return ctx.effect(() => () => { rpc.handler = null })
        },
      },
      fetch: {
        register(route) {
          fetchRoutes.push(route)
          return ctx.effect(() => () => fetchRoutes.splice(fetchRoutes.indexOf(route), 1))
        },
      },
    },
    webServer: {},
    tools: {
      register(tool) {
        tools.push(tool)
        return ctx.effect(() => () => tools.splice(tools.indexOf(tool), 1))
      },
    },
  }
  const cleanup = async () => {
    for (const fn of listeners.get('dispose') || []) {
      try { await fn() } catch { /* 清理失败不掩盖测试结果 */ }
    }
    for (const fn of disposers.splice(0).reverse()) {
      try { await fn() } catch { /* 同上 */ }
    }
  }
  ctx.cleanup = cleanup
  return {
    ctx, state, table, credentials, rpc, fetchRoutes, tools,
    async dispose() {
      await cleanup()
    },
  }
}

/** 本机回环 OpenAI 兼容桩 + WD14 /tags、/health。 */
async function startMock() {
  const state = {
    replies: [],
    requests: [],
    tagsRequests: [],
    modelTraffic: [],
    chatCalls: 0,
    wdCalls: 0,
    wdReply: { ok: true, tags: '1girl, solo, white_shirt', rating: 'general', count: 3, ms: 1 },
  }

  async function handle(req, res) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body = {}
    if (raw) {
      try { body = JSON.parse(raw) } catch { body = { _raw: raw } }
    }
    res.setHeader('Content-Type', 'application/json')
    const auth = req.headers.authorization || null
    const ua = req.headers['user-agent'] || null

    if (req.method === 'GET' && req.url === '/v1/models') {
      state.modelTraffic.push({ path: req.url, auth, ua })
      res.end(JSON.stringify({ data: [{ id: 'text-model' }, { id: 'vlm-model' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      state.modelTraffic.push({ path: req.url, auth, ua })
      state.chatCalls += 1
      state.requests.push({ body, auth, ua })
      const reply = state.replies.shift() ?? { positive: GOOD_ANIMA }
      if (reply && reply.httpStatus) {
        res.writeHead(reply.httpStatus)
        res.end(JSON.stringify({ error: reply.error || 'mock error' }))
        return
      }
      if (reply && reply.choices) {
        res.end(JSON.stringify(reply))
        return
      }
      const content = typeof reply === 'string' ? reply : JSON.stringify(reply)
      res.end(JSON.stringify({ model: body.model || 'text-model', choices: [{ message: { content }, finish_reason: 'stop' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/tags') {
      state.wdCalls += 1
      state.tagsRequests.push(body)
      res.end(JSON.stringify(state.wdReply))
      return
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.end(JSON.stringify({ ok: true, loaded: true, model: 'wd14-test' }))
      return
    }
    res.writeHead(404)
    res.end('{}')
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: String(error?.message || error) }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  return {
    state,
    base,
    chatBase: `${base}/v1`,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000)
        server.close(() => { clearTimeout(timer); resolve() })
      })
    },
  }
}

/** 每个测试独立：独立桩、独立内存表/凭据、独立插件实例；t.after 保证关闭。 */
async function fixture(t) {
  const mock = await startMock()
  const m = createMockContext()
  let disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    await m.dispose()
    await mock.close()
  }
  t.after(dispose)
  await apply(m.ctx, {})
  assert.equal(m.rpc.path, '/prompt-lab', 'RPC 注册路径')
  assert.equal(typeof m.rpc.handler, 'function', 'RPC handler')
  const call = (action, body, opts = {}) => {
    const args = body === undefined ? { action } : { action, body }
    const context = Object.prototype.hasOwnProperty.call(opts, 'context') ? opts.context : OWNER
    return m.rpc.handler('invoke', args, opts.signal ?? new AbortController().signal, context)
  }
  return { ...m, mock, call, dispose }
}

/** 通过公开的 settings / vlm/settings 操作把两条模型链路指到本机桩。 */
async function configureModels(f) {
  const key = fakeKey('text')
  ok(await f.call('settings', {
    baseURL: f.mock.chatBase,
    apiKey: key,
    defaultModel: 'text-model',
    models: [{ id: 'text-model' }, { id: 'vlm-model' }],
    userAgentMode: 'prompt-lab',
    tlsMode: 'verify',
  }), 'configure text settings')
  ok(await f.call('vlm/settings', {
    useTextService: true,
    defaultModel: 'vlm-model',
    reasoningEffort: 'low',
    timeoutSeconds: 60,
    models: [{ id: 'vlm-model' }],
  }), 'configure vlm settings')
  return key
}

test('client manifest names providers, factory declares services and uses the conversation slot', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(pkg.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-connection'])
  const client = buildClient()
  assert.equal(checkSyntax(client).ok, true)
  assert.equal(readFileSync(new URL('./client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), client)
  assert.ok(client.includes('id: ' + JSON.stringify(pkg.name)))
  assert.match(client, /inject: \['slots', 'locale', 'connection'\]/)
  assert.match(client, /ctx\.slots\.inject\('conversation\.view'/)
  assert.match(client, /rpc\.call\('\/prompt-lab', 'invoke', args, sig\)/)
  assert.match(client, /\.pl-root button\.pl-tab\b/)
  assert.match(client, /renderResultCard\(\),\s+renderModeCard\(\)/)
  assert.match(client, /renderBboxSwitch\('genBboxStyle'\)/)
  assert.match(client, /renderBboxSwitch\('revBboxStyle', engine === 'wd14'\)/)
  assert.match(client, /role: 'switch'/)
  assert.match(client, /genBboxStyle: false/)
  assert.match(client, /revBboxStyle: false/)
  assert.match(client, /保持 Layout 几何.*Keep Layout geometry/)
  assert.match(client, /iterationOptions\(iterLayout, iterLocked\)/)
  assert.match(client, /b64, dataUrl: kind === 'iterate' \? dataUrl : original/)
  assert.match(client, /id: curRevId, dataUrl: curRevUrl, key: canvasInfoOf\('reverse'\)\?\.key/)
  assert.match(client, /cApi\.preview\(r, !isZh, image\)/)
  assert.match(client, /src: curRevUrl/)
  assert.doesNotMatch(client, /applyEdit\('commit'/)
  assert.match(client, /delete draft\.bboxStyle/)
  assert.doesNotMatch(client, /\bd\.bboxStyle\b/)
  assert.doesNotMatch(client, /MOSS bbox 分区写法/)
  assert.doesNotMatch(client, /require\(['"]@deepseek-ai\/dsh-client-/)
})

test('storage domain reopens all five records after disposal; optional tools do not block the Host', async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  ok(await f.call('services', { online: false }), 'services')
  const rules = ok(await f.call('rules'), 'rules').rules
  ok(await f.call('rules', { rules }), 'persist rules')
  const items = ok(await f.call('cabinet', { action: 'create', name: 'Local', text: 'ink', mode: 'prefix' }), 'persist cabinet').items
  assert.deepEqual([...f.state.data.keys()].sort(), ['cabinet', 'llm', 'rules', 'services', 'vlm'])
  const schema = STATE_DOMAIN_SPEC.tables.state.valueSchema
  for (const bad of [null, true, 1, 'text', [null], [{}], { apiKey: 'not-stored' }]) {
    assert.equal(schema.safeParse(bad).success, false)
  }
  await f.dispose()
  assert.equal(f.state.closes, 1)
  assert.equal(f.rpc.handler, null)
  assert.equal(f.fetchRoutes.length, 0)
  assert.equal(f.tools.length, 0)
  delete f.ctx.tools
  await apply(f.ctx)
  try {
    assert.equal(f.state.opens, 2)
    assert.deepEqual(ok(await f.call('cabinet'), 'after reopen').items, items)
    assert.equal(ok(await f.call('config'), 'after reopen').online, false)
  } finally {
    await f.ctx.cleanup()
  }
})

test('host contract: registrations, owner-only access and closed actions', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  assert.deepEqual(inject, ['connection', 'storageDomain', 'credentials', 'webServer'])
  assert.ok(f.fetchRoutes.some((route) => route.path === '/api/prompt-lab/thumb' && typeof route.fetch === 'function'), '缩略图代理应注册')
  assert.ok(f.tools.length >= 1, '应注册至少一个工具')

  const config = ok(await f.call('config'), 'config')
  assert.ok(Array.isArray(config.families))
  assert.ok(f.state.opens >= 1, '应通过 storageDomain.open 打开存储')

  for (const context of [undefined, null, {}, { principal: {} }, { principal: { kind: 'guest' } }]) {
    fail(await f.call('config', undefined, { context }), '非 owner 访问应被拒绝')
  }
  for (const action of ['nope', 'constructor', 'toString', '__proto__', 'nibbles/unknown']) {
    fail(await f.call(action), '未开放 action 应被拒绝：' + action)
  }
  let raw
  try {
    raw = await f.rpc.handler('call', { action: 'config' }, new AbortController().signal, OWNER)
  } catch (error) {
    raw = { ok: false, error: { message: String(error?.message || error) } }
  }
  assert.notEqual(raw && raw.ok, true, '未开放 RPC 方法应失败')
})

test('config defaults to offline with built-in families, camera and empty secrets', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const config = ok(await f.call('config'), 'config')
  assert.ok(Array.isArray(config.families) && config.families.length >= 5)
  const byId = new Map(config.families.map((family) => [family.id, family]))
  assert.equal(byId.get('moss')?.kind, 'NL+layout')
  assert.equal(byId.get('anima')?.kind, 'tag+NL')
  assert.equal(byId.get('nibbles')?.kind, 'Nibbles')
  assert.ok(config.camera && typeof config.camera === 'object')
  assert.ok(Array.isArray(config.models))
  assert.equal(config.hasApiKey, false)
  assert.notEqual(config.online, true)
  assert.equal(typeof config.services?.booru?.enabled, 'boolean')

  const services = ok(await f.call('services'), 'services')
  assert.equal(services.online, false)
  for (const field of ['wd14', 'booru', 'viking']) assert.equal(typeof services[field], 'string')

  const settings = ok(await f.call('settings'), 'settings')
  assert.equal(settings.hasApiKey, false)
  assert.equal(settings.offlineBlocked, false)
  assert.ok(Array.isArray(settings.models))
  assert.equal(typeof settings.userAgentMode, 'string')
  assert.equal(typeof settings.baseURL, 'string')
})

test('offline mode blocks remote settings, model listing, services and reverse URL', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const remote = 'https://remote.invalid/v1'
  const key = fakeKey('offline')
  const before = ok(await f.call('settings'), 'settings before')
  const servicesBefore = ok(await f.call('services'), 'services before')

  fail(await f.call('settings', { baseURL: remote, apiKey: key, defaultModel: 'm' }), '离线保存远程设置')
  const after = ok(await f.call('settings'), 'settings after')
  assert.equal(after.baseURL, before.baseURL)
  assert.equal(after.hasApiKey, false)
  assert.equal(f.credentials.map.size, 0)

  fail(await f.call('models', { baseURL: remote }), '离线探测远程模型列表')
  fail(await f.call('vlm/settings', { useTextService: false, baseURL: remote, apiKey: key, defaultModel: 'v', timeoutSeconds: 60 }), '离线保存远程 VLM 设置')
  fail(await f.call('vlm/models', { useTextService: false, baseURL: remote }), '离线探测远程 VLM 模型列表')

  for (const body of [
    { wd14: 'https://remote.invalid', booru: '', viking: '', online: false },
    { wd14: '', booru: 'https://remote.invalid', viking: '', online: false },
    { wd14: '', booru: '', viking: 'https://remote.invalid', online: false },
  ]) fail(await f.call('services', body), '离线保存远程服务地址')
  const services = ok(await f.call('services'), 'services after')
  assert.deepEqual(services, servicesBefore)
  assert.equal(services.online, false)

  fail(await f.call('reverse', { family: 'anima', engine: 'auto', url: 'https://remote.invalid/image.png' }), '离线反推远程图片 URL')
  assert.equal(f.mock.state.chatCalls, 0)
  assert.equal(f.mock.state.modelTraffic.length, 0)
  assert.equal(f.mock.state.wdCalls, 0)
})

test('camera mapping works in both directions and reports elevation conflicts', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const cam = ok(await f.call('camera', { azimuth: 90, elevation: -30, distance: 'close-up' }), 'camera')
  assert.equal(cam.azimuth, 90)
  assert.equal(cam.elevation, -30)
  assert.equal(cam.distance, 'close-up')
  assert.ok(cam.text.includes('right side view'))
  assert.ok(cam.text.includes('low-angle shot'))
  assert.ok(cam.text.includes('close-up'))

  const back = ok(await f.call('cameraFromPrompt', { text: '1girl, right side view, low-angle shot, close-up, dutch angle' }), 'cameraFromPrompt')
  assert.equal(back.azimuth, 90)
  assert.equal(back.elevation, -30)
  assert.equal(back.distance, 'close-up')
  assert.deepEqual(back.extras.angle, ['dutch angle'])

  const conflict = ok(await f.call('camera', { azimuth: 0, elevation: 60, distance: 'medium shot', extras: { angle: ['aerial view'] } }), 'camera conflict')
  assert.ok(Array.isArray(conflict.conflicts) && conflict.conflicts.length >= 1)
  assert.ok(conflict.text.includes('aerial view'))
})

test('Nibbles local assembly and NAI conversion work without a model', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const input = {
    brief: '少女站在窗边，牌上写着「BLUE_SKY」。',
    artists: '@a_b, c',
    year: '2025',
    size: '896x1536',
    quality: 'good quality',
    complexity: 'low visual complexity',
    boxes: '[bbox:0,0,500,1000] 左侧人物;',
  }
  const assembled = ok(await f.call('nibbles/assemble', input), 'nibbles assemble')
  assert.equal(assembled.ok, true)
  assert.equal(assembled.family, 'nibbles')
  assert.ok(assembled.positive.includes('@a b'))
  assert.ok(assembled.positive.includes('@c'))
  assert.ok(assembled.positive.includes('2025'))
  assert.ok(assembled.positive.includes('BLUE_SKY'))
  assert.equal(assembled.params.size, '896x1536')
  assert.equal(assembled.validation.valid, true)
  assert.equal(assembled.length.targetMax, 300)
  fail(await f.call('nibbles/assemble', { ...input, boxes: '[bbox:10,10,1001,500] 人物;' }), 'bbox out of range')
  fail(await f.call('nibbles/assemble', { ...input, boxes: '[bbox:10,500,60,400] 人物;' }), 'bbox reversed')

  const source = '1.50::artist:yoneyama_mai::, {{from_side}}, -0.80::blurry::, 2::blue_hair,white_shirt::, sign "BLUE_SKY, ST_2"'
  const native = ok(await f.call('nibbles/convert', { source }), 'convert native')
  assert.equal(native.ok, true)
  assert.ok(native.positive.includes('[@yoneyama mai::1.5]'))
  assert.ok(native.positive.includes('from side'))
  assert.ok(native.positive.includes('[blue hair, white shirt::2]'))
  assert.ok(native.positive.includes('sign "BLUE_SKY, ST_2"'))
  assert.equal(native.positive.includes('blurry'), false)
  assert.equal(native.negative, '')

  const sd = ok(await f.call('nibbles/convert', { source, profile: 'sd' }), 'convert sd')
  assert.ok(sd.positive.includes('(@yoneyama mai:1.5)'))
  assert.ok(sd.positive.includes('((from side))'))
  assert.ok(sd.positive.includes('sign "BLUE_SKY, ST_2"'))
  assert.equal(sd.negative, '')

  fail(await f.call('nibbles/convert', { source: '' }), 'empty source')
  fail(await f.call('nibbles/convert', { source, profile: 'unknown' }), 'unknown profile')
  fail(await f.call('nibbles/convert', { source: 'low quality, best quality' }), 'conflicting quality')
  assert.equal(f.mock.state.chatCalls, 0)
})

test('cabinet CRUD validates versions and serializes concurrent writes', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  assert.deepEqual(ok(await f.call('cabinet'), 'cabinet empty').items, [])

  const created = ok(await f.call('cabinet', { action: 'create', name: 'Ink', mode: 'blend', text: 'Use sparing ink washes' }), 'create ink').items
  assert.equal(created.length, 1)
  assert.equal(created[0].version, 1)
  assert.equal(created[0].mode, 'blend')
  const ink = created[0]

  const two = ok(await f.call('cabinet', { action: 'create', name: 'Trigger', mode: 'prefix', text: 'MOSS_STYLE' }), 'create trigger').items
  assert.equal(two.length, 2)
  const trigger = two.find((item) => item.id !== ink.id)
  assert.ok(trigger && trigger.id)

  fail(await f.call('cabinet', { action: 'update', id: ink.id, version: 99, name: 'Ink', mode: 'blend', text: 'stale' }), 'stale update')
  fail(await f.call('cabinet', { action: 'create', name: 'Bad', mode: 'blend', text: '   ' }), 'empty text')
  fail(await f.call('cabinet', { action: 'rename', id: ink.id, version: 1, name: 'x', text: 'y' }), 'unknown action')

  const updated = ok(await f.call('cabinet', { action: 'update', id: ink.id, version: 1, name: 'Ink 2', mode: 'blend', text: 'new text' }), 'update ink').items
  assert.equal(updated.find((item) => item.id === ink.id).version, 2)

  fail(await f.call('cabinet', { action: 'delete', id: trigger.id, version: 99 }), 'stale delete')
  const removed = ok(await f.call('cabinet', { action: 'delete', id: trigger.id, version: trigger.version }), 'delete trigger').items
  assert.equal(removed.length, 1)
  assert.equal(removed[0].id, ink.id)

  // 并发创建：延迟 put，串行执行不应丢写
  f.state.putDelayMs = 20
  const [a, b] = await Promise.all([
    f.call('cabinet', { action: 'create', name: 'A', mode: 'blend', text: 'alpha' }),
    f.call('cabinet', { action: 'create', name: 'B', mode: 'blend', text: 'beta' }),
  ])
  ok(a, 'concurrent create A')
  ok(b, 'concurrent create B')
  const three = ok(await f.call('cabinet'), 'cabinet after concurrent creates').items
  assert.equal(three.length, 3)
  assert.equal(new Set(three.map((item) => item.name)).size, 3)
  assert.equal(f.state.maxInFlight.get('cabinet'), 1, 'cabinet 写入必须串行')
  assert.equal(three.find((item) => item.id === ink.id).version, 2)

  // 并发更新同一版本：只能有一个成功
  const [u1, u2] = await Promise.all([
    f.call('cabinet', { action: 'update', id: ink.id, version: 2, name: 'Ink A', mode: 'blend', text: 'first' }),
    f.call('cabinet', { action: 'update', id: ink.id, version: 2, name: 'Ink B', mode: 'blend', text: 'second' }),
  ])
  const successes = [u1, u2].filter((res) => res.ok === true)
  const failures = [u1, u2].filter((res) => res.ok === false)
  assert.equal(successes.length, 1, '同一版本并发更新只能成功一次')
  assert.equal(failures.length, 1)
  assert.ok(failures[0].error?.message)
  const finalItems = ok(await f.call('cabinet'), 'cabinet final').items
  assert.equal(finalItems.find((item) => item.id === ink.id).version, 3)
  assert.equal(f.state.maxInFlight.get('cabinet'), 1)

  // 永久排序：反转顺序并校验错误分支
  const reversedIds = finalItems.map((item) => item.id).reverse()
  const reordered = ok(await f.call('cabinet', { action: 'reorder', ids: reversedIds }), 'reorder cabinet').items
  assert.deepEqual(reordered.map((item) => item.id), reversedIds)
  assert.deepEqual(ok(await f.call('cabinet'), 'cabinet after reorder').items.map((item) => item.id), reversedIds)
  fail(await f.call('cabinet', { action: 'reorder', ids: [reversedIds[0]] }), 'reorder missing id')
  fail(await f.call('cabinet', { action: 'reorder', ids: [reversedIds[0], reversedIds[0], reversedIds[1]] }), 'reorder duplicate id')
})

test('rules persist to storage, keep a previous backup and affect config', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const initial = ok(await f.call('rules'), 'rules')
  assert.equal(initial.writable, true)
  assert.ok(Array.isArray(initial.families) && initial.families.length >= 5)
  assert.ok(Array.isArray(initial.presets))
  assert.equal(typeof initial.warning, 'string')
  assert.ok(initial.rules && typeof initial.rules.families === 'object')

  const originalLabel = initial.rules.families.anima.label
  const next = structuredClone(initial.rules)
  next.families.anima.label = 'Saved label'
  const saved = ok(await f.call('rules', { rules: next }), 'save rules')
  assert.equal(typeof saved.backup, 'string')
  assert.ok(Array.isArray(saved.families))
  assert.ok(Array.isArray(saved.presets))

  const record = f.table.peek('rules')
  assert.equal(record.rules.families.anima.label, 'Saved label')
  assert.equal(record.backup.families.anima.label, originalLabel)

  const refreshed = ok(await f.call('rules'), 'rules refreshed')
  assert.equal(refreshed.rules.families.anima.label, 'Saved label')
  assert.equal(refreshed.warning, '')
  const config = ok(await f.call('config'), 'config after rules')
  assert.equal(config.families.find((family) => family.id === 'anima').label, 'Saved label')

  const beforeInvalid = f.table.peek('rules')
  const writes = f.state.writes.length
  fail(await f.call('rules', { rules: { families: [] } }), 'invalid rules')
  assert.deepEqual(f.table.peek('rules'), beforeInvalid)
  assert.equal(f.state.writes.length, writes)

  const third = structuredClone(next)
  third.families.anima.label = 'Saved label 2'
  ok(await f.call('rules', { rules: third }), 'save rules again')
  const secondRecord = f.table.peek('rules')
  assert.equal(secondRecord.rules.families.anima.label, 'Saved label 2')
  assert.equal(secondRecord.backup.families.anima.label, 'Saved label')
})

test('settings, model listing and VLM settings use the local mock and never expose keys', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const key = fakeKey('text')
  const saved = ok(await f.call('settings', {
    baseURL: f.mock.chatBase,
    apiKey: key,
    defaultModel: 'text-model',
    models: [{ id: 'text-model' }, { id: 'vlm-model' }],
    userAgentMode: 'prompt-lab',
    tlsMode: 'verify',
  }), 'save settings')
  assert.equal(saved.saved, true)
  assert.equal(saved.settings.hasApiKey, true)
  assert.equal(saved.settings.baseURL, f.mock.chatBase)
  assert.equal(saved.settings.defaultModel, 'text-model')
  assert.equal(saved.settings.userAgentMode, 'prompt-lab')
  assert.equal(saved.probe.ok, true)
  assert.equal(JSON.stringify(saved).includes(key), false)
  assert.equal(f.mock.state.modelTraffic.at(-1).path, '/v1/models')
  assert.equal(f.mock.state.modelTraffic.at(-1).auth, 'Bearer ' + key)
  assert.match(f.mock.state.modelTraffic.at(-1).ua || '', /^PromptLab\//)

  const view = ok(await f.call('settings'), 'get settings')
  assert.equal(view.hasApiKey, true)
  assert.equal(view.baseURL, f.mock.chatBase)
  assert.equal(JSON.stringify(view).includes(key), false)
  assert.equal(f.credentials.map.get('DSH_PROMPT_LAB_LLM_KEY'), key)

  const listed = ok(await f.call('models', { baseURL: f.mock.chatBase, userAgentMode: 'prompt-lab' }), 'models')
  assert.equal(listed.ok, true)
  assert.ok(listed.models.some((model) => model.id === 'text-model'))
  assert.ok(listed.count >= 1)
  const still = ok(await f.call('settings'), 'settings after models')
  assert.equal(still.baseURL, f.mock.chatBase)

  const vlmInitial = ok(await f.call('vlm/settings'), 'vlm settings')
  assert.equal(vlmInitial.useTextService, true)
  assert.equal(vlmInitial.hasApiKey, false)
  fail(await f.call('vlm/settings', { timeoutSeconds: 5 }), 'invalid timeout')
  fail(await f.call('vlm/settings', { reasoningEffort: 'turbo' }), 'invalid effort')

  const vlmSaved = ok(await f.call('vlm/settings', {
    useTextService: true,
    defaultModel: 'vlm-model',
    reasoningEffort: 'low',
    timeoutSeconds: 60,
    models: [{ id: 'vlm-model' }],
  }), 'save vlm settings')
  assert.equal(vlmSaved.saved, true)
  assert.equal(vlmSaved.settings.useTextService, true)
  assert.equal(vlmSaved.settings.defaultModel, 'vlm-model')
  assert.equal(vlmSaved.settings.reasoningEffort, 'low')
  assert.equal(vlmSaved.settings.timeoutSeconds, 60)
  assert.equal(vlmSaved.probe.ok, true)
  assert.equal(JSON.stringify(vlmSaved).includes(key), false)

  const vlmModels = ok(await f.call('vlm/models', { useTextService: true, tlsMode: 'verify' }), 'vlm models')
  assert.equal(vlmModels.ok, true)
  assert.ok(vlmModels.models.some((model) => model.id === 'vlm-model'))
  assert.equal(f.credentials.map.get('DSH_PROMPT_LAB_VLM_KEY'), undefined)
})

test('VLM resolver aligns with web: shared inherits text connection/models, keeps VLM tls/default/reasoning/timeout', () => {
  const own = {
    useTextService: true,
    baseURL: 'http://127.0.0.1:9/v1',
    apiKey: 'vlm-only-key',
    apiKeyEnv: 'VLM_ENV',
    userAgentMode: 'vlm-ua',
    tlsMode: 'allowSelfSigned',
    defaultModel: 'vlm-default',
    models: [{ id: 'vlm-only' }],
    reasoningEffort: 'high',
    timeoutSeconds: 75,
  }
  const text = {
    baseURL: 'http://127.0.0.1:8/v1',
    apiKey: 'text-only-key',
    apiKeyEnv: 'TEXT_ENV',
    userAgentMode: 'prompt-lab',
    tlsMode: 'verify',
    defaultModel: 'text-default',
    models: [{ id: 'text-a' }, { id: 'text-b' }],
    reasoningEffort: 'auto',
    timeoutSeconds: 180,
  }

  const shared = resolveVlmConnection(own, text)
  assert.equal(shared.useTextService, true)
  assert.equal(shared.baseURL, text.baseURL)
  assert.equal(shared.apiKey, text.apiKey)
  assert.equal(shared.apiKeyEnv, text.apiKeyEnv)
  assert.equal(shared.userAgentMode, text.userAgentMode)
  assert.deepEqual(shared.models, text.models)
  assert.equal(shared.tlsMode, own.tlsMode)
  assert.equal(shared.defaultModel, 'vlm-default')
  assert.equal(shared.reasoningEffort, 'high')
  assert.equal(shared.timeoutSeconds, 75)

  const fallbackModel = resolveVlmConnection({ ...own, defaultModel: '' }, text)
  assert.equal(fallbackModel.defaultModel, 'text-default')
  assert.deepEqual(fallbackModel.models, text.models)

  const independent = resolveVlmConnection({ ...own, useTextService: false }, text)
  assert.equal(independent.useTextService, false)
  assert.equal(independent.baseURL, own.baseURL)
  assert.equal(independent.apiKey, own.apiKey)
  assert.equal(independent.apiKeyEnv, own.apiKeyEnv)
  assert.deepEqual(independent.models, own.models)
  assert.equal(independent.tlsMode, own.tlsMode)
  assert.equal(independent.defaultModel, 'vlm-default')
  assert.equal(independent.reasoningEffort, 'high')
  assert.equal(independent.timeoutSeconds, 75)
  assert.equal(independent.userAgentMode, text.userAgentMode)

  const forced = resolveVlmConnection({ ...own, useTextService: false, defaultModel: '' }, text, { forceShared: true })
  assert.equal(forced.useTextService, true)
  assert.equal(forced.baseURL, text.baseURL)
  assert.deepEqual(forced.models, text.models)
  assert.equal(forced.defaultModel, 'text-default')
})

test('vlm/models preview switches from independent to shared text service; shared VLM calls use text connection', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const textKey = fakeKey('text')
  const vlmKey = fakeKey('vlm')
  const deadBase = 'http://127.0.0.1:1/v1'
  ok(await f.call('settings', {
    baseURL: f.mock.chatBase,
    apiKey: textKey,
    defaultModel: 'text-model',
    models: [{ id: 'text-model' }, { id: 'vlm-model' }],
    userAgentMode: 'prompt-lab',
    tlsMode: 'verify',
  }), 'save text settings')

  const savedIndependent = ok(await f.call('vlm/settings', {
    useTextService: false,
    baseURL: deadBase,
    apiKey: vlmKey,
    defaultModel: '',
    reasoningEffort: 'low',
    timeoutSeconds: 75,
    tlsMode: 'allowSelfSigned',
  }), 'save independent vlm settings')
  assert.equal(savedIndependent.settings.useTextService, false)
  assert.equal(savedIndependent.probe.ok, false)

  // 未保存的“共用”预览：必须立即走文本服务，不能仍按已保存的独立配置取模型。
  const sharedPreview = ok(await f.call('vlm/models', { useTextService: true }), 'shared preview models')
  assert.ok(sharedPreview.models.some((m) => m.id === 'text-model'))
  assert.equal(f.mock.state.modelTraffic.at(-1).auth, 'Bearer ' + textKey)
  assert.match(f.mock.state.modelTraffic.at(-1).ua || '', /^PromptLab\//)

  // 未保存的“独立”预览：仍走 VLM 自己的连接与密钥，不回退文本服务。
  const independentPreview = ok(await f.call('vlm/models', {
    useTextService: false, baseURL: f.mock.chatBase, apiKey: vlmKey, userAgentMode: 'prompt-lab',
  }), 'independent preview models')
  assert.ok(independentPreview.models.some((m) => m.id === 'vlm-model'))
  assert.equal(f.mock.state.modelTraffic.at(-1).auth, 'Bearer ' + vlmKey)

  const deadPreview = await f.call('vlm/models', { useTextService: false })
  assert.equal(deadPreview.ok, false, 'independent preview must not silently use text service')

  // 保存为共用后：实际 VLM 调用使用文本连接/密钥，默认模型优先 VLM，reasoning 用 VLM。
  const savedShared = ok(await f.call('vlm/settings', {
    useTextService: true, defaultModel: '', reasoningEffort: 'low', timeoutSeconds: 75, tlsMode: 'allowSelfSigned',
  }), 'save shared vlm settings')
  assert.equal(savedShared.settings.useTextService, true)
  assert.equal(savedShared.probe.ok, true)

  ok(await f.call('reverse', { family: 'anima', engine: 'vlm', imageB64: pngB64() }), 'shared vlm reverse')
  let req = f.mock.state.requests.at(-1)
  assert.equal(req.body.model, 'text-model')
  assert.equal(req.body.reasoning_effort, 'low')
  assert.equal(req.auth, 'Bearer ' + textKey)
  assert.match(req.ua || '', /^PromptLab\//)

  ok(await f.call('vlm/settings', { useTextService: true, defaultModel: 'vlm-model', reasoningEffort: 'high' }), 'save vlm default model')
  ok(await f.call('reverse', { family: 'anima', engine: 'vlm', imageB64: pngB64() }), 'shared vlm reverse with own default')
  req = f.mock.state.requests.at(-1)
  assert.equal(req.body.model, 'vlm-model')
  assert.equal(req.body.reasoning_effort, 'high')
  assert.equal(req.auth, 'Bearer ' + textKey)

  const echoed = JSON.stringify([sharedPreview, independentPreview, savedShared])
  assert.equal(echoed.includes(textKey), false)
  assert.equal(echoed.includes(vlmKey), false)
})

test('probe reports local LLM, VLM and WD14 health with booru/viking disabled', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  const body = { wd14: f.mock.base, booru: '', viking: '', online: false }
  const saved = ok(await f.call('services', body), 'save services')
  assert.equal(saved.wd14, f.mock.base)
  assert.equal(saved.booru, '')
  assert.equal(saved.viking, '')
  assert.equal(saved.online, false)
  const view = ok(await f.call('services'), 'get services')
  assert.equal(view.wd14, f.mock.base)
  assert.equal(view.online, false)
  const config = ok(await f.call('config'), 'config')
  assert.equal(config.services.booru.enabled, false)
  assert.equal(config.services.viking.enabled, false)

  const probe = ok(await f.call('probe', {}), 'probe')
  assert.equal(probe.ok, true)
  assert.equal(probe.llm.ok, true)
  assert.equal(probe.vlm.ok, true)
  assert.equal(probe.wd14.ok, true)
  assert.equal(probe.wd14.loaded, true)
  assert.equal(probe.booru.disabled, true)
  assert.ok(Array.isArray(probe.viking))
})

test('MOSS generation and reverse share the same validated bbox Layout through DSH RPC', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const key = await configureModels(f)
  const b64 = pngB64(864, 1536)
  const gen = { family: 'moss', mode: 'gen', brief: 'A library, canvas 864x1536.', verifyAnchors: false }
  f.mock.state.replies.push({ positive: MOSS_BBOX })
  const generated = ok(await f.call('compose', { ...gen, bboxStyle: true }), 'moss bbox generation')
  assert.equal(generated.bboxStyle, true)
  assert.equal(generated.validation.valid, true)
  assert.equal(generated.params.size, '864x1536')
  const layout = JSON.parse(generated.positive)
  assert.equal(layout.bbox_coord_space, 'abs_centralized')
  assert.equal(layout.bbox_format, 'yxyx')
  assert.deepEqual(layout.items.map(i => i.bbox), [[-768, -432, 768, 432], [-480, -232, 632, 248]])
  assert.ok(!('width' in layout) && !('height' in layout))
  assert.match(f.mock.state.requests.at(-1).body.messages[0].content, /MOSS bbox · Layout JSON/)
  f.mock.state.replies.push({ positive: MOSS_PLAIN })
  const plainGen = ok(await f.call('compose', gen), 'moss plain generation')
  assert.equal(plainGen.positive, MOSS_PLAIN)
  assert.equal(plainGen.bboxStyle, false)

  f.mock.state.replies.push({ positive: MOSS_BBOX, params: {}, notes: [] })
  const styled = ok(await f.call('reverse', { family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: true }), 'moss bbox reverse')
  assert.equal(styled.engine, 'vlm')
  assert.equal(styled.bboxStyle, true)
  assert.equal(styled.validation.valid, true)
  assert.equal(styled.positive, generated.positive)
  assert.equal(styled.vlmModel, 'vlm-model')

  const req = f.mock.state.requests.at(-1)
  assert.equal(req.body.model, 'vlm-model')
  assert.equal(req.body.reasoning_effort, 'low')
  assert.equal(req.auth, 'Bearer ' + key)
  const content = req.body.messages.at(-1).content
  assert.ok(Array.isArray(content))
  const imagePart = content.find((part) => part.type === 'image_url')
  assert.ok(imagePart)
  assert.equal(imagePart.image_url.url, 'data:image/png;base64,' + b64)
  assert.match(req.body.messages[0].content, /MOSS bbox · Layout JSON/)
  assert.match(content.find(p => p.type === 'text').text, /画布固定为 864x1536/)

  f.mock.state.replies.push({ positive: MOSS_PLAIN, params: {}, notes: [] })
  const plain = ok(await f.call('reverse', { family: 'moss', engine: 'vlm', imageB64: b64 }), 'moss plain reverse')
  assert.equal(plain.bboxStyle, false)
  assert.equal(plain.validation.valid, true)
  assert.equal(plain.positive, MOSS_PLAIN)
  assert.doesNotMatch(f.mock.state.requests.at(-1).body.messages[0].content, /MOSS bbox · Layout JSON/)

  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const anima = ok(await f.call('reverse', { family: 'anima', engine: 'vlm', imageB64: b64, bboxStyle: true }), 'anima reverse')
  assert.equal(anima.bboxStyle, false)

  const calls = f.mock.state.chatCalls
  fail(await f.call('reverse', { family: 'moss', engine: 'wd14', imageB64: b64, bboxStyle: true }), 'bbox with forced wd14')
  fail(await f.call('reverse', { family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: 'yes' }), 'bbox non-boolean')
  assert.equal(f.mock.state.chatCalls, calls)
})

test('MOSS layoutCanvas maps target canvas coordinates through DSH RPC', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  const canvasDraft = (width, height, box = [0, 0, width, height]) => ({
    width, height, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'An illustrated library.', canvas: 'single' },
    items: [{ label: 'object', caption: 'Vaulted ceilings and warm light.', bbox: box }],
  })
  const bboxOf = (result) => JSON.parse(result.positive).items[0].bbox

  // 生成：显式 canvas 覆盖 brief 中的画布尺寸，直接按目标输出
  f.mock.state.replies.push({ positive: canvasDraft(1024, 1536) })
  const gen = ok(await f.call('compose', {
    family: 'moss', mode: 'gen', brief: 'A library, canvas 864x1536.', verifyAnchors: false,
    bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 },
  }), 'moss layoutCanvas generation')
  assert.equal(gen.bboxStyle, true)
  assert.equal(gen.validation.valid, true)
  assert.equal(gen.params.size, '1024x1536')
  assert.equal(gen.layout.width, 1024)
  assert.equal(gen.layout.height, 1536)
  assert.deepEqual(bboxOf(gen), [-768, -512, 768, 512])
  assert.match(f.mock.state.requests.at(-1).body.messages.at(-1).content, /画布固定为 1024x1536/)
  assert.doesNotMatch(f.mock.state.requests.at(-1).body.messages[0].content, /1344x768/)

  // 反推默认目标：metadata 原图尺寸 1728x3072，VLM 按识图 864x1536 作画后按同框比放大 2 倍
  const b64 = pngB64(864, 1536)
  f.mock.state.replies.push({ positive: canvasDraft(864, 1536) })
  const orig = ok(await f.call('reverse', {
    family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: true,
    imageMeta: { originalWidth: 1728, originalHeight: 3072, imageResized: true },
  }), 'moss reverse original size')
  assert.equal(orig.params.size, '1728x3072')
  assert.equal(orig.layout.width, 1728)
  assert.equal(orig.layout.height, 3072)
  assert.deepEqual(bboxOf(orig), [-1536, -864, 1536, 864])
  assert.match(f.mock.state.requests.at(-1).body.messages.at(-1).content.find(p => p.type === 'text').text, /画布固定为 864x1536/)

  // contain / stretch：同一份识图草稿按不同 fit 映射到 1536x1536
  f.mock.state.replies.push({ positive: canvasDraft(864, 1536) })
  const contain = ok(await f.call('reverse', {
    family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: true,
    layoutCanvas: { width: 1536, height: 1536, fit: 'contain' },
  }), 'moss reverse contain')
  assert.equal(contain.params.size, '1536x1536')
  assert.deepEqual(bboxOf(contain), [-768, -432, 768, 432])

  f.mock.state.replies.push({ positive: canvasDraft(864, 1536) })
  const stretch = ok(await f.call('reverse', {
    family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: true,
    layoutCanvas: { width: 1536, height: 1536, fit: 'stretch' },
  }), 'moss reverse stretch')
  assert.equal(stretch.params.size, '1536x1536')
  assert.deepEqual(bboxOf(stretch), [-768, -768, 768, 768])

  // recompose：VLM 直接按目标画布作画；重试仍携带同样的 canvas 约束
  f.mock.state.replies.push({ positive: { ...canvasDraft(1536, 1536), bbox_coord_space: undefined } }, { positive: canvasDraft(1536, 1536) })
  const before = f.mock.state.chatCalls
  const recompose = ok(await f.call('reverse', {
    family: 'moss', engine: 'vlm', imageB64: b64, bboxStyle: true,
    layoutCanvas: { width: 1536, height: 1536, fit: 'recompose' },
  }), 'moss reverse recompose')
  assert.equal(f.mock.state.chatCalls, before + 2)
  assert.equal(recompose.validation.retried, true)
  assert.equal(recompose.layout.width, 1536)
  assert.deepEqual(bboxOf(recompose), [-768, -768, 768, 768])
  assert.match(f.mock.state.requests.at(-1).body.messages.at(-1).content.find(p => p.type === 'text').text, /画布固定为 1536x1536/)

  // 无效类型 / 非 16 / 未知 fit / 不支持的 mode：BAD_REQUEST 且零模型调用
  const calls = f.mock.state.chatCalls
  for (const payload of [
    { family: 'moss', mode: 'gen', brief: 'A library.', bboxStyle: true, layoutCanvas: { width: 1025, height: 1536 } },
    { family: 'moss', mode: 'gen', brief: 'A library.', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536, fit: 'cover' } },
    { family: 'moss', mode: 'gen', brief: 'A library.', bboxStyle: true, layoutCanvas: '1024x1536' },
    { family: 'moss', mode: 'gen', brief: 'A library.', layoutCanvas: { width: 1024, height: 1536 } },
    { family: 'moss', mode: 'refine', source: 'a cup', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } },
    { family: 'anima', mode: 'gen', brief: 'A library.', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } },
  ]) {
    const error = fail(await f.call('compose', payload), 'rejected canvas payload')
    assert.equal(error.details.status, 400)
  }
  const wd = fail(await f.call('reverse', {
    family: 'moss', engine: 'wd14', imageB64: b64, bboxStyle: true,
    layoutCanvas: { width: 1024, height: 1536 },
  }), 'wd14 with canvas')
  assert.equal(wd.details.status, 400)
  assert.equal(f.mock.state.chatCalls, calls)
})

test('prompt_lab_compose exposes bboxStyle and layoutCanvas and generates a canvas Layout', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  const tool = f.tools.find((item) => item.name === 'prompt_lab_compose')
  assert.ok(tool, '应注册 prompt_lab_compose 工具')
  assert.ok(tool.parameters.properties.bboxStyle, '工具 schema 应声明 bboxStyle')
  assert.ok(tool.parameters.properties.layoutCanvas, '工具 schema 应声明 layoutCanvas')

  f.mock.state.replies.push({ positive: {
    width: 1024, height: 1536, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A watercolor poster for a winter market.', canvas: 'single' },
    items: [{ label: 'text', caption: 'A short title.', text: '冬日集市', bbox: [32, 96, 992, 288] }],
  } })
  const value = await tool.execute({
    mode: 'gen', family: 'moss', brief: 'A watercolor poster, canvas 864x1536.',
    bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 },
  }, { signal: new AbortController().signal })
  assert.equal(value.params.size, '1024x1536')
  assert.equal(value.layout.width, 1024)
  assert.equal(value.layout.height, 1536)
  const layout = JSON.parse(value.positive)
  assert.equal(layout.items[0].text, '冬日集市')
  assert.deepEqual(layout.items[0].bbox, [-672, -480, -480, 480])
})

test('MOSS iteration keeps the same geometry via DSH RPC and the agent tool', async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  const tool = f.tools.find(item => item.name === 'prompt_lab_compose')
  assert.equal(tool.parameters.properties.lockLayout.type, 'boolean')
  assert.equal(tool.parameters.properties.params.properties.size.type, 'string')
  const base = { bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx', summary: { caption: 'A poster.' },
    items: [{ label: 'object', caption: 'A yellow cup.', bbox: [-768, -432, 768, 432] }] }
  const edit = { ...base, items: [{ label: 'object', caption: 'A blue cup.', bbox: [-10, -20, 10, 20] }] }
  const input = { mode: 'iterate', family: 'moss', positive: JSON.stringify(base), feedback: 'Blue cup.', params: { size: '864x1536' } }
  const reply = { positive: edit, params: { size: '1024x1024' } }
  f.mock.state.replies.push(reply, reply, reply)
  const rpc = ok(await f.call('compose', { ...input, lockLayout: true }), 'locked iteration')
  const automatic = await tool.execute(input, {})
  for (const result of [rpc, automatic]) {
    assert.equal(result.params.size, '864x1536')
    assert.equal(result.validation.valid, true)
    assert.deepEqual(JSON.parse(result.positive).items[0], { ...edit.items[0], bbox: base.items[0].bbox })
  }
  const free = await tool.execute({ ...input, lockLayout: false }, {})
  assert.deepEqual(JSON.parse(free.positive).items, edit.items)
})

test('reverse falls back to WD14 on VLM refusal, can force WD14, and fails without fallback', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  await configureModels(f)
  ok(await f.call('services', { wd14: f.mock.base, booru: '', viking: '', online: false }), 'configure wd14')
  const b64 = pngB64()

  f.mock.state.replies.push('I cannot view this image.', { positive: GOOD_ANIMA, params: {}, notes: [] })
  const fallback = ok(await f.call('reverse', { family: 'anima', engine: 'auto', imageB64: b64 }), 'fallback')
  assert.equal(fallback.engine, 'wd14')
  assert.equal(fallback.vlmTried, true)
  assert.equal(fallback.llmUsed, true)
  assert.equal(fallback.bboxStyle, false)
  assert.equal(fallback.validation.valid, true)
  assert.equal(fallback.positive, GOOD_ANIMA)
  assert.equal(f.mock.state.wdCalls, 1)
  assert.equal(f.mock.state.tagsRequests.at(-1).imageB64, b64)
  assert.equal(f.mock.state.chatCalls, 2)

  const wdBefore = f.mock.state.wdCalls
  const chatBefore = f.mock.state.chatCalls
  const forced = ok(await f.call('reverse', { family: 'noobai', engine: 'wd14', organize: false, imageB64: b64 }), 'forced wd14')
  assert.equal(forced.engine, 'wd14')
  assert.equal(forced.vlmTried, false)
  assert.equal(forced.llmUsed, false)
  assert.match(forced.positive, /1girl/)
  assert.equal(f.mock.state.wdCalls, wdBefore + 1)
  assert.equal(f.mock.state.chatCalls, chatBefore)

  f.mock.state.replies.push('I cannot view this image.')
  fail(await f.call('reverse', { family: 'anima', engine: 'vlm', imageB64: b64 }), 'forced vlm refusal')
  assert.equal(f.mock.state.wdCalls, wdBefore + 1)
  assert.equal(f.mock.state.chatCalls, chatBefore + 1)
})

test('reverse path access is limited to forced WD14 and /images/', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  ok(await f.call('services', { wd14: f.mock.base, booru: '', viking: '', online: false }), 'configure wd14')
  const b64 = pngB64()
  const forced = ok(await f.call('reverse', { family: 'noobai', engine: 'wd14', organize: false, path: '/images/sample.png' }), 'forced wd14 path')
  assert.equal(forced.engine, 'wd14')
  assert.equal(f.mock.state.wdCalls, 1)
  assert.equal(f.mock.state.tagsRequests.at(-1).path, '/images/sample.png')
  assert.equal(f.mock.state.chatCalls, 0)

  for (const payload of [
    { family: 'noobai', engine: 'auto', path: '/images/sample.png' },
    { family: 'noobai', engine: 'vlm', path: '/images/sample.png' },
    { family: 'noobai', engine: 'wd14', path: '/images/sample.png', imageB64: b64 },
    { family: 'noobai', engine: 'wd14', path: '/images/../secret.png' },
    { family: 'noobai', engine: 'wd14', path: '/etc/passwd' },
    { family: 'noobai', engine: 'wd14', path: '/images/ok.png', url: 'http://127.0.0.1/x.png' },
  ]) fail(await f.call('reverse', payload), 'rejected path payload: ' + payload.engine + ' ' + payload.path)
  assert.equal(f.mock.state.wdCalls, 1)
  assert.equal(f.mock.state.chatCalls, 0)
})

test('compose generates, refines, iterates and applies cabinet prefix/blend entries', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const key = await configureModels(f)

  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const gen = ok(await f.call('compose', { family: 'anima', mode: 'gen', brief: 'woman reading by a window', verifyAnchors: false }), 'compose gen')
  assert.equal(gen.ok, true)
  assert.equal(gen.positive, GOOD_ANIMA)
  assert.equal(gen.negative, '')
  assert.equal(gen.validation.valid, true)
  assert.ok(gen.params && typeof gen.params === 'object')
  const req = f.mock.state.requests.at(-1)
  assert.equal(req.body.model, 'text-model')
  assert.equal(req.auth, 'Bearer ' + key)
  assert.equal(Array.isArray(req.body.messages), true)
  assert.equal(req.body.messages.at(-1).role, 'user')
  assert.equal(typeof req.body.temperature, 'number')

  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const refine = ok(await f.call('compose', { family: 'anima', mode: 'refine', source: GOOD_ANIMA, verifyAnchors: false }), 'compose refine')
  assert.equal(refine.validation.valid, true)

  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const iterate = ok(await f.call('compose', { family: 'anima', mode: 'iterate', positive: GOOD_ANIMA, feedback: 'Make the light warmer.', verifyAnchors: false }), 'compose iterate')
  assert.equal(iterate.validation.valid, true)

  const calls = f.mock.state.chatCalls
  for (const payload of [
    { family: 'anima', mode: 'gen' },
    { family: 'nope', mode: 'gen', brief: 'x' },
    { family: 'constructor', mode: 'gen', brief: 'x' },
    { family: 'anima', mode: 'gen', brief: 'x', composition: 'constructor' },
    { family: 'anima', mode: 'refine', source: '' },
    { family: 'anima', mode: 'iterate', positive: GOOD_ANIMA, feedback: '' },
  ]) fail(await f.call('compose', payload), 'invalid compose')
  assert.equal(f.mock.state.chatCalls, calls)

  const ink = ok(await f.call('cabinet', { action: 'create', name: 'Ink', mode: 'blend', text: 'Use sparing ink washes' }), 'cabinet ink').items[0]
  const prefix = ok(await f.call('cabinet', { action: 'create', name: 'Trigger', mode: 'prefix', text: 'MOSS_STYLE' }), 'cabinet prefix').items.find((item) => item.id !== ink.id)
  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const selected = ok(await f.call('compose', {
    family: 'anima', mode: 'gen', brief: 'woman reading by a window', verifyAnchors: false,
    cabinetSelection: [{ id: ink.id, mode: 'blend' }, { id: prefix.id, mode: 'prefix' }],
  }), 'compose with cabinet')
  assert.ok(selected.positive.startsWith('MOSS_STYLE, '))
  const userText = f.mock.state.requests.at(-1).body.messages.at(-1).content
  assert.equal(typeof userText, 'string')
  assert.ok(userText.includes('Use sparing ink washes'))

  ok(await f.call('cabinet', { action: 'delete', id: prefix.id, version: prefix.version }), 'delete prefix')
  const before = f.mock.state.chatCalls
  fail(await f.call('compose', { family: 'anima', mode: 'gen', brief: 'x', verifyAnchors: false, cabinetSelection: [{ id: prefix.id, mode: 'prefix' }] }), 'stale cabinet selection')
  assert.equal(f.mock.state.chatCalls, before)
})

test('image-assisted iteration sends the image to the configured VLM and rejects unusable vision replies', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const key = await configureModels(f)
  const b64 = pngB64(96, 128)
  const calls = f.mock.state.chatCalls

  for (const payload of [
    { mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Cooler light.', imageAssist: true, imageRole: 'unknown', imageB64: b64 },
    { mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Cooler light.', imageAssist: true, imageB64: '' },
    { mode: 'gen', family: 'anima', brief: 'A cup.', imageAssist: true, imageB64: b64 },
    { mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Cooler light.', imageAssist: 'yes', imageB64: b64 },
  ]) fail(await f.call('compose', payload), 'invalid image-assisted payload')
  assert.equal(f.mock.state.chatCalls, calls)

  f.mock.state.replies.push({ positive: GOOD_ANIMA, params: {}, notes: [] })
  const result = ok(await f.call('compose', {
    mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Make the light cooler.',
    imageAssist: true, imageRole: 'correct', imageB64: b64, verifyAnchors: false,
  }), 'image iterate')
  assert.equal(result.positive, GOOD_ANIMA)
  assert.equal(result.validation.valid, true)
  const req = f.mock.state.requests.at(-1)
  assert.equal(req.body.model, 'vlm-model')
  assert.equal(req.body.reasoning_effort, 'low')
  assert.equal(req.auth, 'Bearer ' + key)
  const content = req.body.messages.at(-1).content
  assert.ok(Array.isArray(content))
  const imagePart = content.find((part) => part.type === 'image_url')
  assert.ok(imagePart)
  assert.equal(imagePart.image_url.url, 'data:image/png;base64,' + b64)
  const textPart = content.find((part) => part.type === 'text')
  assert.ok(textPart && textPart.text.includes('Make the light cooler.'))
  assert.equal(f.mock.state.chatCalls, calls + 1)

  f.mock.state.replies.push("I'm unable to view images.")
  fail(await f.call('compose', {
    mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Make the light cooler.',
    imageAssist: true, imageRole: 'reference', imageB64: b64, verifyAnchors: false,
  }), 'vision refusal')
  assert.equal(f.mock.state.chatCalls, calls + 2)
  assert.equal(f.mock.state.wdCalls, 0)

  f.mock.state.replies.push({ positive: '1girl, solo, fully clothed, white shirt,\nThe woman stands by the window. Soft daylight illuminates the quiet room.', params: {}, notes: [] })
  const clothed = ok(await f.call('compose', {
    mode: 'iterate', family: 'anima', positive: GOOD_ANIMA, feedback: 'Keep the clothing unchanged.',
    imageAssist: true, imageRole: 'preserve', imageB64: b64, verifyAnchors: false,
  }), 'fully clothed envelope')
  assert.ok(clothed.positive.includes('fully clothed'))
  assert.equal(f.mock.state.chatCalls, calls + 3)
})
