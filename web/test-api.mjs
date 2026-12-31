import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { taskDiagnostics } from './diagnostics.js'
import { buildSystem, buildUser, styleFor } from './engine.js'
import { USER_AGENT_HEADERS } from './llm.js'

const rules = JSON.parse(readFileSync(new URL('./rules.json', import.meta.url)))
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)))
const good = '1girl, solo, white shirt,\nThe woman reads an open book by the window. Warm sunlight falls across the quiet room.'
// 只含 IHDR 头的最小 PNG：用于验证尺寸遥测，不会产生真实图片内容。
const png = (width, height) => {
  const head = Buffer.alloc(24)
  head.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head.toString('base64')
}
const lossyWebp = (width, height) => {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'ascii'); bytes.writeUInt32LE(22, 4)
  bytes.write('WEBP', 8, 'ascii'); bytes.write('VP8 ', 12, 'ascii'); bytes.writeUInt32LE(10, 16)
  bytes.set([0x9d, 0x01, 0x2a], 23); bytes.writeUInt16LE(width, 26); bytes.writeUInt16LE(height, 28)
  return bytes.toString('base64')
}

async function fixture(fallbackToWd14 = true, corruptRules = false, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-lab-api-'))
  const rulesPath = join(dir, 'rules.json'), configPath = join(dir, 'config.json')
  const state = { replies: [], requests: [], modelTraffic: [], chatCalls: 0, wdCalls: 0, loaded: true, onChat: null, onChatClose: null }
  const stubHandler = async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/health') return res.end(JSON.stringify({ ok: state.loaded, loaded: state.loaded }))
    if (req.url === '/tags') { state.wdCalls++; return res.end(JSON.stringify({ ok: true, tags: '1girl, solo, white_shirt', rating: 'general', count: 3, ms: 1 })) }
    if (['/v1/models', '/v1/chat/completions'].includes(req.url)) {
      state.modelTraffic.push({ path: req.url, ua: req.headers['user-agent'] })
    }
    if (req.url === '/v1/models') return res.end('{"data":[{"id":"test-model"}]}')
    if (req.url === '/v1/chat/completions') {
      state.chatCalls++
      state.requests.push(body)
      const reply = state.replies.shift() ?? { positive: good, negative: '', params: {}, notes: [] }
      state.onChat?.()
      if (reply?.hold) { res.once('close', () => state.onChatClose?.()); return }
      if (reply?.choices) return res.end(JSON.stringify(reply))
      if (reply?.httpStatus) { res.writeHead(reply.httpStatus); return res.end(JSON.stringify({ error: reply.error })) }
      return res.end(JSON.stringify({ model: 'test-model', choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }] }))
    }
    res.writeHead(404); res.end('{}')
  }
  // 自签证书场景：文本网关也走 https，用来验证「证书校验」在文本链路上同样生效。
  const stub = options.selfSigned
    ? createHttpsServer({
      cert: readFileSync(new URL('./test-fixtures/tls/cert.pem', import.meta.url)),
      key: readFileSync(new URL('./test-fixtures/tls/key.pem', import.meta.url)),
    }, stubHandler)
    : createServer(stubHandler)
  const scheme = options.selfSigned ? 'https' : 'http'
  const stubPort = await listen(stub)
  const reserved = createServer(), port = await listen(reserved)
  await new Promise((r) => reserved.close(r))
  if (corruptRules) {
    const backupDir = join(dir, 'settings', 'rules-backups')
    mkdirSync(backupDir, { recursive: true })
    writeFileSync(join(backupDir, '2026-11-16-valid.json'), JSON.stringify(rules))
    writeFileSync(rulesPath, '{broken rules')
  } else {
    writeFileSync(rulesPath, JSON.stringify(rules))
  }
  writeFileSync(configPath, JSON.stringify({ server: { host: '127.0.0.1', port }, camera: {}, llm: { baseURL: `${scheme}://127.0.0.1:${stubPort}/v1`, apiKeyEnv: 'API_TEST_KEY', defaultModel: 'test-model', models: [{ id: 'test-model' }], timeoutSeconds: 5, maxTokens: 1000,
      highReasoningMaxTokens: { 'test-model': 5000 } },
    wd14: { host: `http://127.0.0.1:${stubPort}`, timeoutSeconds: 5 }, vlm: { enabled: true, fallbackToWd14, timeoutSeconds: 5 }, booru: { enabled: false }, viking: { enabled: false, instances: [] } }))
  const child = spawn(process.execPath, [new URL('./server.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CONFIG_PATH: configPath, RULES_READ_PATH: rulesPath, RULES_WRITE_PATH: rulesPath, SETTINGS_DIR: join(dir, 'settings'), API_TEST_KEY: 'FAKE_TEST_KEY', LLM_BASE_URL: '', WORKBUDDY_API_KEY: '', VLM_BASE_URL: '', VLM_API_KEY: '', OPENVIKING_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (c) => { output += c }); child.stderr.on('data', (c) => { output += c })
  const base = `http://127.0.0.1:${port}`
  const close = async () => {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit') }
    stub.closeAllConnections()
    await new Promise((r) => stub.close(r))
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(output)
      try { if ((await fetch(base + '/api/config')).ok) break } catch { /* startup */ }
      await new Promise((r) => setTimeout(r, 20))
      if (i === 99) throw new Error('Server startup timed out: ' + output)
    }
  } catch (error) {
    await close()
    throw error
  }
  const api = async (path, body, options = {}) => {
    const res = await fetch(base + path, { ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), ...options })
    return { status: res.status, body: await res.json(), requestId: res.headers.get('x-request-id') }
  }
  return { state, api, rulesPath, close, logDir: join(dir, 'settings', 'logs') }
}

test('settings choose the workbench UA for previews, probing and subsequent model calls', async () => {
  const f = await fixture()
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)))
    const expected = 'PromptLab/' + pkg.version
    assert.equal(USER_AGENT_HEADERS['prompt-lab'], expected)
    const initial = await f.api('/api/settings')
    assert.equal(initial.body.userAgentMode, 'runtime')
    for (const [mode, expectedUa] of Object.entries(USER_AGENT_HEADERS)) {
      assert.equal((await f.api('/api/models', { userAgentMode: mode })).status, 200)
      assert.deepEqual(f.state.modelTraffic.at(-1), { path: '/v1/models', ua: expectedUa })
    }
    assert.equal((await f.api('/api/settings')).body.userAgentMode, 'runtime')

    for (const [mode, expectedUa] of Object.entries(USER_AGENT_HEADERS)) {
      const saved = await f.api('/api/settings', { userAgentMode: mode })
      assert.equal(saved.status, 200)
      assert.equal(saved.body.settings.userAgentMode, mode)
      assert.deepEqual(f.state.modelTraffic.at(-1), { path: '/v1/models', ua: expectedUa })
      const result = await f.api('/api/compose', { family: 'anima', brief: 'A cup.', verifyAnchors: false })
      assert.equal(result.status, 200)
      assert.deepEqual(f.state.modelTraffic.at(-1), { path: '/v1/chat/completions', ua: expectedUa })
    }

    const before = f.state.modelTraffic.length
    for (const path of ['/api/settings', '/api/models']) {
      assert.equal((await f.api(path, { userAgentMode: 'unsupported' })).status, 400)
    }
    assert.equal(f.state.modelTraffic.length, before)
    assert.equal((await f.api('/api/settings')).body.userAgentMode, 'codex-cli')

    const reset = await f.api('/api/settings', { userAgentMode: 'runtime' })
    assert.equal(reset.body.settings.userAgentMode, 'runtime')
    assert.equal(f.state.modelTraffic.at(-1).path, '/v1/models')
    assert.equal(Object.values(USER_AGENT_HEADERS).includes(f.state.modelTraffic.at(-1).ua), false)
  } finally { await f.close() }
})

test('image-assisted iteration sends the image to VLM with role guidance and keeps it out of logs', async () => {
  const f = await fixture()
  const imageB64 = 'iVBORw0KGgo-test-image-marker'
  try {
    await f.api('/api/vlm/settings', { useTextService: true, defaultModel: 'test-model', reasoningEffort: 'low' })
    f.state.replies.push({ positive: good })
    const result = await f.api('/api/compose', { mode: 'iterate', family: 'anima', positive: good,
      feedback: 'Make the light cooler.', imageAssist: true, imageRole: 'correct', imageB64 })
    assert.equal(result.status, 200)
    const request = f.state.requests.at(-1)
    assert.deepEqual(request.messages.at(-1).content[1], {
      type: 'image_url', image_url: { url: 'data:image/png;base64,' + imageB64 },
    })
    assert.match(request.messages.at(-1).content[0].text, /以图片纠偏/)
    assert.match(request.messages.at(-1).content[0].text, /本轮修改要求 > 图片实际可见内容 > 当前提示词/)
    assert.equal(request.model, 'test-model')
    assert.equal(request.reasoning_effort, 'low')
    const { readdirSync } = await import('node:fs')
    const logs = readdirSync(f.logDir).map(name => readFileSync(join(f.logDir, name), 'utf8')).join('\n')
    assert.doesNotMatch(logs, /iVBORw0KGgo-test-image-marker/)
  } finally { await f.close() }
})

test('image-assisted iteration validates role, image presence, size and mode before calling a model', async () => {
  const f = await fixture()
  try {
    const base = { mode: 'iterate', family: 'anima', positive: good, feedback: 'Cooler light.', imageAssist: true, imageB64: 'a' }
    for (const payload of [
      { ...base, imageRole: 'unknown' },
      { ...base, imageB64: '' },
      { ...base, imageB64: 'a'.repeat(12 * 1024 * 1024 + 1) },
      { ...base, mode: 'gen', brief: 'A cup.' },
    ]) assert.equal((await f.api('/api/compose', payload)).status, 400)
    assert.equal(f.state.chatCalls, 0)
  } finally { await f.close() }
})

test('image-assisted iteration reports a vision refusal without falling back to text', async () => {
  const f = await fixture()
  try {
    f.state.replies.push("I'm unable to view images.")
    const result = await f.api('/api/compose', { mode: 'iterate', family: 'anima', positive: good,
      feedback: 'Make the light cooler.', imageAssist: true, imageRole: 'reference', imageB64: 'iVBORw0KGgo-test' })
    assert.equal(result.status, 502)
    assert.match(result.body.error, /视觉模型没有给出可用修改/)
    assert.equal(f.state.chatCalls, 1)
  } finally { await f.close() }
})

test('image-assisted iteration does not reject a valid prompt mentioning fully clothed', async () => {
  const f = await fixture()
  try {
    f.state.replies.push({ positive: '1girl, solo, fully clothed, white shirt,\nThe woman stands by the window. Soft daylight illuminates the quiet room.' })
    const result = await f.api('/api/compose', { mode: 'iterate', family: 'anima', positive: good,
      feedback: 'Keep the clothing unchanged.', imageAssist: true, imageRole: 'preserve', imageB64: 'iVBORw0KGgo-test' })
    assert.equal(result.status, 200)
    assert.match(result.body.positive, /fully clothed/)
  } finally { await f.close() }
})

test('VLM settings route image requests independently and keep text fallback on the text service', async () => {
  const f = await fixture()
  const seen = []
  let unavailable = false
  const vision = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    seen.push({ path: req.url, body, authenticated: req.headers.authorization === 'Bearer FAKE_VLM_KEY',
      textKey: req.headers.authorization === 'Bearer FAKE_TEST_KEY' })
    res.setHeader('Content-Type', 'application/json')
    if (unavailable) { res.writeHead(503); return res.end('{"error":"unavailable"}') }
    if (req.url.endsWith('/models')) return res.end('{"data":[{"id":"vision-model"}]}')
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify({ positive: good }) } }] }))
  })
  try {
    const port = await listen(vision)
    const baseURL = `http://127.0.0.1:${port}/v1`
    const initial = await f.api('/api/vlm/settings')
    assert.equal(initial.body.useTextService, true)
    assert.equal(initial.body.hasApiKey, false)
    await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test', reasoningEffort: 'high' })
    assert.equal(Object.hasOwn(f.state.requests.at(-1), 'reasoning_effort'), false)
    const preview = await f.api('/api/vlm/models', { useTextService: false, baseURL })
    assert.equal(preview.body.models[0].id, 'vision-model')
    assert.equal(seen.at(-1).authenticated, false)
    assert.equal(seen.at(-1).textKey, false)
    assert.equal((await f.api('/api/vlm/settings')).body.useTextService, true)

    const saved = await f.api('/api/vlm/settings', { useTextService: false, baseURL, apiKey: 'FAKE_VLM_KEY',
      defaultModel: 'vision-model', models: ['vision-model'], reasoningEffort: 'high' })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.probe.ok, true)
    assert.equal(saved.body.settings.reasoningEffort, 'high')
    assert.equal(saved.body.settings.hasApiKey, true)
    assert.equal(seen.at(-1).authenticated, true)
    assert.doesNotMatch(JSON.stringify(saved.body), /FAKE_VLM_KEY|FAKE_TEST_KEY/)
    const persisted = readFileSync(join(f.logDir, '..', 'vlm-settings.json'), 'utf8')
    assert.doesNotMatch(persisted, /FAKE_VLM_KEY/)
    assert.equal((await f.api('/api/settings')).body.defaultModel, 'test-model')
    assert.equal((await f.api('/api/settings')).body.hasApiKey, true)
    await f.api('/api/vlm/models', { useTextService: false, baseURL: baseURL + '/other' })
    assert.equal(seen.at(-1).authenticated, false)
    await f.api('/api/vlm/models', { useTextService: false, baseURL })
    assert.equal(seen.at(-1).authenticated, true)
    await f.api('/api/vlm/models', { useTextService: false, baseURL, apiKey: '' })
    assert.equal(seen.at(-1).authenticated, false)

    const reverse = { family: 'anima', engine: 'vlm', imageB64: 'test', model: 'text-override', reasoningEffort: 'low' }
    const before = f.state.chatCalls
    const result = await f.api('/api/reverse', reverse)
    assert.equal(result.status, 200)
    assert.equal(result.body.vlmModel, 'vision-model')
    assert.equal(f.state.chatCalls, before)
    assert.equal(seen.at(-1).body.reasoning_effort, 'high')
    assert.equal(seen.at(-1).authenticated, true)
    assert.ok(seen.at(-1).body.messages[1].content.some(part => part.type === 'image_url'))
    assert.equal(Object.hasOwn(seen.at(-1).body, 'max_tokens'), false)
    await f.api('/api/compose', { family: 'anima', brief: 'A reader.', reasoningEffort: 'low', verifyAnchors: false })
    assert.equal(f.state.requests.at(-1).model, 'test-model')
    assert.equal(f.state.requests.at(-1).reasoning_effort, 'low')

    await f.api('/api/vlm/settings', { reasoningEffort: 'auto' })
    await f.api('/api/reverse', reverse)
    assert.equal(Object.hasOwn(seen.at(-1).body, 'reasoning_effort'), false)
    await f.api('/api/reverse', { ...reverse, vlmModel: 'vision-override', vlmReasoningEffort: 'medium' })
    assert.equal(seen.at(-1).body.model, 'vision-override')
    assert.equal(seen.at(-1).body.reasoning_effort, 'medium')
    const calls = seen.length
    assert.equal((await f.api('/api/reverse', { ...reverse, vlmReasoningEffort: 'invalid' })).status, 400)
    assert.equal((await f.api('/api/vlm/settings', { reasoningEffort: 'invalid', apiKey: '' })).status, 400)
    assert.equal((await f.api('/api/vlm/settings', { useTextService: 'false' })).status, 400)
    assert.equal(seen.length, calls)
    assert.equal((await f.api('/api/vlm/settings')).body.hasApiKey, true)

    unavailable = true
    const probe = await f.api('/api/probe', {})
    assert.equal(probe.body.llm.ok, true)
    assert.equal(probe.body.vlm.ok, false)
    assert.equal(probe.body.ok, false)
    const textCalls = f.state.chatCalls
    assert.equal((await f.api('/api/reverse', reverse)).status, 502)
    assert.equal(f.state.chatCalls, textCalls)
    const fallback = await f.api('/api/reverse', { ...reverse, engine: 'auto' })
    assert.equal(fallback.body.engine, 'wd14')
    assert.equal(fallback.body.llmUsed, true)
    assert.equal(f.state.requests.at(-1).model, 'text-override')
    assert.equal(f.state.requests.at(-1).reasoning_effort, 'low')
    unavailable = false
    await f.api('/api/vlm/settings', { apiKey: '' })
    assert.equal(seen.at(-1).authenticated, false)
    assert.equal((await f.api('/api/vlm/settings')).body.hasApiKey, false)
    assert.equal((await f.api('/api/settings')).body.hasApiKey, true)
    await f.api('/api/vlm/settings', { useTextService: true, defaultModel: '', reasoningEffort: 'medium' })
    await f.api('/api/reverse', reverse)
    assert.equal(f.state.requests.at(-1).model, 'test-model')
    assert.equal(f.state.requests.at(-1).reasoning_effort, 'medium')
    assert.ok(seen.every(request => !request.textKey))
  } finally {
    vision.closeAllConnections()
    await new Promise(resolve => vision.close(resolve))
    await f.close()
  }
})

test('a self-signed VLM gateway works only after the TLS mode is saved', async () => {
  const f = await fixture()
  const cert = readFileSync(new URL('./test-fixtures/tls/cert.pem', import.meta.url))
  const key = readFileSync(new URL('./test-fixtures/tls/key.pem', import.meta.url))
  let gatewayHits = 0
  const gateway = createHttpsServer({ cert, key }, async (req, res) => {
    gatewayHits++
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    res.setHeader('Content-Type', 'application/json')
    if (req.url.endsWith('/models')) return res.end('{"data":[{"id":"vision-model"}]}')
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify({ positive: good }) } }] }))
  })
  try {
    const port = await listen(gateway)
    const baseURL = `https://127.0.0.1:${port}/v1`

    // 1) 严格校验：保存时探测就失败，错误必须点明自签证书而不是 fetch failed
    const strict = await f.api('/api/vlm/settings', { useTextService: false, baseURL, apiKey: 'FAKE_VLM_KEY',
      defaultModel: 'vision-model', models: ['vision-model'] })
    assert.equal(strict.status, 200)
    assert.equal(strict.body.settings.tlsMode, 'verify')
    assert.equal(strict.body.probe.ok, false)
    assert.match(strict.body.probe.error, /DEPTH_ZERO_SELF_SIGNED_CERT|self-signed|自签/)
    assert.equal(gatewayHits, 0, '证书被拒时请求不应到达业务处理')

    const blocked = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test' })
    assert.equal(blocked.status, 502)
    assert.match(blocked.body.error, /自签|self-signed|DEPTH_ZERO_SELF_SIGNED_CERT/)
    assert.doesNotMatch(blocked.body.error, /^VLM 反推失败（当前配置不允许降级）：VLM 调用失败（fetch failed）$/)

    // 2) 改为允许自签：探测与反推都应成功
    const relaxed = await f.api('/api/vlm/settings', { tlsMode: 'allowSelfSigned' })
    assert.equal(relaxed.status, 200)
    assert.equal(relaxed.body.settings.tlsMode, 'allowSelfSigned')
    assert.equal(relaxed.body.probe.ok, true)
    assert.equal(relaxed.body.probe.tlsMode, 'allowSelfSigned')

    const ok = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test' })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.engine, 'vlm')

    // 3) 非法档位必须被拒，且不改变已保存的值
    assert.equal((await f.api('/api/vlm/settings', { tlsMode: 'off' })).status, 400)
    assert.equal((await f.api('/api/vlm/settings')).body.tlsMode, 'allowSelfSigned')

    // 4) 改回严格后立即失效，说明策略是每次请求实时生效的
    await f.api('/api/vlm/settings', { tlsMode: 'verify' })
    const again = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test' })
    assert.equal(again.status, 502)
  } finally {
    gateway.closeAllConnections?.()
    await new Promise((r) => gateway.close(r))
    await f.close()
  }
})

test('the text gateway honors its own TLS mode without touching the VLM setting', async () => {
  // 文本网关自己就是自签的：严格档下连保存都探测失败，放宽后生成正常。
  const f = await fixture(true, false, { selfSigned: true })
  try {
    const strict = await f.api('/api/settings', { tlsMode: 'verify' })
    assert.equal(strict.status, 200)
    assert.equal(strict.body.settings.tlsMode, 'verify')
    assert.equal(strict.body.probe.ok, false)
    assert.match(strict.body.probe.error, /自签|self-signed|DEPTH_ZERO_SELF_SIGNED_CERT/)
    // 探测失败期间模型请求根本到不了网关
    assert.equal(f.state.modelTraffic.length, 0)

    const blocked = await f.api('/api/compose', { family: 'anima', brief: 'A cup.', verifyAnchors: false })
    assert.equal(blocked.status >= 500, true)
    assert.equal(f.state.chatCalls, 0)

    const relaxed = await f.api('/api/settings', { tlsMode: 'allowSelfSigned' })
    assert.equal(relaxed.status, 200)
    assert.equal(relaxed.body.settings.tlsMode, 'allowSelfSigned')
    assert.equal(relaxed.body.probe.ok, true)
    assert.equal(relaxed.body.probe.tlsMode, 'allowSelfSigned')

    const ok = await f.api('/api/compose', { family: 'anima', brief: 'A cup.', verifyAnchors: false })
    assert.equal(ok.status, 200)
    assert.equal(f.state.chatCalls, 1)

    // 文本侧放宽不能顺带放宽 VLM：VLM 默认仍是严格校验
    assert.equal((await f.api('/api/vlm/settings')).body.tlsMode, 'verify')

    // 非法档位拒绝，已保存值不变
    assert.equal((await f.api('/api/settings', { tlsMode: 'off' })).status, 400)
    assert.equal((await f.api('/api/settings')).body.tlsMode, 'allowSelfSigned')
  } finally { await f.close() }
})

test('VLM timeout is configurable per install and applied to image calls', async () => {
  const f = await fixture()
  try {
    const initial = await f.api('/api/vlm/settings')
    assert.equal(initial.body.timeoutSeconds, 5)
    assert.equal((await f.api('/api/vlm/settings', { timeoutSeconds: 29 })).status, 400)
    assert.equal((await f.api('/api/vlm/settings', { timeoutSeconds: 601 })).status, 400)
    assert.equal((await f.api('/api/vlm/settings', { timeoutSeconds: 'abc' })).status, 400)
    assert.equal((await f.api('/api/vlm/settings')).body.timeoutSeconds, 5)

    const saved = await f.api('/api/vlm/settings', { useTextService: true, defaultModel: 'test-model', reasoningEffort: 'low', timeoutSeconds: 45 })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.settings.timeoutSeconds, 45)
    assert.equal((await f.api('/api/vlm/settings')).body.timeoutSeconds, 45)

    f.state.replies.push({ positive: good })
    assert.equal((await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'iVBORw0KGgo-test' })).status, 200)
    assert.equal((await f.api('/api/compose', { mode: 'iterate', family: 'anima', positive: good, feedback: 'Cooler light.',
      imageAssist: true, imageRole: 'reference', imageB64: 'iVBORw0KGgo-test' })).status, 200)
    const { readdirSync } = await import('node:fs')
    const rows = readdirSync(f.logDir).flatMap(name => readFileSync(join(f.logDir, name), 'utf8').trim().split('\n').map(JSON.parse))
      .filter(row => row.event === 'model_call' && row.input === 'image')
    assert.equal(rows.length, 2)
    assert.ok(rows.every(row => row.timeoutMs === 45000))
    assert.ok(rows.every(row => row.reasoningEffort === 'low'))
    assert.ok(rows.every(row => typeof row.imageBytes === 'number'))
  } finally { await f.close() }
})

// 服务端在 response.close 时写结束事件，客户端取得响应体并不保证该事件已写完。
async function waitForFinishedLog(dir, requestId) {
  assert.ok(requestId, 'missing request ID')
  const { readdirSync } = await import('node:fs')
  const deadline = performance.now() + 2000
  do {
    const rows = readdirSync(dir).flatMap(name => {
      const data = readFileSync(join(dir, name), 'utf8')
      return data.slice(0, data.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(JSON.parse)
    })
    const finished = rows.find(row => row.requestId === requestId && row.event === 'request_finished')
    if (finished) return { rows, finished }
    await new Promise(resolve => setTimeout(resolve, 10))
  } while (performance.now() < deadline)
  assert.fail(`request_finished missing after 2s: ${requestId}`)
}

test('image telemetry records engine, byte size and dimensions without logging image content', async () => {
  const f = await fixture()
  const imageB64 = png(1344, 896)
  try {
    f.state.replies.push({ positive: good })
    const vlm = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64, imageMeta: { imageResized: true } })
    assert.equal(vlm.status, 200)
    const { rows, finished } = await waitForFinishedLog(f.logDir, vlm.requestId)
    assert.equal(finished.engine, 'vlm')
    assert.equal(finished.imageWidth, 1344)
    assert.equal(finished.imageHeight, 896)
    assert.equal(finished.imageBytes, Math.floor(imageB64.length * 3 / 4))
    const call = rows.filter(row => row.requestId === vlm.requestId && row.event === 'model_call').at(-1)
    assert.equal(call.input, 'image')
    assert.equal(call.imageWidth, 1344)
    assert.equal(call.imageHeight, 896)
    assert.equal(call.imageResized, true)
    assert.equal(rows.some(row => JSON.stringify(row).includes(imageB64.slice(0, 32))), false)
    const wd14 = await f.api('/api/reverse', { family: 'anima', engine: 'wd14', organize: false, imageB64 })
    assert.equal(wd14.status, 200)
    const { finished: wd14Row } = await waitForFinishedLog(f.logDir, wd14.requestId)
    assert.equal(wd14Row.engine, 'wd14')
    assert.equal(wd14Row.imageWidth, 1344)
  } finally { await f.close() }
})

test('bbox reverse retains original dimensions for lossy VP8 WebP input', async () => {
  const f = await fixture()
  const imageB64 = lossyWebp(864, 1536)
  const imageMeta = (await import('./image-meta.js')).imageMetadata(imageB64)
  assert.equal(imageMeta.imageWidth, 864)
  assert.equal(imageMeta.imageHeight, 1536)
  const draft = { bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A library.' }, items: [{ label: 'object', caption: 'A book.', bbox: [0, 0, 864, 1536] }] }
  try {
    f.state.replies.push({ positive: draft, params: {}, notes: [] })
    const result = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64, bboxStyle: true })
    assert.equal(result.status, 200)
    assert.equal(result.body.params.size, '864x1536')
    assert.deepEqual(JSON.parse(result.body.positive).items[0].bbox, [-768, -432, 768, 432])
  } finally { await f.close() }
})

test('a task crossing Shanghai midnight writes each event to its own day', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-log-days-'))
  try {
    let clock = new Date('2026-11-26T15:59:59.999Z')
    const res = Object.assign(new EventEmitter(), { setHeader() {}, writableFinished: true, statusCode: 200 })
    taskDiagnostics(dir, () => clock)({ method: 'POST', path: '/compose', body: {} }, res, () => {
      clock = new Date('2026-11-26T16:00:00.001Z')
      res.emit('close')
    })
    const row = day => JSON.parse(readFileSync(join(dir, day + '.jsonl'), 'utf8'))
    assert.equal(row('2026-11-26').event, 'request_started')
    assert.equal(row('2026-11-27').event, 'request_finished')
    assert.equal(row('2026-11-26').requestId, row('2026-11-27').requestId)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('failed model calls share the UI request ID without recording arbitrary request or upstream text', async () => {
  const f = await fixture()
  try {
    f.state.replies.push({ httpStatus: 429, error: 'private-upstream-marker' })
    const r = await f.api('/api/compose', { family: 'generic', brief: 'private-scene-marker' })
    assert.equal(r.body.requestId, r.requestId)
    assert.match(r.requestId, /^[\da-f-]{36}$/)
    const log = await waitForFinishedLog(f.logDir, r.requestId)
    const rows = log.rows.filter(row => row.requestId === r.requestId)
    assert.deepEqual(rows.map(row => row.event), ['request_started', 'model_call', 'request_finished'])
    assert.equal(rows[1].status, 429)
    assert.equal(rows[2].error, 'gateway_http')
    assert.doesNotMatch(JSON.stringify(rows), /private-|FAKE_TEST_KEY/)
  } finally { await f.close() }
})

test('thinking effort reaches all model calls without attaching an output limit', async () => {
  const f = await fixture()
  try {
    const compose = { family: 'anima', brief: 'a woman reads by the window', verifyAnchors: false }
    await f.api('/api/compose', compose)
    assert.ok(f.state.requests.length)
    assert.ok(f.state.requests.every(r => !Object.hasOwn(r, 'reasoning_effort')))
    assert.ok(f.state.requests.every(r => !Object.hasOwn(r, 'max_tokens')))
    f.state.requests.length = 0
    f.state.replies.push({ positive: 'solo' }, { positive: good })
    assert.equal((await f.api('/api/compose', { ...compose, reasoningEffort: 'high' })).status, 200)
    assert.equal(f.state.requests.length, 2)
    assert.ok(f.state.requests.every(r => r.reasoning_effort === 'high'))
    assert.ok(f.state.requests.every(r => !Object.hasOwn(r, 'max_tokens')))
    f.state.replies.push({ choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'private-reasoning-marker' } }],
      usage: { completion_tokens: 5000 } })
    const exhausted = await f.api('/api/compose', { family: 'noob2', mode: 'iterate', positive: 'A cup.', feedback: 'Add light.', reasoningEffort: 'high' })
    assert.equal(exhausted.status, 502)
    assert.equal(exhausted.body.code, 'REASONING_BUDGET_EXHAUSTED')
    assert.match(exhausted.body.error, /上游服务的输出上限/)
    assert.doesNotMatch(exhausted.body.error, /5000|undefined/)
    const { readdirSync } = await import('node:fs')
    const logs = readdirSync(f.logDir).map(name => readFileSync(join(f.logDir, name), 'utf8')).join('\n')
    assert.match(logs, /"outcome":"reasoning_budget_exhausted"/)
    assert.doesNotMatch(logs + JSON.stringify(exhausted.body), /private-reasoning-marker/)
    await f.api('/api/compose', { ...compose, model: 'another-model', reasoningEffort: 'high' })
    assert.equal(Object.hasOwn(f.state.requests.at(-1), 'max_tokens'), false)
    assert.equal((await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test', vlmReasoningEffort: 'low' })).status, 200)
    assert.equal(f.state.requests.at(-1).reasoning_effort, 'low')
    assert.equal(Object.hasOwn(f.state.requests.at(-1), 'max_tokens'), false)
    const calls = f.state.chatCalls
    assert.equal((await f.api('/api/compose', { ...compose, reasoningEffort: 'invalid' })).status, 400)
    assert.equal(f.state.chatCalls, calls)
    f.state.replies.push({ httpStatus: 400, error: 'unsupported reasoning_effort for model' })
    const unsupported = await f.api('/api/compose', { ...compose, reasoningEffort: 'medium' })
    assert.equal(unsupported.status, 400)
    assert.match(unsupported.body.error, /模型默认/)
    f.state.replies.push({ httpStatus: 422, error: 'invalid reasoning_effort' })
    const reverse = await f.api('/api/reverse', { family: 'anima', imageB64: 'test', vlmReasoningEffort: 'medium' })
    assert.equal(reverse.status, 400)
    assert.equal(reverse.body.code, 'UNSUPPORTED_REASONING_EFFORT')
    assert.equal(f.state.wdCalls, 0)
  } finally { await f.close() }
})

test('cabinet entries persist and ordered prefixes coexist with blended directions, repairs and Layout', async () => {
  const f = await fixture()
  try {
    const write = async body => (await f.api('/api/cabinet', body)).body
    const add = async (name, mode, text) => (await write({ action: 'create', name, mode, text })).items.at(-1)
    const ink = await add('Ink', 'blend', 'Use sparing ink washes')
    const first = await add('Trigger', 'prefix', '@tnari_style')
    const second = await add('Stock', 'prefix', '(grain:1.2)')
    const cabinetIds = [second.id, ink.id, first.id]
    const edited = (await write({ ...ink, action: 'update', text: 'Use pale ink washes' })).items[0]
    assert.equal((await f.api('/api/cabinet', { ...ink, action: 'delete' })).status, 409)
    assert.equal(JSON.parse(readFileSync(join(f.logDir, '..', 'prompt-cabinet.json')))[0].text, edited.text)
    assert.equal((await f.api('/api/cabinet')).body.items.length, 3)
    f.state.replies.push({ positive: 'solo' }, { positive: good })
    const gen = await f.api('/api/compose', { family: 'anima', brief: 'A reader', cabinetIds, verifyAnchors: false })
    assert.equal(gen.status, 200)
    assert.ok(gen.body.positive.startsWith('(grain:1.2), @tnari_style, '))
    assert.equal(f.state.requests.length, 2)
    for (const req of f.state.requests) {
      const user = req.messages.at(-1).content
      assert.ok(user.includes(edited.text))
      assert.ok(!user.includes(first.text) && !user.includes(second.text))
    }
    const draft = { width: 512, height: 512, bbox_coord_space: 'abs', bbox_format: 'xyxy', summary: { caption: 'A cup.' },
      items: [{ label: 'object', caption: 'A cup.', bbox: [0, 0, 128, 256] }] }
    f.state.replies.push({ positive: JSON.stringify(draft) })
    const refine = await f.api('/api/compose', { mode: 'refine', family: 'moss', source: 'Keep the Layout of the cup.', cabinetIds })
    assert.equal(refine.status, 200)
    const layout = JSON.parse(refine.body.positive)
    assert.equal(layout.summary.caption, '(grain:1.2), @tnari_style, A cup.')
    assert.deepEqual(layout.items[0].bbox, [-256, -256, 0, -128])
    const selection = [{ id: second.id, mode: 'blend' }, { id: ink.id, mode: 'prefix' }]
    const compose = { family: 'anima', brief: 'A reader', cabinetSelection: selection, verifyAnchors: false }
    const switched = await f.api('/api/compose', compose)
    assert.equal(switched.status, 200)
    assert.ok(switched.body.positive.startsWith(edited.text + ', '))
    assert.ok(f.state.requests.at(-1).messages.at(-1).content.includes(second.text))
    const after = (await f.api('/api/cabinet')).body.items
    assert.deepEqual(after, [edited, first, second])
    // 永久排序：合法重排、重复/缺失校验
    const reordered = await write({ action: 'reorder', ids: [second.id, edited.id, first.id] })
    assert.deepEqual(reordered.items.map(item => item.id), [second.id, edited.id, first.id])
    assert.deepEqual(JSON.parse(readFileSync(join(f.logDir, '..', 'prompt-cabinet.json'))).map(item => item.id), [second.id, edited.id, first.id])
    assert.equal((await f.api('/api/cabinet', { action: 'reorder', ids: [second.id, second.id, first.id] })).status, 400)
    assert.equal((await f.api('/api/cabinet', { action: 'reorder', ids: [second.id, first.id] })).status, 409)
    assert.equal((await f.api('/api/cabinet', { action: 'reorder', ids: [second.id, first.id, 'unknown'] })).status, 409)
    assert.equal((await f.api('/api/cabinet', { action: 'reorder', ids: 'bad' })).status, 400)
    // 恢复原顺序以继续后续断言
    await write({ action: 'reorder', ids: [edited.id, first.id, second.id] })
    const renamed = await write({ action: 'update', id: second.id, version: second.version, name: 'Grain', text: second.text })
    assert.equal(renamed.items[2].mode, 'prefix')
    const calls = f.state.chatCalls
    for (const invalid of [[...selection, selection[0]], [{ id: first.id, mode: 'invalid' }], [null]]) {
      assert.equal((await f.api('/api/compose', { ...compose, cabinetSelection: invalid })).status, 400)
    }
    assert.equal(f.state.chatCalls, calls)
    assert.equal((await write({ ...edited, action: 'delete' })).items.length, 2)
    const before = f.state.chatCalls
    assert.equal((await f.api('/api/compose', { family: 'anima', brief: 'A reader', cabinetIds })).status, 400)
    assert.equal(f.state.chatCalls, before)
  } finally { await f.close() }
})

const bboxDraft = {
  width: 864, height: 1536, bbox_coord_space: 'abs', bbox_format: 'xyxy',
  summary: { caption: 'A watercolor poster for a winter market.', canvas: 'single' },
  items: [
    { label: 'object', caption: 'Blue sky and a snowy square.', bbox: [0, 0, 864, 1536] },
    { label: 'text', caption: 'A short title.', text: '冬日集市', bbox: [32, 80, 832, 240] },
  ],
}

function assertBboxReply(res) {
  assert.equal(res.status, 200)
  assert.equal(res.body.bboxStyle, true)
  assert.equal(res.body.validation.valid, true)
  assert.equal(res.body.params.size, '864x1536')
  assert.equal(res.body.quality.budget, null)
  const result = JSON.parse(res.body.positive)
  assert.equal(JSON.stringify(result), res.body.positive)
  assert.deepEqual(Object.keys(result), ['summary', 'items', 'bbox_coord_space', 'bbox_format'])
  assert.equal(result.bbox_coord_space, 'abs_centralized')
  assert.equal(result.bbox_format, 'yxyx')
  assert.equal(result.summary.canvas, 'single')
  assert.deepEqual(result.items.map(it => it.bbox), [[-768, -432, 768, 432], [-688, -400, -528, 400]])
  assert.equal(result.items[1].text, '冬日集市')
  return result
}

test('MOSS generation enforces the selected JSON format including repairs, plain and cabinet paths', async () => {
  const f = await fixture()
  try {
    const api = body => f.api('/api/compose', { family: 'moss', brief: 'A watercolor poster, canvas 864x1536.', verifyAnchors: false, ...body })
    const prefix = (await f.api('/api/cabinet', { action: 'create', name: 'Ink', mode: 'prefix', text: '@INK_STYLE' })).body.items[0]
    const opts = { mode: 'gen', bboxStyle: true, cabinetSelection: [{ id: prefix.id, mode: 'prefix' }] }
    f.state.replies.push({ positive: bboxDraft })
    const styled = await api(opts)
    const result = assertBboxReply(styled)
    assert.equal(result.summary.caption, '@INK_STYLE, ' + bboxDraft.summary.caption)
    assert.equal(styled.body.validation.retried, false)
    const messages = f.state.requests.at(-1).messages
    assert.match(messages[0].content, /本次形态：MOSS bbox · Layout JSON/)
    assert.match(messages[1].content, /画布固定为 864x1536/)
    assert.doesNotMatch(messages[1].content, /区域段|千分坐标分区/)

    const prose = 'A watercolor winter market fills the cobbled square under a clear blue sky.'
    f.state.replies.push({ positive: prose }, { positive: JSON.stringify(bboxDraft) })
    const corrected = await api({ bboxStyle: true })
    const model = assertBboxReply(corrected)
    assert.equal(corrected.body.validation.retried, true)
    assert.match(f.state.requests.at(-1).messages[1].content, /必须输出包含 summary/)
    f.state.replies.push(model)
    assert.deepEqual(assertBboxReply(await api({ bboxStyle: true })), model)

    const bad = { positive: { ...bboxDraft, items: [] } }
    f.state.replies.push(bad, bad)
    const failed = await api(opts)
    assert.equal(failed.status, 502)
    assert.match(failed.body.error, /items/)
    f.state.replies.push({ positive: prose })
    const plain = await api({ mode: 'gen' })
    assert.equal(plain.status, 200)
    assert.equal(plain.body.positive, prose)
    assert.equal(plain.body.bboxStyle, false)
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /本次形态：MOSS bbox/)
    const calls = f.state.chatCalls
    for (const invalid of [{ bboxStyle: 'yes' }, { family: 'anima' }, { mode: 'refine', source: 'a cup' }, { mode: 'iterate', positive: prose, feedback: 'more blue' }]) {
      assert.equal((await api({ bboxStyle: true, ...invalid })).status, 400)
    }
    assert.equal(f.state.chatCalls, calls)
  } finally { await f.close() }
})

test('MOSS reverse uses the same bbox Layout with VLM, image-based repairs and cabinet entries', async () => {
  const f = await fixture()
  try {
    const prose = [
      'A digital illustration in a 3:4 vertical frame at eye level. The silver-haired librarian sits behind the desk while the bright window on the left forms the strongest mass. Palette: warm amber #C98F4B at 35%, deep walnut #4A3324 at 25%, cream #F2E8D5 at 15%, muted teal #3F6B66 at 12%, shadow grey #6E6A63 at 8%, pale gold #E7C873 at 5%. Light falls from the upper-left window; soft paper grain; the frame edges stay quiet.',
      'librarian, seated, round glasses, turning a page. A single silver-haired woman sits behind the desk, her right hand turning the page of an open book.',
      '[bbox:330,180,760,880] The librarian fills the right half of the frame, her left cheek catching the light;',
      '[bbox:0,0,1000,220] The vaulted ceiling and the upper arch of the window, dimmer than the desk;',
    ].join('\n\n')
    const lastText = () => f.state.requests.at(-1).messages[1].content.find((part) => part.type === 'text').text
    const imageB64 = png(864, 1536)
    const opts = { family: 'moss', engine: 'vlm', imageB64, bboxStyle: true }
    f.state.replies.push({ positive: bboxDraft, params: {}, notes: [] })
    const styled = await f.api('/api/reverse', opts)
    const model = assertBboxReply(styled)
    assert.equal(styled.body.engine, 'vlm')
    assert.match(f.state.requests.at(-1).messages[0].content, /本次形态：MOSS bbox · Layout JSON/)
    assert.match(lastText(), /画布固定为 864x1536/)
    assert.match(lastText(), /按图中实际可见的位置/)
    assert.doesNotMatch(lastText(), /区域段|0 ≤ x1 < x2 ≤ 1000/)

    f.state.replies.push({ positive: 'A silver-haired librarian in a long cream dress sits behind a wooden desk, turning the page of an open book. Warm window lighting falls across her hands and the book, with the tall walnut shelves softly blurred in the background.', params: {}, notes: [] })
    const plain = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: 'test' })
    assert.equal(plain.status, 200)
    assert.equal(plain.body.bboxStyle, false)
    assert.equal(plain.body.validation.valid, true)
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /本次形态：MOSS bbox/)
    assert.match(f.state.requests.at(-1).messages[0].content, /本次形态：MOSS 普通英文描述/)
    assert.doesNotMatch(lastText(), /【MOSS Layout 结构验收】/)
    assert.match(lastText(), /【MOSS 普通英文反推验收】/)

    const unsolicitedLayout = JSON.stringify({
      width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A silver-haired librarian behind a desk.' },
      items: [{ label: 'character', caption: 'A silver-haired librarian.', bbox: [200, 150, 760, 900] }],
    })
    const fixedProse = 'A silver-haired librarian sits behind a wooden desk in a quiet library, turning the page of an open book. Warm window light falls across her cream dress and hands while tall walnut shelves recede softly in the background.'
    f.state.replies.push({ positive: unsolicitedLayout, params: {}, notes: [] }, { positive: fixedProse, params: {}, notes: [] })
    const repairedFromLayout = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: 'test' })
    assert.equal(repairedFromLayout.status, 200)
    assert.equal(repairedFromLayout.body.bboxStyle, false)
    assert.equal(repairedFromLayout.body.validation.retried, true)
    assert.equal(repairedFromLayout.body.validation.valid, true)
    assert.equal(repairedFromLayout.body.positive, fixedProse)

    f.state.replies.push({ positive: prose, params: {}, notes: [] }, { positive: fixedProse, params: {}, notes: [] })
    const repairedFromBbox = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: 'test' })
    assert.equal(repairedFromBbox.status, 200)
    assert.equal(repairedFromBbox.body.validation.retried, true)
    assert.equal(repairedFromBbox.body.validation.valid, true)
    assert.equal(repairedFromBbox.body.positive, fixedProse)

    f.state.replies.push({ positive: good, params: {}, notes: [] })
    const anima = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test', bboxStyle: true })
    assert.equal(anima.status, 200)
    assert.equal(anima.body.bboxStyle, false)

    const before = f.state.chatCalls
    assert.equal((await f.api('/api/reverse', { family: 'moss', engine: 'wd14', imageB64: 'test', bboxStyle: true })).status, 400)
    assert.equal((await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: 'test', bboxStyle: 'yes' })).status, 400)
    assert.equal(f.state.chatCalls, before)

    const cabinet = async (name, mode, text) => (await f.api('/api/cabinet', { action: 'create', name, mode, text })).body.items.at(-1)
    const ink = await cabinet('Ink', 'blend', 'Use sparing ink washes')
    const trigger = await cabinet('Trigger', 'prefix', 'MOSS_STYLE')
    const selection = [{ id: ink.id, mode: 'blend' }, { id: trigger.id, mode: 'prefix' }]
    f.state.replies.push(model)
    const withCabinet = await f.api('/api/reverse', { ...opts, cabinetSelection: selection })
    assert.equal(assertBboxReply(withCabinet).summary.caption, 'MOSS_STYLE, ' + bboxDraft.summary.caption)
    assert.ok(lastText().includes('Use sparing ink washes'))

    f.state.replies.push({ positive: prose }, { positive: bboxDraft })
    const repair = await f.api('/api/reverse', opts)
    assertBboxReply(repair)
    assert.equal(repair.body.validation.retried, true)
    assert.match(lastText(), /必须输出包含 summary/)
    for (const req of f.state.requests.slice(-2)) {
      assert.ok(req.messages[1].content.find(p => p.type === 'image_url').image_url.url.endsWith(imageB64))
    }
    f.state.replies.push({ positive: prose })
    assert.equal((await f.api('/api/reverse', { ...opts, organize: false })).status, 502)
    const invalid = { positive: { ...bboxDraft, width: 512 } }
    f.state.replies.push(invalid, invalid)
    assert.equal((await f.api('/api/reverse', opts)).status, 502)

    const wdBefore = f.state.wdCalls
    f.state.replies.push('I cannot view this image.')
    const failed = await f.api('/api/reverse', { ...opts, engine: 'auto' })
    assert.equal(failed.status, 502)
    assert.match(failed.body.error, /WD14 不提供坐标/)
    assert.equal(f.state.wdCalls, wdBefore)
    f.state.replies.push('I cannot view this image.', { positive: fixedProse })
    const fallback = await f.api('/api/reverse', { ...opts, engine: 'auto', bboxStyle: false })
    assert.equal(fallback.status, 200)
    assert.equal(fallback.body.engine, 'wd14')
    assert.equal(fallback.body.bboxStyle, false)
    assert.equal(f.state.wdCalls, wdBefore + 1)
  } finally { await f.close() }
})

test('MOSS generation honors layoutCanvas targets and rejects invalid canvas payloads', async () => {
  const f = await fixture()
  try {
    const compose = body => f.api('/api/compose', { family: 'moss', brief: 'A watercolor poster, canvas 864x1536.', verifyAnchors: false, ...body })
    const reverse = body => f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: png(864, 1536), ...body })
    const lastUser = () => f.state.requests.at(-1).messages[1].content
    const lastText = () => Array.isArray(lastUser()) ? lastUser().find((part) => part.type === 'text').text : lastUser()

    // ① 显式 layoutCanvas 覆盖需求文本里的画布，系统不再列出推荐尺寸集合
    const targetDraft = {
      width: 1024, height: 1536, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A watercolor poster for a winter market.', canvas: 'single' },
      items: [
        { label: 'object', caption: 'Blue sky and a snowy square.', bbox: [0, 0, 1024, 1536] },
        { label: 'text', caption: 'A short title.', text: '冬日集市', bbox: [32, 96, 992, 288] },
      ],
    }
    f.state.replies.push({ positive: JSON.stringify(targetDraft) })
    const gen = await compose({ bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } })
    assert.equal(gen.status, 200)
    assert.equal(gen.body.bboxStyle, true)
    assert.equal(gen.body.validation.valid, true)
    assert.equal(gen.body.params.size, '1024x1536')
    assert.equal(gen.body.layout.width, 1024)
    assert.equal(gen.body.layout.height, 1536)
    const layout = JSON.parse(gen.body.positive)
    assert.equal(JSON.stringify(layout), gen.body.positive)
    assert.equal(layout.bbox_coord_space, 'abs_centralized')
    assert.equal(layout.bbox_format, 'yxyx')
    assert.deepEqual(layout.items.map(it => it.bbox), [[-768, -512, 768, 512], [-672, -480, -480, 480]])
    assert.equal(layout.items[1].text, '冬日集市')
    assert.match(lastText(), /画布固定为 1024x1536/)
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /1344x768/)

    // 无效类型 / 非 16 / 未知 fit / 不支持的 mode：400 且零模型调用
    const calls = f.state.chatCalls
    const badCanvas = [
      'bad', null, [], {}, { width: 1024 }, { height: 1024 }, { width: 1024, height: 1536, fit: 'cover' },
      { width: 1024, height: 1536, extra: 1 }, { width: 1025, height: 1536 }, { width: 0, height: 1536 },
      { width: '1024', height: 1536 }, { width: 1024, height: 1536, fit: 'contain', x: 1 },
    ]
    for (const layoutCanvas of badCanvas) {
      assert.equal((await compose({ bboxStyle: true, layoutCanvas })).status, 400, JSON.stringify(layoutCanvas))
      assert.equal((await reverse({ bboxStyle: true, layoutCanvas })).status, 400, JSON.stringify(layoutCanvas))
    }
    for (const [path, body] of [
      ['/api/compose', { family: 'moss', brief: 'A poster.', layoutCanvas: { width: 1024, height: 1536 } }],
      ['/api/reverse', { family: 'moss', engine: 'vlm', imageB64: png(864, 1536), layoutCanvas: { width: 1024, height: 1536 } }],
      ['/api/compose', { family: 'anima', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } }],
      ['/api/compose', { family: 'moss', mode: 'refine', source: 'a cup', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } }],
      ['/api/compose', { family: 'moss', mode: 'iterate', positive: good, feedback: 'more blue', bboxStyle: true, layoutCanvas: { width: 1024, height: 1536 } }],
      ['/api/reverse', { family: 'moss', engine: 'wd14', bboxStyle: true, imageB64: png(864, 1536), layoutCanvas: { width: 1024, height: 1536 } }],
    ]) assert.equal((await f.api(path, body)).status, 400, path + ' ' + JSON.stringify(body))
    assert.equal(f.state.chatCalls, calls)
  } finally { await f.close() }
})

test('MOSS reverse maps layoutCanvas source coordinates to the target for contain, stretch and recompose', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(864, 1536)
    const reverse = body => f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64, ...body })
    const lastUser = () => f.state.requests.at(-1).messages[1].content
    const lastText = () => Array.isArray(lastUser()) ? lastUser().find((part) => part.type === 'text').text : lastUser()
    const drawDraft = (width, height, box = [0, 0, width, height]) => ({
      width, height, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A winter market poster.' },
      items: [{ label: 'object', caption: 'A snowy square.', bbox: box }],
    })
    const bboxOf = res => JSON.parse(res.body.positive).items[0].bbox

    // ② 没有显式目标：优先使用 metadata 的有效原图尺寸，VLM 仍按识图画布作画
    f.state.replies.push({ positive: drawDraft(864, 1536) })
    const orig = await reverse({ bboxStyle: true, imageMeta: { originalWidth: 1728, originalHeight: 3072, imageResized: true } })
    assert.equal(orig.status, 200)
    assert.equal(orig.body.params.size, '1728x3072')
    assert.equal(orig.body.layout.width, 1728)
    assert.equal(orig.body.layout.height, 3072)
    assert.match(lastText(), /画布固定为 864x1536/)
    assert.deepEqual(bboxOf(orig), [-1536, -864, 1536, 864])

    // ③ 显式目标 1536x1536 + contain：VLM 按识图画布 864x1536 出草稿，程序 contain 居中
    const opts1536 = { bboxStyle: true, layoutCanvas: { width: 1536, height: 1536, fit: 'contain' } }
    f.state.replies.push({ positive: drawDraft(864, 1536, [0, 0, 864, 1536]) })
    const contain = await reverse(opts1536)
    assert.equal(contain.status, 200)
    assert.equal(contain.body.params.size, '1536x1536')
    assert.equal(contain.body.layout.width, 1536)
    assert.equal(contain.body.layout.height, 1536)
    assert.deepEqual(JSON.parse(contain.body.positive).items[0].bbox, [-768, -432, 768, 432])
    assert.match(lastText(), /画布固定为 864x1536/)

    // fit 省略时默认 contain
    f.state.replies.push({ positive: drawDraft(864, 1536) })
    const defaultFit = await reverse({ bboxStyle: true, layoutCanvas: { width: 1536, height: 1536 } })
    assert.equal(defaultFit.status, 200)
    assert.deepEqual(JSON.parse(defaultFit.body.positive).items[0].bbox, [-768, -432, 768, 432])
    assert.equal(defaultFit.body.params.size, '1536x1536')

    // ④ stretch：同一草稿拉伸铺满目标
    f.state.replies.push({ positive: drawDraft(864, 1536, [0, 0, 864, 1536]) })
    const stretch = await reverse({ bboxStyle: true, layoutCanvas: { width: 1536, height: 1536, fit: 'stretch' } })
    assert.equal(stretch.status, 200)
    assert.deepEqual(JSON.parse(stretch.body.positive).items[0].bbox, [-768, -768, 768, 768])
    assert.equal(stretch.body.params.size, '1536x1536')

    // ⑤ recompose：VLM 直接按目标画布出图，不出现识图画布尺寸
    f.state.replies.push({ positive: drawDraft(1536, 1536) })
    const recompose = await reverse({ bboxStyle: true, layoutCanvas: { width: 1536, height: 1536, fit: 'recompose' } })
    assert.equal(recompose.status, 200)
    assert.match(lastText(), /画布固定为 1536x1536/)
    assert.deepEqual(JSON.parse(recompose.body.positive).items[0].bbox, [-768, -768, 768, 768])

  } finally { await f.close() }
})

test('MOSS reverse rescales same-aspect drafts and rejects mismatched or unsafe layouts', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(864, 1536)
    const reverse = body => f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64, ...body })
    const lastText = () => {
      const content = f.state.requests.at(-1).messages[1].content
      return Array.isArray(content) ? content.find((part) => part.type === 'text').text : content
    }
    const drawDraft = (width, height, box = [0, 0, width, height]) => ({
      width, height, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A winter market poster.' },
      items: [{ label: 'object', caption: 'A snowy square.', bbox: box }],
    })
    const bboxOf = res => JSON.parse(res.body.positive).items[0].bbox
    const opts1536 = { bboxStyle: true, layoutCanvas: { width: 1536, height: 1536, fit: 'recompose' } }

    // 同宽高比、有明确宽高的有效草稿自动缩放
    f.state.replies.push({ positive: drawDraft(768, 768, [0, 0, 768, 768]) })
    const scaled = await reverse(opts1536)
    assert.equal(scaled.status, 200)
    assert.equal(scaled.body.params.size, '1536x1536')
    assert.equal(scaled.body.layout.width, 1536)
    assert.deepEqual(bboxOf(scaled), [-768, -768, 768, 768])

    // 异比错框不能强修：重试后仍错 → 502
    const wrongRatio = drawDraft(1024, 512, [0, 0, 1024, 512])
    f.state.replies.push({ positive: wrongRatio }, { positive: wrongRatio })
    assert.equal((await reverse(opts1536)).status, 502)

    // 缺坐标系标记不能猜着强修；重试保持同样的 canvas 约束
    const beforeRetry = f.state.chatCalls
    f.state.replies.push({ positive: { ...drawDraft(1536, 1536), bbox_coord_space: undefined } }, { positive: drawDraft(1536, 1536) })
    const retried = await reverse(opts1536)
    assert.equal(retried.status, 200)
    assert.equal(f.state.chatCalls, beforeRetry + 2)
    assert.equal(retried.body.validation.retried, true)
    assert.match(lastText(), /画布固定为 1536x1536/)
    assert.deepEqual(bboxOf(retried), [-768, -768, 768, 768])

    // 越界框重试仍越界 → 502
    const outOfBounds = drawDraft(1536, 1536, [0, 0, 1700, 1536])
    f.state.replies.push({ positive: outOfBounds }, { positive: outOfBounds })
    assert.equal((await reverse(opts1536)).status, 502)

    // 普通路径隔离：带 imageMeta 但未启用 bbox 不进入 canvas 逻辑
    f.state.replies.push({ positive: 'A silver-haired librarian sits behind a wooden desk in a quiet library, turning the page of an open book. Warm window light falls across her cream dress and hands while tall walnut shelves recede softly in the background.' })
    const plain = await reverse({ imageMeta: { originalWidth: 1728, originalHeight: 3072, imageResized: true } })
    assert.equal(plain.status, 200)
    assert.equal(plain.body.bboxStyle, false)
    assert.equal(plain.body.layout, undefined)

    // 未提供 canvas 参数时，文本中的显式画布尺寸仍生效
    f.state.replies.push({ positive: JSON.stringify(bboxDraft) })
    const legacy = await f.api('/api/compose', { family: 'moss', brief: 'A watercolor poster, canvas 864x1536.', verifyAnchors: false, bboxStyle: true })
    assert.equal(legacy.status, 200)
    assert.equal(legacy.body.params.size, '864x1536')
    assert.match(lastText(), /画布固定为 864x1536/)
  } finally { await f.close() }
})

test('art direction follows the selected mode across the default families', () => {
  for (const family of Object.values(rules.families)) {
    for (const mode of ['gen', 'refine']) {
      assert.match(buildUser({ familyKind: family.kind }, mode), /第一眼要看见/)
      assert.match(buildUser({ familyKind: family.kind }, mode), /单色、漫射光、平涂/)
    }
    assert.equal(styleFor(family, 'iterate'), null)
    assert.match(buildUser({ familyKind: family.kind }, 'iterate'), /仅在反馈要求的范围内/)
    assert.match(buildUser({ familyKind: family.kind }, 'reverse'), /忠实反推/)
    assert.doesNotMatch(buildSystem(family, 'iterate', rules), /【本次风格档：艺术增强/)
  }
})

test('covering instructions reach format and length repairs while preserving the supplied scene', async () => {
  const f = await fixture()
  try {
    const tags = 'adult woman, solo, white stockings, watercolor'
    const relation = 'Thin translucent white stockings fully cover her toes, their softened contours visible through the continuous fabric.'
    const compact = tags + '\n' + relation + ' She sits beside a sign reading "TOES_ON_FABRIC" in soft window light.'
    const expanded = tags + '\n' + relation + ' She sits beside a sign reading "TOES_ON_FABRIC" in ' + 'soft '.repeat(250) + 'window light.'
    const feedback = 'Clarify the fabric covering her toes. Keep the color, pose, medium and sign text.'
    f.state.replies.push({ positive: tags }, { positive: expanded }, { positive: compact })
    const result = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: compact, feedback, verifyAnchors: false })
    assert.equal(result.status, 200)
    assert.equal(result.body.positive, compact)
    assert.equal(result.body.negative, '')
    assert.equal(result.body.validation.valid, true)
    assert.equal(result.body.quality.valid, true)
    assert.equal(result.body.quality.repairAttempts, 2)
    assert.equal(f.state.requests.length, 3)
    for (const request of f.state.requests) {
      const user = request.messages[1].content
      assert.match(user, /【覆盖、透光与可见形态】/)
      assert.match(user, /精简时保留覆盖范围、内外层次与可见程度/)
      assert.match(user, /交叉核对标签和正文的覆盖范围、露出区域与透光描述一致/)
      assert.ok(user.includes(compact))
      assert.ok(user.includes(feedback))
    }
    assert.match(f.state.requests[1].messages[1].content, /待修正候选/)
    assert.match(f.state.requests[2].messages[1].content, /完整重组验收/)
  } finally { await f.close() }
})

test('material descriptions, native weights and image text survive API output normalization', async () => {
  const f = await fixture()
  try {
    const cases = [
      ['noobai', 'adult woman, solo, stockings'],
      ['generic', 'adult woman, solo, red stockings, fishnet stockings, toes'],
      ['anima', 'adult woman, solo, white stockings\nOpaque white stockings cover her feet and carry a printed toe motif on the fabric. She sits beside a sign reading "KEEP_TOES".'],
      ['nibbles', 'An illustration by [@artist1::1.5]. [Sheer blue stockings cover her toes::1.3], their contours visible through the fabric beside a sign reading "TOES_ON_FABRIC".'],
      ['krea2', 'A red flower is visible through a clear glass vase on a wooden table. Soft light reflects from the curved glass surface.'],
      ['moss', 'An opaque stone wall intentionally reveals a luminous hand inside it in a surreal painting. A red curtain hangs beside the wall.'],
      ['krea2', 'A ceramic cup rests on a wooden table in soft window light.'],
    ]
    for (const [family, positive] of cases) {
      const before = f.state.requests.length
      f.state.replies.push({ positive })
      const result = await f.api('/api/compose', { family, mode: 'refine', source: positive, verifyAnchors: false })
      assert.equal(result.status, 200, family)
      assert.equal(result.body.validation.valid, true, family)
      assert.equal(result.body.positive, positive, family)
      assert.equal(f.state.requests.length - before, 1, family)
      const user = f.state.requests.at(-1).messages[1].content
      assert.ok(user.includes(positive), family)
      assert.match(user, /【覆盖、透光与可见形态】/)
    }
    const result = await f.api('/api/reverse', { family: 'anima', engine: 'wd14', organize: true, imageB64: 'test' })
    assert.equal(result.status, 200)
    assert.equal(result.body.llmUsed, true)
    const user = f.state.requests.at(-1).messages[1].content
    assert.match(user, /【覆盖、透光与可见形态】/)
    assert.match(user, /反推的覆盖关系仅依据图像中可辨认的信息或已有反推结果/)
  } finally { await f.close() }
})

test('Nibbles prompt workflows', async (t) => {
  const f = await fixture()
  try {
    await t.test('Nibbles local assembly and native/SD import work without an LLM', async () => {
      const before = f.state.chatCalls
      const api = (path, payload) => f.api('/api/nibbles/' + path, payload)
      const input = { brief: '少女站在窗边，牌上写着「BLUE_SKY」。', artists: '@a_b, c', year: '2025',
        size: '896x1536', quality: 'good quality', complexity: 'low visual complexity', boxes: '[bbox:0,0,500,1000] 左侧人物;' }
      const assembled = await api('assemble', input)
      assert.equal(assembled.status, 200)
      assert.match(assembled.body.positive, /@a b 和 @c.*2025.*动漫插画，良好画质，低视觉复杂度/)
      assert.match(assembled.body.positive, /「BLUE_SKY」/)
      assert.equal(assembled.body.params.size, '896x1536')
      assert.equal(assembled.body.length.targetMax, 300)
      const longBrief = '白瓷杯'.repeat(140)
      const longAssembly = await api('assemble', { brief: longBrief })
      assert.ok(longAssembly.body.positive.includes(longBrief))
      assert.equal(longAssembly.body.length.over, true)
      assert.match(longAssembly.body.notes.join(' '), /380 token 告警线/)
      assert.match((await api('assemble', { brief: '窓辺に猫が座っている。', medium: 'photo' })).body.positive, /^写真。/)
      assert.equal((await api('assemble', { ...input, boxes: '[bbox:10,10,1001,500] 人物;' })).status, 400)
      assert.equal((await api('assemble', { ...input, boxes: '[bbox:10,500,60,400] 人物;' })).status, 400)
      const japanese = { brief: '駅の看板に「最低画質、視覚的複雑度が低い」と書かれている。', language: '日本語',
        quality: 'best quality', complexity: 'high visual complexity' }
      assert.equal((await api('assemble', japanese)).status, 200)
      for (const extra of ['低画質。', 'low quality.', '視覚的複雑度が低い。', '低视觉复杂度。']) {
        assert.equal((await api('assemble', { ...japanese, brief: japanese.brief + extra })).status, 400, extra)
      }
      const weightedBrief = 'a [young girl:: 1.3] with blue dress and a sign "[KEEP_ME::2]"'
      const weightedBox = '[bbox:0,0,500,1000] [blue dress, gold trim::0.8];'
      const weighted = await api('assemble', { brief: weightedBrief, boxes: weightedBox, artists: '[@artist_one::1.5], [@artist2::0.8]' })
      assert.equal(weighted.status, 200)
      assert.equal(weighted.body.positive, ['An anime illustration by [@artist_one::1.5] and [@artist2::0.8].', weightedBrief, weightedBox].join('\n\n'))
      const source = '1.50::artist:yoneyama_mai::, {{from_side}}, -0.80::blurry::, 2::blue_hair,white_shirt::, sign "BLUE_SKY, ST_2"'
      const native = await api('convert', { source })
      assert.equal(native.body.positive, 'anime illustration, [@yoneyama mai::1.5], from side, [blue hair, white shirt::2], sign "BLUE_SKY, ST_2"')
      assert.equal(native.body.negative, '')
      const mixed = 'a girl drawn by [@artist_one::1.5] and [@artist2::0.8] holding a [sign, reading "KEEP_[A::2]":: 1.30]'
      const pasted = await api('convert', { source: mixed + ', .80::window_light::' })
      assert.equal(pasted.body.positive, 'anime illustration, ' + mixed + ', [window light::0.8]')
      const grouped = await api('convert', { source: '{artist:ao_ki, [blue_umbrella, rain]}, {-1::[fog, haze]::}, sign "KEEP_[A,B]"' })
      assert.equal(grouped.body.positive, 'anime illustration, @ao ki, blue umbrella, rain, sign "KEEP_[A,B]"')
      assert.equal(grouped.body.negative, '')
      const sd = await api('convert', { source, profile: 'sd' })
      assert.equal(sd.body.positive, 'anime illustration, best quality, (@yoneyama mai:1.5), ((from side)), (blue hair,white shirt:2), sign "BLUE_SKY, ST_2"')
      assert.equal(sd.body.negative, '')
      assert.equal((await api('convert', { source: 'low quality, best quality' })).status, 400)
      assert.equal((await api('convert', { source: '' })).status, 400)
      assert.equal((await api('convert', { source, profile: 'unknown' })).status, 400)
      assert.equal(f.state.chatCalls, before)
    })
    await t.test('Nibbles and Noob2 carry native weights through compose and reverse', async () => {
      const candidate = 'An anime illustration by [@artist_one::1.5] and @ao_ki in 2025, rated as best quality.\n\n窓辺に[青い花瓶:: 1.3]がある。「BLUE_SKY」\n\n[bbox:0,100,600,800] 桌上的蓝色花瓶;'
      const response = { positive: candidate, negative: 'artist:other_name, (blur:1.2)', params: {} }
      for (const [route, data] of [
        ['compose', { family: 'Noob2', brief: '中日英混写', verifyAnchors: false }],
        ['compose', { family: 'Nibbles', mode: 'refine', source: candidate, verifyAnchors: false }],
        ['compose', { family: 'nibbles', mode: 'iterate', positive: candidate, feedback: '保留花瓶', verifyAnchors: false }],
        ['reverse', { family: 'Nibbles', engine: 'vlm', imageB64: 'test' }],
      ]) {
        const nextRequest = f.state.requests.length
        f.state.replies.push(response)
        const result = await f.api('/api/' + route, data)
        assert.equal(result.status, 200)
        const system = f.state.requests[nextRequest].messages[0].content
        assert.ok(system.includes('[@artist1::1.5] and [@artist2::0.8]'))
        assert.ok(system.includes('[young girl:: 1.3]'))
        assert.equal(result.body.validation.valid, true)
        assert.equal(result.body.validation.retried, false)
        assert.equal(result.body.positive, candidate.replace('@ao_ki', '@ao ki'))
        assert.equal(result.body.negative, '')
        assert.equal(result.body.length.targetMax, 300)
        assert.equal(result.body.length.hardMax, data.mode === 'iterate' ? 300 : 380)
      }
    })
    await t.test('Noob2 applies the Anima budget on long drafts without importing its format', async () => {
      const long = { positive: '白瓷杯'.repeat(130) }
      const short = { positive: '动漫插画。窗边的白瓷杯，杯身印着「BLUE_SKY」。' }
      for (const mode of ['gen', 'refine', 'iterate']) {
        const before = f.state.chatCalls
        f.state.replies.push(long)
        if (mode === 'iterate') f.state.replies.push(long)
        f.state.replies.push(short)
        const r = await f.api('/api/compose', { mode, family: 'noob2', brief: short.positive, source: long.positive,
          positive: long.positive, feedback: '保留杯身文字', verifyAnchors: false })
        assert.equal(r.status, 200)
        assert.equal(r.body.positive, short.positive)
        assert.equal(r.body.quality.budget.maxTokens, 300)
        assert.equal(r.body.quality.budget.enforced, mode === 'iterate')
        assert.equal(f.state.chatCalls - before, mode === 'iterate' ? 3 : 2)
        assert.match(f.state.requests[before].messages[0].content, mode === 'iterate' ? /300 个应用估算 token/ : /180–240 个应用估算 token/)
      }
    })
  } finally { await f.close() }
})

test('API validates inputs, repairs formats, reloads rules and reports unhealthy dependencies', async (t) => {
  const f = await fixture()
  try {
    await t.test('empty refine and unknown family fail before a model call', async () => {
      assert.equal((await f.api('/api/compose', { mode: 'refine', source: '' })).status, 400)
      assert.equal((await f.api('/api/compose', { brief: 'scene', family: 'unknown' })).status, 400)
      assert.equal((await f.api('/api/compose', { brief: 'scene', family: 'constructor' })).status, 400)
      assert.equal((await f.api('/api/compose', { brief: 'scene', family: 'toString' })).status, 400)
      assert.equal((await f.api('/api/compose', { brief: 'scene', family: 'anima', composition: 'constructor' })).status, 400)
      assert.equal(f.state.chatCalls, 0)
    })
    await t.test('pure tags are repaired once into Anima tag plus prose', async () => {
      f.state.replies.push({ positive: '1girl, solo, white shirt', notes: [] }, { positive: good, notes: [] })
      const r = await f.api('/api/compose', { mode: 'gen', family: 'anima', brief: 'woman reading', verifyAnchors: false })
      assert.equal(r.body.validation.valid, true)
      assert.equal(r.body.validation.retried, true)
      assert.equal(f.state.chatCalls, 2)
    })
    await t.test('persistent malformed output fails closed instead of returning a partial candidate', async () => {
      f.state.replies.push({ positive: '1girl, solo, reading' }, { positive: '1girl, solo, reading' })
      const before = f.state.chatCalls
      const r = await f.api('/api/compose', { family: 'anima', brief: 'woman reading', verifyAnchors: false })
      assert.equal(r.status, 502)
      assert.equal(r.body.positive, undefined)
      assert.match(r.body.error, /拒绝返回残稿/)
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('rules saved through API and edited on disk affect subsequent requests', async () => {
      const next = structuredClone(rules); next.families.anima.label = 'Saved label'
      assert.equal((await f.api('/api/rules', { rules: next })).status, 200)
      next.families.anima.label = 'Edited on host'; writeFileSync(f.rulesPath, JSON.stringify(next))
      assert.equal((await f.api('/api/config')).body.families.find((x) => x.id === 'anima').label, 'Edited on host')
      const before = readFileSync(f.rulesPath, 'utf8')
      assert.equal((await f.api('/api/rules', { rules: { families: [] } })).status, 400)
      assert.equal(readFileSync(f.rulesPath, 'utf8'), before)
      assert.equal((await f.api('/api/settings')).status, 200)
    })
    await t.test('probe aggregate becomes false when WD14 is not ready', async () => {
      f.state.loaded = false
      const r = await f.api('/api/probe', {})
      assert.equal(r.body.ok, false); assert.equal(r.body.wd14.ok, false)
      assert.equal(r.body.booru.disabled, true)
    })
    await t.test('VLM-only failure never invokes WD14 or reports success', async () => {
      const before = f.state.wdCalls
      f.state.replies.push('I cannot view this image.')
      const r = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test' })
      assert.equal(r.status, 502); assert.equal(f.state.wdCalls, before)
      assert.doesNotMatch(r.body.error, /反推成功|已降级 WD14/)
    })
    await t.test('MOSS Layout from VLM is compiled too', async () => {
      f.state.replies.push({ positive: { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy', summary: { caption: 'A cup.', meta: [], canvas: 'single' }, items: [{ label: 'object', caption: 'A cup.', bbox: [0, 0, 512, 512] }] }, params: {}, notes: [] })
      const r = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', imageB64: 'test', note: '使用 Layout JSON 输出' })
      assert.equal(r.status, 200)
      assert.equal(JSON.parse(r.body.positive).bbox_coord_space, 'abs_centralized')
      assert.equal(r.body.params.size, '1024x1024')
    })
    await t.test('invented MOSS schema is repaired once before final compilation', async () => {
      const before = f.state.chatCalls
      f.state.replies.push({ positive: { type: 'layout', canvas: { width: 1024, height: 1024 }, elements: [{ type: 'object', name: 'red ceramic cup', bbox: [256, 256, 768, 768] }] } },
        { positive: { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy', summary: { caption: 'A red cup on white.' }, items: [{ label: 'object', caption: 'A red ceramic cup.', bbox: [256, 256, 768, 768] }] } })
      const r = await f.api('/api/compose', { family: 'moss', brief: 'Red cup, 1024x1024 Layout.', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.validation.retried, true)
      assert.deepEqual(JSON.parse(r.body.positive).items[0].bbox, [-256, -256, 256, 256])
      assert.equal(r.body.params.size, '1024x1024')
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('MOSS prose containing prompt introduction is repaired without changing the scene', async () => {
      const before = f.state.chatCalls
      const scene = 'An adult female painter sits on a wooden stool, supporting a palette in her left hand and holding a brush in her right hand.'
      f.state.replies.push({ positive: 'A full-body eye-level caption of an adult female painter sitting on a wooden stool.' }, { positive: scene })
      const r = await f.api('/api/compose', { family: 'moss', brief: 'Woman painting, palette in left hand, brush in right hand. Use ordinary caption.', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.validation.valid, true)
      assert.equal(r.body.validation.retried, true)
      assert.equal(r.body.positive, scene)
      assert.match(f.state.requests.at(-1).messages[1].content, /正文混入了 caption of/)
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('persistently invalid MOSS schema fails after one repair', async () => {
      const before = f.state.chatCalls
      const bad = { positive: { type: 'layout', elements: [] } }
      f.state.replies.push(bad, bad)
      const r = await f.api('/api/compose', { family: 'moss', brief: 'A cup in Layout.', verifyAnchors: false })
      assert.equal(r.status, 502)
      assert.match(r.body.error, /Layout/)
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('selected composition and hard constraints reach the real upstream request', async () => {
      const r = await f.api('/api/compose', { family: 'anima', brief: 'Woman painting, palette in left hand, brush in right hand.', composition: 'scale_contrast', hardNote: '水彩插画，双脚完整入镜，不出现第二块调色板。', verifyAnchors: false })
      assert.equal(r.status, 200)
      const request = f.state.requests.at(-1)
      assert.match(request.messages[1].content, /构图偏好「尺度反差」/)
      assert.match(request.messages[1].content, /双脚完整入镜，不出现第二块调色板/)
      assert.match(request.messages[0].content, /动作、接触与空间精度/)
    })
    await t.test('reverse and local iteration preserve existing composition instead of automatically redesigning', async () => {
      assert.equal((await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: good, feedback: 'Change daylight to sunset.', verifyAnchors: false })).status, 200)
      assert.match(f.state.requests.at(-1).messages[1].content, /未被要求改动的构图/)
      assert.doesNotMatch(f.state.requests.at(-1).messages[1].content, /构图偏好「自动艺术构图」/)
      assert.equal((await f.api('/api/reverse', { family: 'anima', engine: 'vlm', imageB64: 'test', composition: 'diagonal' })).status, 200)
      const text = f.state.requests.at(-1).messages[1].content.find((part) => part.type === 'text').text
      assert.match(text, /不根据构图偏好重排原图/)
      assert.doesNotMatch(text, /构图偏好「对角动势」/)
    })
    await t.test('an empty upstream response is reported as a model failure', async () => {
      f.state.replies.push('')
      const r = await f.api('/api/compose', { family: 'anima', brief: 'A dancer.', verifyAnchors: false })
      assert.equal(r.status, 502)
      assert.match(r.body.error, /模型返回空内容/)
    })
    await t.test('all model families apply covering guidance with legacy rules and positive-only output', async () => {
      const legacy = structuredClone(rules)
      const marker = 'negative-only-marker'
      const examples = {
        noobai: '1girl, solo, holding cup, standing, full body',
        nibbles: 'An anime illustration by @ao_ki in 2025, rated as best quality.\n\n窓辺に青い花瓶がある。「BLUE_SKY」\n\n[bbox:0,100,600,800] 桌上的蓝色花瓶;',
        anima: good,
        krea2: 'A woman with long blonde hair wears a white blouse. She grasps the handle of a cup in her right hand beside the window.',
        generic: '1girl, solo, holding cup, standing, full body',
        moss: 'A woman with long blonde hair wears a white blouse. She grasps the handle of a cup in her right hand beside the window.',
      }
      for (const family of Object.values(legacy.families)) {
        family.negative = marker
        family.rules.push('保留画内文字。负面词加入 ' + marker + '。')
      }
      writeFileSync(f.rulesPath, JSON.stringify(legacy))
      try {
        const preset = await f.api('/api/rules')
        assert.ok(preset.body.presets.every((family) => family.negative === ''))
        assert.doesNotMatch(JSON.stringify(preset.body.rules), /negative-only-marker/)
        for (const [family, positive] of Object.entries(examples)) {
          for (const mode of ['gen', 'refine', 'iterate']) {
            const before = f.state.chatCalls
            f.state.replies.push({ positive, negative: marker })
            const result = await f.api('/api/compose', { family, mode, brief: 'A woman by a window.', source: positive,
              positive, negative: marker, feedback: 'Keep the existing pose.', verifyAnchors: false })
            assert.equal(result.status, 200, family + ' ' + mode)
            assert.equal(result.body.negative, '')
            assert.doesNotMatch(JSON.stringify(result.body), /negative-only-marker/)
            assert.equal(f.state.chatCalls - before, 1, family + ' ' + mode)
            assert.doesNotMatch(JSON.stringify(f.state.requests.at(-1).messages), /negative-only-marker/)
            assert.match(f.state.requests.at(-1).messages[1].content, /【覆盖、透光与可见形态】/)
            assert.match(f.state.requests.at(-1).messages[1].content, /透过布料可见的皮肤或轮廓仍属于被包覆区域/)
          }
          f.state.replies.push({ positive, negative: marker })
          const result = await f.api('/api/reverse', { family, engine: 'vlm', imageB64: 'test' })
          assert.equal(result.status, 200, family + ' ' + (result.body.error || ''))
          assert.equal(result.body.negative, '')
          assert.doesNotMatch(JSON.stringify(result.body), /negative-only-marker/)
          const user = f.state.requests.at(-1).messages[1].content.find(part => part.type === 'text').text
          assert.match(user, /【覆盖、透光与可见形态】/)
          assert.match(user, /反推的覆盖关系仅依据图像中可辨认的信息或已有反推结果/)
        }
        const wd14 = await f.api('/api/reverse', { family: 'noobai', engine: 'wd14', organize: false, imageB64: 'test' })
        assert.equal(wd14.status, 200)
        assert.equal(wd14.body.negative, '')

        for (const fallback of ['1girl, solo, white shirt\nNegative prompt: ' + marker,
          '{"positive":"1girl, solo,\nwhite shirt","negative":"' + marker + '"BROKEN']) {
          f.state.replies.push(fallback)
          const result = await f.api('/api/compose', { family: 'generic', brief: 'A woman by a window.', verifyAnchors: false })
          assert.equal(result.status, 200)
          assert.match(result.body.positive, /white shirt/)
          assert.equal(result.body.negative, '')
          assert.doesNotMatch(JSON.stringify(result.body), /negative-only-marker/)
        }
      } finally { writeFileSync(f.rulesPath, JSON.stringify(rules)) }
    })
    await t.test('MOSS requested tags and explicit exclusions do not cause unnecessary repairs', async () => {
      const before = f.state.chatCalls
      f.state.replies.push({ positive: '1girl, solo, white dress, reading, garden', negative: 'anime' })
      const r = await f.api('/api/compose', { family: 'moss', brief: '只要英文 tag 串，不要动漫，不用 Layout。', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.quality.valid, true)
      assert.equal(r.body.quality.retried, false)
      assert.equal(f.state.chatCalls - before, 1)
    })
    await t.test('limb advisories appear as notes without triggering a repair call', async () => {
      const before = f.state.chatCalls
      const positive = '1girl, solo, holding a cup,\nThe woman stands by the window, her right hand gripping the handle, her left hand resting on the glass, her fingers curling around the rim. Both bare feet are on the floor, her toes spread on the boards, her left foot forward and her ankle angled outward as her soles press down. Warm light fills the room.'
      f.state.replies.push({ positive })
      const r = await f.api('/api/compose', { family: 'anima', mode: 'gen', brief: '窗边端杯子的女孩', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.quality.valid, true)
      assert.equal(r.body.quality.retried, false)
      assert.equal(f.state.chatCalls - before, 1)
      assert.match(r.body.quality.advisories.join(' '), /手与脚被反复描写/)
      assert.match(r.body.notes.join(' '), /^建议：|建议：手与脚被反复描写/)
    })
    await t.test('persistent pose conflicts are visible and limited to one repair call', async () => {
      const before = f.state.chatCalls
      const positive = 'An adult woman appears in full-body and half-body waist-up framing beside a window.'
      f.state.replies.push({ positive }, { positive })
      const r = await f.api('/api/compose', { family: 'moss', brief: 'Full-body adult woman beside a window.', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.validation.valid, true)
      assert.equal(r.body.quality.valid, false)
      assert.equal(r.body.quality.retried, true)
      assert.match(r.body.notes[0], /提示词仍需检查/)
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('repeated Anima iterations repack over-budget candidates and preserve the scene', async () => {
      const expanded = 'adult woman, solo, single blue maid dress, white gloves, navy mary janes, dpmix\nThe woman wears one blue maid dress with one pair of white gloves and one pair of navy mary janes, under ' + 'soft '.repeat(245) + 'window light. A whale-tail silhouette follows her shadow on the wall beside a sign reading "Blue tide".'
      const compact = 'adult woman, solo, single blue maid dress, white gloves, navy mary janes, dpmix\nThe woman wears one blue maid dress, one pair of white gloves and one pair of navy mary janes in the original pose under soft window light. A whale-tail silhouette follows her shadow on the wall beside a sign reading "Blue tide".'
      let current = expanded
      const before = f.state.chatCalls
      for (const feedback of ['只保留一套衣物，不能误杀剪影与鲸尾。', '手指自然，保持鲸尾剪影和原构图。', '光线更柔和，保留原衣物、姿态和文字。']) {
        f.state.replies.push({ positive: expanded }, { positive: compact })
        const r = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: current, feedback, verifyAnchors: false })
        assert.equal(r.status, 200)
        assert.equal(r.body.validation.valid, true)
        assert.equal(r.body.quality.valid, true)
        assert.equal(r.body.quality.repairAttempts, 1)
        assert.ok(r.body.length.value <= 300)
        assert.equal(r.body.length.hardMax, 300)
        assert.equal(r.body.length.budget.enforced, true)
        assert.equal(r.body.positive, compact)
        assert.match(r.body.notes.join(' '), /按迭代预算重组/)
        const request = f.state.requests.at(-1).messages[1].content
        assert.ok(request.includes(current))
        assert.ok(request.includes(feedback))
        assert.match(request, /完整重组验收/)
        assert.match(request, /≤ 300/)
        assert.match(request, /待修正候选/)
        current = r.body.positive
      }
      assert.equal(f.state.chatCalls - before, 6)
    })
    await t.test('iteration may repack length a second time while retaining sampling parameters', async () => {
      const expanded = '1girl, solo, blue dress\nThe woman stands beside a window with ' + 'soft '.repeat(250) + 'light on her blue dress. A whale-tail shadow remains visible on the wall.'
      const compact = '1girl, solo, blue dress\nThe woman stands beside a window under soft light. A whale-tail shadow remains visible on the wall.'
      const params = { steps: '34', cfg: '4.5', sampler: 'er_sde', size: '1344x896' }
      const before = f.state.chatCalls
      f.state.replies.push({ positive: expanded, params }, { positive: expanded, params: { steps: 99, cfg: 9 } }, { positive: compact, params: { steps: 77, cfg: 7 } })
      const r = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: expanded, feedback: 'Only make the window light softer.', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.quality.repairAttempts, 2)
      assert.ok(r.body.length.value <= 300)
      for (const [key,value] of Object.entries(params)) assert.equal(r.body.params[key], value)
      assert.equal(f.state.chatCalls - before, 3)
    })
    await t.test('iteration keeps reorganizing past two repairs until it fits without accumulating longer drafts', async () => {
      const expanded = '1girl, solo, blue dress, dpmix\nThe woman stands beside a window with ' + 'soft '.repeat(250) + 'light on her blue dress. A whale-tail silhouette is beside a sign reading "Keep this exact text".'
      const longer = expanded + ' Additional ' + 'soft '.repeat(40) + 'details remain visible.'
      const compact = '1girl, solo, blue dress, dpmix\nThe woman stands beside a window under soft light in one blue dress. A whale-tail silhouette is beside a sign reading "Keep this exact text".'
      const before = f.state.chatCalls
      f.state.replies.push({ positive: expanded }, { positive: longer }, ...Array.from({ length: 4 }, () => ({ positive: expanded })), { positive: compact })
      const r = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: expanded, feedback: 'Keep all quoted text.', verifyAnchors: false })
      assert.equal(r.status, 200)
      assert.equal(r.body.ok, true)
      assert.equal(r.body.positive, compact)
      assert.equal(r.body.quality.repairAttempts, 6)
      assert.equal(r.body.validation.valid, true)
      assert.ok(r.body.length.value <= 300)
      assert.equal(r.body.length.budget.enforced, true)
      assert.equal(r.body.code, undefined)
      assert.equal(f.state.chatCalls - before, 7)
      const repairs = f.state.requests.slice(before + 1).map((request) => request.messages[1].content)
      assert.match(repairs[1], /切换重组策略/)
      assert.ok(!repairs[1].includes(longer))
      const targets = repairs.map((request) => Number(request.match(/英文优先约 (\d+) 词/)[1]))
      assert.ok(targets[1] < targets[0])
      assert.ok(targets.at(-1) < targets[1])
    })
    await t.test('disconnecting an iteration aborts its pending rewrite and stops subsequent model calls', async () => {
      const expanded = '1girl, solo, blue dress\nThe woman stands in ' + 'soft '.repeat(250) + 'light. A sign reads "Blue tide".'
      const before = f.state.chatCalls
      f.state.replies.push({ positive: expanded }, { hold: true })
      let started, closed
      const rewriting = new Promise((resolve) => { started = resolve })
      const aborted = new Promise((resolve) => { closed = resolve })
      f.state.onChat = () => { if (f.state.chatCalls === before + 2) started() }
      f.state.onChatClose = () => closed()
      const controller = new AbortController()
      const request = f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: expanded, feedback: 'Keep the scene.', verifyAnchors: false }, { signal: controller.signal })
      try {
        await rewriting
        const rejected = assert.rejects(request, { name: 'AbortError' })
        controller.abort()
        await rejected
        let timer
        try {
          await Promise.race([aborted, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Upstream rewrite was not aborted')), 1500) })])
        } finally { clearTimeout(timer) }
        assert.equal(f.state.chatCalls - before, 2)
      } finally {
        controller.abort()
        f.state.onChat = null
        f.state.onChatClose = null
      }
    })
    await t.test('an unavailable upstream remains a service error rather than a prompt-budget rejection', async () => {
      const expanded = '1girl, solo, blue dress\nThe woman stands in ' + 'soft '.repeat(250) + 'light. A sign reads "Blue tide".'
      const before = f.state.chatCalls
      f.state.replies.push({ positive: expanded }, { httpStatus: 503, error: 'Model service temporarily unavailable' })
      const r = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: expanded, feedback: 'Keep the scene.', verifyAnchors: false })
      assert.equal(r.status, 502)
      assert.match(r.body.error, /模型调用失败.*503/)
      assert.equal(r.body.code, undefined)
      assert.equal(r.body.positive, undefined)
      assert.equal(f.state.chatCalls - before, 2)
    })
    await t.test('MOSS iteration retains requested tags and Layout without forcing prose compaction', async () => {
      const before = f.state.chatCalls
      const tags = '1girl, solo, blue dress, reading, garden'
      f.state.replies.push({ positive: tags })
      const tagResult = await f.api('/api/compose', { family: 'moss', mode: 'iterate', positive: tags, feedback: 'Only change the dress to blue.', verifyAnchors: false })
      assert.equal(tagResult.status, 200)
      assert.equal(tagResult.body.positive, tags)
      assert.equal(tagResult.body.quality.repairAttempts, 0)
      const layout = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy', summary: { caption: 'A garden with ' + 'green '.repeat(400) + 'leaves.' }, items: [{ label: 'text', caption: 'A sign.', text: '春日茶会', bbox: [64,64,512,256] }] })
      f.state.replies.push({ positive: layout, params: { size: '1024x1024' } })
      const layoutResult = await f.api('/api/compose', { family: 'moss', mode: 'iterate', positive: layout, feedback: 'Keep the quoted Chinese title and Layout.', verifyAnchors: false })
      assert.equal(layoutResult.status, 200)
      assert.equal(layoutResult.body.quality.budget, null)
      assert.equal(JSON.parse(layoutResult.body.positive).items[0].text, '春日茶会')
      assert.equal(f.state.chatCalls - before, 2)
    })
  } finally { await f.close() }
})

test('MOSS iterate locks original geometry for text and image feedback, fails closed and allows opt-out', async () => {
  const f = await fixture()
  try {
    const original = { width: 1536, height: 864, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A cafe.', canvas: 'single' }, items: [
        { label: 'character', caption: 'A reader.', bbox: [600, 90, 1120, 820] },
        { label: 'text', caption: 'A menu.', text: 'Tea', bbox: [80, 100, 360, 400] },
      ] }
    const moved = { bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx',
      summary: { caption: 'A cafe at dusk.', canvas: 'collage' }, items: [
        { label: 'character', caption: 'A reader in blue.', bbox: [-336, -176, 336, 384] },
        { label: 'text', caption: 'A menu.', text: '茶', bbox: [-464, -400, 144, 128] },
      ] }
    const api = (override = {}) => f.api('/api/compose', { family: 'moss', mode: 'iterate', positive: JSON.stringify(original),
      feedback: 'Change the shirt to blue, set the scene at dusk and translate the menu text “Tea” into “茶”.', ...override })
    const reply = { positive: moved, params: { size: '1024x1024' } }
    f.state.replies.push(reply)
    const first = await api()
    assert.equal(first.status, 200)
    assert.equal(first.body.layoutLocked, true)
    assert.equal(first.body.quality.repairAttempts, 0)
    assert.equal(first.body.params.size, '1536x864')
    assert.deepEqual(first.body.layout, { width: 1536, height: 864 })
    const result = JSON.parse(first.body.positive)
    assert.equal(result.summary.canvas, 'single')
    assert.equal(result.summary.caption, moved.summary.caption)
    assert.deepEqual(result.items, [{ ...moved.items[0], bbox: [-342, -168, 388, 352] }, { ...moved.items[1], bbox: [-332, -688, -32, -408] }])
    const beforeUnmatchedTarget = f.state.chatCalls
    const unrelatedText = await api({ feedback: 'Change the shirt to blue, set the scene at dusk and translate the sign.' })
    assert.equal(unrelatedText.status, 400)
    assert.equal(unrelatedText.body.positive, undefined)
    assert.match(unrelatedText.body.error, /画内文字项/)
    assert.equal(f.state.chatCalls - beforeUnmatchedTarget, 0, 'an unmatched sign target must fail before a model call')
    const [system, user] = f.state.requests.at(-1).messages
    for (const message of [system, user]) {
      assert.match(message.content, /保持 Layout 几何/)
      assert.match(message.content, /sourceIndex、label、bbox/)
      assert.doesNotMatch(message.content, /只写草稿|单行草稿|放大框或重排/)
    }
    assert.match(user.content, /"sourceIndex":1/)
    const compact = { positive: first.body.positive, params: { size: first.body.params.size } }
    f.state.replies.push({ positive: { ...moved, items: [moved.items[0]] } }, reply)
    const fixed = await api({ ...compact, imageAssist: true, imageB64: png(384, 512), vlmModel: 'test-model' })
    assert.equal(fixed.status, 200)
    assert.equal(fixed.body.positive, first.body.positive)
    assert.equal(fixed.body.params.size, '1536x864')
    assert.equal(fixed.body.quality.repairAttempts, 1)
    assert.match(f.state.requests.at(-1).messages[1].content.find(part => part.type === 'text').text, /items 数量必须为 2/)

    for (const bad of [{ positive: 'A cafe in the evening.' }, { positive: { ...moved, items: [...moved.items].reverse() } }]) {
      const before = f.state.chatCalls
      f.state.replies.push(bad, bad)
      const failed = await api()
      assert.equal(failed.status, 502)
      assert.equal(failed.body.positive, undefined)
      assert.equal(f.state.chatCalls, before + 2)
    }
    const before = f.state.chatCalls
    for (const invalid of [{ lockLayout: 'false' }, { lockLayout: true, positive: 'Plain prose.' },
      { positive: JSON.stringify({ ...original, width: 333 }) }, { ...compact, params: { size: '512x512' } }]) {
      assert.equal((await api(invalid)).status, 400)
    }
    assert.equal(f.state.chatCalls, before)
    f.state.replies.push(reply, reply)
    const noSize = await api({ positive: first.body.positive })
    assert.equal(noSize.status, 200)
    assert.equal(noSize.body.params.size, '')
    assert.equal(noSize.body.layout, undefined)
    assert.equal(noSize.body.positive, first.body.positive)
    const free = await api({ lockLayout: false, feedback: 'Move and resize both boxes.' })
    assert.equal(free.status, 200)
    const geometryOnlyItems = structuredClone(moved.items)
    geometryOnlyItems[1].text = 'Tea'
    assert.deepEqual(JSON.parse(free.body.positive).items, geometryOnlyItems)
    assert.equal(free.body.params.size, '1024x1024')
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /保持 Layout 几何/)
  } finally { await f.close() }
})

test('MOSS Layout iterate preserves original tags during editing, repair and unlocked movement only', async () => {
  const f = await fixture()
  try {
    const prefix = '(masterpiece:1.20), best quality, highres, @dorop_style_moss, @tnari_style'
    const draft = { width: 1536, height: 864, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A vase.' }, items: Array.from({ length: 9 }, (_, i) => ({
        label: 'object', caption: `Blue flower ${i}.`, bbox: [60 + 150 * i, 8, 160 + 150 * i, 750],
      })) }
    const add = await f.api('/api/cabinet', { action: 'create', name: 'Stock', mode: 'prefix', text: prefix })
    f.state.replies.push({ positive: draft })
    const gen = await f.api('/api/compose', { mode: 'gen', family: 'moss', bboxStyle: true, brief: 'A vase.', cabinetIds: [add.body.items[0].id] })
    assert.equal(gen.status, 200)
    const original = JSON.parse(gen.body.positive)
    assert.equal(original.summary.caption, prefix + ', A vase.')
    assert.match(f.state.requests.at(-1).messages[0].content, /不要写质量词/)
    const full = JSON.stringify({ ...original, width: 1536, height: 864 }, null, 2)
    const api = (override = {}) => f.api('/api/compose', { mode: 'iterate', family: 'moss', positive: full, feedback: '只把花改成红色', ...override })
    const edited = structuredClone(original)
    edited.summary.caption = 'A vase of red flowers.'
    edited.items.forEach((item, i) => Object.assign(item, { sourceIndex: i, caption: `Red flower ${i}.`, bbox: [-10, -10, 10, 10] }))
    const reply = { positive: edited, notes: ['移除 masterpiece / best quality / highres 等质量词，保留两个触发词。'] }
    f.state.replies.push(reply)
    const first = await api()
    assert.equal(first.status, 200)
    const output = JSON.parse(first.body.positive)
    assert.equal(output.summary.caption, prefix + ', A vase of red flowers.')
    assert.deepEqual(output.items, original.items.map((it, i) => ({ ...it, caption: `Red flower ${i}.` })))
    assert.equal(first.body.params.size, '1536x864')
    assert.equal(first.body.quality.repairAttempts, 0)
    assert.match(first.body.notes[0], /已按原 Layout 校正/)
    const [sys, usr] = f.state.requests.at(-1).messages
    for (const msg of [sys, usr]) assert.match(msg.content, /保留 Layout 原标签/)
    assert.match(usr.content, /@dorop_style_moss, @tnari_style/)
    assert.doesNotMatch(sys.content, /迭代时不要把 masterpiece|不要写质量词|本项目统一不输出质量词/)
    assert.match(sys.content, /不要写安全标签/)
    assert.match(sys.content, /绝对不要(?:新增|输出)画师标签/)
    f.state.replies.push({ positive: 'Bad prose.', notes: ['删除所有触发词'] }, reply)
    const repaired = await api({ positive: gen.body.positive, params: { size: '1536x864' }, imageAssist: true, imageB64: png(384, 512), vlmModel: 'test-model' })
    assert.equal(repaired.body.positive, first.body.positive)
    assert.equal(repaired.body.quality.repairAttempts, 1)
    assert.match(f.state.requests.at(-1).messages[0].content, /保留 Layout 原标签/)
    f.state.replies.push(reply)
    const partial = await api({ feedback: '移除所有质量词，保留两个风格触发词' })
    assert.equal(JSON.parse(partial.body.positive).summary.caption, '@dorop_style_moss, @tnari_style, A vase of red flowers.')
    const free = structuredClone(draft)
    free.items[1].bbox = [1, 1, 120, 300]
    f.state.replies.push(free)
    const moved = await api({ lockLayout: false, feedback: 'Move the second box.' })
    assert.equal(moved.status, 200)
    assert.equal(moved.body.layoutLocked, undefined)
    assert.equal(JSON.parse(moved.body.positive).summary.caption, original.summary.caption)
    assert.deepEqual(JSON.parse(moved.body.positive).items[1].bbox, [-431, -767, -132, -648])
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /保持 Layout 几何/)
    const beforeLockedProse = f.state.chatCalls
    const lockedProse = await api({ feedback: '转换为普通英文描述，不要坐标。' })
    assert.equal(lockedProse.status, 400)
    assert.match(lockedProse.body.error, /关闭 Layout 锁定/)
    assert.equal(f.state.chatCalls, beforeLockedProse, '锁定与 prose 请求冲突应在模型调用前拒绝')
    const prose = 'A red vase rests beside the window.'
    f.state.replies.push({ positive: prose })
    const proseConverted = await api({ lockLayout: false, feedback: '转换为普通英文描述，不要坐标。' })
    assert.equal(proseConverted.status, 200, proseConverted.body.error)
    assert.match(proseConverted.body.positive, /@dorop_style_moss, @tnari_style/)
    assert.match(proseConverted.body.positive, /A red vase rests beside the window\./)
    assert.doesNotMatch(proseConverted.body.positive, /bbox_coord_space|bbox_format|multi_panel/)
    for (const form of [{ positive: 'masterpiece, A vase.' }, { family: 'anima', positive: full }, { mode: 'refine', source: full }]) {
      f.state.replies.push({ positive: form.family === 'anima' ? good : 'A vase on the shelf.' })
      const plain = await api(form)
      assert.equal(plain.status, 200)
      assert.doesNotMatch(plain.body.positive, /masterpiece/)
      if (form.positive === full || form.source === full) {
        assert.match(plain.body.positive, /@tnari_style/, 'user-supplied style triggers remain literal outside Layout-iterate mode too')
      } else {
        assert.doesNotMatch(plain.body.positive, /@tnari_style/)
      }
      const msg = f.state.requests.at(-1).messages[0].content
      assert.doesNotMatch(msg, /保留 Layout 原标签/)
      assert.match(msg, /不要写质量词/)
    }
  } finally { await f.close() }
})

test('fallbackToWd14=false prevents automatic fallback, but forced WD14 still works', async () => {
  const f = await fixture(false)
  try {
    f.state.replies.push('I cannot view this image.')
    assert.equal((await f.api('/api/reverse', { family: 'anima', imageB64: 'test' })).status, 502)
    assert.equal(f.state.wdCalls, 0)
    assert.equal((await f.api('/api/reverse', { family: 'anima', engine: 'wd14', organize: false, imageB64: 'test' })).status, 200)
    assert.equal(f.state.wdCalls, 1)
  } finally { await f.close() }
})

test('server starts with a valid backup when the selected rules file is corrupt', async () => {
  const f = await fixture(true, true)
  try {
    const config = await f.api('/api/config')
    assert.equal(config.status, 200)
    assert.equal(config.body.families.length, Object.keys(rules.families).length)
    assert.match(config.body.rulesWarning, /规则文件无效|备份/)
    const compose = await f.api('/api/compose', { family: 'anima', brief: 'woman reading', verifyAnchors: false })
    assert.equal(compose.status, 200)
    assert.equal(compose.body.validation.valid, true)
    assert.equal(readFileSync(f.rulesPath, 'utf8'), '{broken rules')
    assert.equal((await f.api('/api/rules', { rules })).status, 200)
    assert.equal((await f.api('/api/config')).body.rulesWarning, '')
    assert.deepEqual(JSON.parse(readFileSync(f.rulesPath, 'utf8')), rules)
  } finally { await f.close() }
})

test('MOSS VLM accepts natural prose, honors organize=false and parses requested root Layout', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(384, 512)
    const prose = 'A white porcelain lamp lights a small wooden desk. The warm light reveals the grain of the wood.'
    const before = f.state.chatCalls
    f.state.replies.push(prose)
    const direct = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: false, imageB64 })
    assert.equal(direct.status, 200, direct.body.error)
    assert.equal(direct.body.llmUsed, false)
    assert.match(direct.body.positive, /white porcelain lamp/)
    assert.equal(f.state.chatCalls - before, 1, 'organize=false must not make a text-model call')

    const commaProse = 'A white porcelain lamp, glowing softly, lights a small wooden desk. Warm light falls across the room.'
    const commaBefore = f.state.chatCalls
    f.state.replies.push(commaProse)
    const rawMoss = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: false, imageB64 })
    assert.equal(rawMoss.status, 200, rawMoss.body.error)
    assert.equal(rawMoss.body.positive, commaProse, 'organize=false must not discard comma clauses or the opening phrase')
    assert.equal(f.state.chatCalls - commaBefore, 1)
    const rawKreaBefore = f.state.chatCalls
    f.state.replies.push(commaProse)
    const rawKrea = await f.api('/api/reverse', { family: 'krea2', engine: 'vlm', organize: false, imageB64 })
    assert.equal(rawKrea.status, 200, rawKrea.body.error)
    assert.equal(rawKrea.body.positive, commaProse)
    assert.equal(f.state.chatCalls - rawKreaBefore, 1)

    f.state.replies.push(prose, { positive: prose })
    const organizedBefore = f.state.chatCalls
    const organized = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: true, imageB64 })
    assert.equal(organized.status, 200, organized.body.error)
    assert.equal(organized.body.llmUsed, true)
    assert.equal(f.state.chatCalls - organizedBefore, 2)

    const layout = { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A white porcelain lamp lights a small wooden desk.', canvas: 'single' },
      items: [{ label: 'object', caption: 'A white porcelain lamp.', bbox: [100, 100, 800, 900] }] }
    f.state.replies.push(layout)
    const rootLayout = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', note: 'Use Layout JSON for this reverse.', imageB64 })
    assert.equal(rootLayout.status, 200, rootLayout.body.error)
    assert.deepEqual(rootLayout.body.layout, { width: 1024, height: 1024 })
    assert.equal(JSON.parse(rootLayout.body.positive).items[0].label, 'object')
    assert.equal(rootLayout.body.llmUsed, false)
  } finally { await f.close() }
})

test('reverse organize=false literal preservation keeps base exact @ token and strips extended model tokens', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(384, 512)
    for (const [family, token] of [['moss', '@tnari_style_painter'], ['krea2', '@tnari_style-painter'], ['anima', '@tnari_style.painter']]) {
      const before = f.state.chatCalls
      f.state.replies.push(`A white porcelain lamp sits on a wooden desk, ${token}.`)
      const result = await f.api('/api/reverse', { family, engine: 'vlm', organize: false, base: '@tnari_style', imageB64 })
      assert.equal(result.status, 200, result.body.error)
      assert.equal(result.body.llmUsed, false)
      assert.equal(f.state.chatCalls - before, 1, 'organize=false must not call the text LLM')
      assert.equal((result.body.positive.match(/@tnari_style\b/g) || []).length, 1, result.body.positive)
      assert.doesNotMatch(result.body.positive, /@tnari_style[_\-]|@tnari_style\.[A-Za-z0-9_-]/)
      assert.match(result.body.positive, /A white porcelain lamp sits on a wooden desk\./)
      assert.match(result.body.notes.join(' '), /organize=false/)
    }
    const before = f.state.chatCalls
    const exactRaw = 'A white porcelain lamp sits on a wooden desk, @tnari_style.'
    f.state.replies.push(exactRaw)
    const exact = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: false, base: '@tnari_style', imageB64 })
    assert.equal(exact.status, 200, exact.body.error)
    assert.equal(exact.body.positive, exactRaw, 'exact base token with normal punctuation must not be duplicated')
    assert.equal(f.state.chatCalls - before, 1)
  } finally { await f.close() }
})

test('reverse organize=false strips multi-dot @ token extensions and preserves sentence ellipsis', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(384, 512)
    for (const variant of ['@tnari_style..painter', '@tnari_style...painter', '@tnari_style....painter']) {
      f.state.replies.push(`A white porcelain lamp sits on a wooden desk, ${variant}.`)
      const result = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: false, base: '@tnari_style', imageB64 })
      assert.equal(result.status, 200, result.body.error)
      assert.equal((result.body.positive.match(/@tnari_style\b/g) || []).length, 1, result.body.positive)
      assert.doesNotMatch(result.body.positive, /@tnari_style\.+[A-Za-z0-9_-]|\.\.painter/)
      assert.match(result.body.positive, /A white porcelain lamp sits on a wooden desk\./)
    }
    const ellipsisRaw = 'A white porcelain lamp sits on a wooden desk, @tnari_style...'
    f.state.replies.push(ellipsisRaw)
    const ellipsis = await f.api('/api/reverse', { family: 'moss', engine: 'vlm', organize: false, base: '@tnari_style', imageB64 })
    assert.equal(ellipsis.status, 200, ellipsis.body.error)
    assert.equal(ellipsis.body.positive, ellipsisRaw, 'sentence ellipsis must keep exact token and punctuation')
  } finally { await f.close() }
})

test('reverse format-repair preserves literal tokens through the second LLM organize pass', async () => {
  const f = await fixture()
  try {
    const imageB64 = png(384, 512)
    const before = f.state.chatCalls
    f.state.replies.push(
      '1girl, solo, white shirt\nA woman stands beside a window.',
      { positive: '1girl, solo, white shirt' },
      { positive: good },
    )
    const result = await f.api('/api/reverse', { family: 'anima', engine: 'vlm', organize: true, imageB64,
      hardNote: '必须保留风格触发词 @tnari_style' })
    assert.equal(result.status, 200, result.body.error)
    assert.equal(f.state.chatCalls - before, 3)
    assert.match(result.body.positive, /@tnari_style/)
    assert.equal(result.body.llmUsed, true)
    assert.match(f.state.requests.at(-1).messages[0].content, /本次仅允许并必须逐字保留用户原有触发词：@tnari_style/)
  } finally { await f.close() }
})

test('compose preserves user base literals without allowing new artist tags or dropping family rules', async () => {
  const f = await fixture()
  try {
    const literals = '@tnari_style, my_oc, <lora:my_style:0.8>, (blue_hair:1.5), "COFFEE BREAK // DAY"'
    const positive = 'A small blue vase rests on a wooden table. A paper sign reads "COFFEE BREAK // DAY".'
    f.state.replies.push({ positive: positive + ' @model_artist' })
    const result = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A vase beside a sign.', base: literals, verifyAnchors: false })
    assert.equal(result.status, 200, result.body.error)
    for (const token of ['@tnari_style', 'my_oc', '<lora:my_style:0.8>', '(blue_hair:1.5)', '"COFFEE BREAK // DAY"']) {
      assert.ok(result.body.positive.includes(token), token + ' was not preserved')
    }
    assert.doesNotMatch(result.body.positive, /@model_artist/)
    const [system, user] = f.state.requests.at(-1).messages
    assert.match(system.content, /本次仅允许并必须逐字保留用户原有触发词[：:]\s*@tnari_style/)
    assert.match(user.content, /用户字面片段/)
  } finally { await f.close() }
})

test('literal preservation respects negation, exact @ boundaries, LoRA and authorized weight changes', async () => {
  const f = await fixture()
  try {
    f.state.replies.push({ positive: 'A vase rests on a table with @tnari_style_painter, (blue hair:1.2), and <lora:my_style:0.6>.' })
    const preserved = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A vase on a table.',
      base: '@tnari_style, (blue_hair:1.5), <lora:my_style:0.8>', verifyAnchors: false })
    assert.equal(preserved.status, 200, preserved.body.error)
    assert.match(preserved.body.positive, /@tnari_style(?:,|\s|$)/)
    assert.doesNotMatch(preserved.body.positive, /@tnari_style_painter/)
    assert.match(preserved.body.positive, /\(blue_hair:1\.5\)/)
    assert.match(preserved.body.positive, /<lora:my_style:0\.8>/)
    assert.doesNotMatch(preserved.body.positive, /(?:blue hair|blue_hair):1\.2|<lora:my_style:0\.6>|,,/)

    f.state.replies.push({ positive: 'A vase rests on a table with @tnari_style-painter, @tnari_style.painter, @tnari_style..painter, @tnari_style...painter, plus @tnari_style.' })
    const punctuated = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A vase on a table.',
      base: '@tnari_style', verifyAnchors: false })
    assert.equal(punctuated.status, 200, punctuated.body.error)
    assert.doesNotMatch(punctuated.body.positive, /@tnari_style-painter|@tnari_style\.+painter|\.\.painter/)
    assert.equal((punctuated.body.positive.match(/@tnari_style\b/g) || []).length, 1, punctuated.body.positive)
    assert.match(punctuated.body.positive, /@tnari_style\./)

    f.state.replies.push({ positive: '@new_style, A white vase rests on a shelf.' })
    const before = f.state.chatCalls
    const negated = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A white vase on a shelf.',
      note: '不要新增 @new_style 触发词', verifyAnchors: false })
    assert.equal(negated.status, 200, negated.body.error)
    assert.doesNotMatch(negated.body.positive, /@new_style/)
    assert.doesNotMatch(f.state.requests.at(-1).messages[0].content, /必须逐字保留用户原有触发词：@new_style/)
    assert.equal(f.state.chatCalls, before + 1)

    f.state.replies.push({ positive: 'A shop sign reads OPEN. A lamp glows on the table.' })
    const quoted = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A shop sign and a lamp.',
      note: 'The sign text must read "OPEN".', verifyAnchors: false })
    assert.equal(quoted.status, 200, quoted.body.error)
    assert.match(quoted.body.positive, /"OPEN"/)

    f.state.replies.push({ positive: 'A vase with (blue_hair:0.3) rests on a wooden table.' })
    const weight = await f.api('/api/compose', { family: 'moss', mode: 'gen', brief: 'A vase on a table.',
      base: '(blue_hair:1.5)', note: '将 (blue_hair:1.5) 权重改为 0.3。', verifyAnchors: false })
    assert.equal(weight.status, 200, weight.body.error)
    assert.match(weight.body.positive, /blue_hair:0\.3/)
    assert.doesNotMatch(weight.body.positive, /blue_hair:1\.5/)
  } finally { await f.close() }
})

test('web iteration caps budget repairs at eight and returns the shortest complete candidate with warning', async () => {
  const f = await fixture()
  try {
    const first = '1girl, solo, blue dress\nThe woman stands beside a window with ' + 'soft '.repeat(250) + 'light on her blue dress. A sign reads "Keep this exact text".'
    const longer = first + ' Additional ' + 'soft '.repeat(60) + 'details remain visible.'
    const before = f.state.chatCalls
    f.state.replies.push({ positive: first }, ...Array.from({ length: 8 }, () => ({ positive: longer })))
    const result = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: first, feedback: 'Only soften the window light.', verifyAnchors: false })
    assert.equal(result.status, 200, result.body.error)
    assert.equal(f.state.chatCalls - before, 9, 'one initial call plus at most eight repairs')
    assert.equal(result.body.quality.repairAttempts, 8)
    assert.equal(result.body.positive, first)
    assert.equal(result.body.quality.budget.exceeded, true)
    assert.match(result.body.notes.join(' '), /8 次自动修复上限/)
    assert.match(result.body.positive, /Keep this exact text/)
    assert.ok(result.body.positive.length < longer.length)
  } finally { await f.close() }
})

test('iteration never replaces a complete candidate with a shorter invalid or empty repair', async () => {
  for (const replies of [
    first => [{ positive: first }, ...Array.from({ length: 8 }, () => ({ positive: 'lamp' }))],
    first => [{ positive: first }, ...Array.from({ length: 7 }, () => ({ positive: first })), { positive: '' }],
  ]) {
    const f = await fixture()
    try {
      const first = '1girl, solo, blue dress\nThe woman stands beside a window with ' + 'soft '.repeat(250)
        + 'light on her blue dress. A sign reads "Keep this exact text".'
      const before = f.state.chatCalls
      f.state.replies.push(...replies(first))
      const result = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: first,
        feedback: 'Only soften the window light.', verifyAnchors: false })
      assert.equal(result.status, 200, result.body.error)
      assert.equal(f.state.chatCalls - before, 9)
      assert.equal(result.body.quality.repairAttempts, 8)
      assert.equal(result.body.positive, first)
      assert.match(result.body.notes.join(' '), /8 次自动修复上限/)
    } finally { await f.close() }
  }
})

test('iteration fails closed when eight repairs yield no structurally complete candidate', async () => {
  const f = await fixture()
  try {
    const before = f.state.chatCalls
    f.state.replies.push(...Array.from({ length: 9 }, () => ({ positive: 'lamp' })))
    const result = await f.api('/api/compose', { family: 'anima', mode: 'iterate', positive: 'lamp',
      feedback: 'Only soften the window light.', verifyAnchors: false })
    assert.equal(result.status, 502)
    assert.match(result.body.error, /拒绝返回残稿/)
    assert.equal(f.state.chatCalls - before, 9)
  } finally { await f.close() }
})

test('model parameters fall back by family, drop unknown keys and preserve Layout dimensions', async () => {
  const f = await fixture()
  try {
    const positive = '1girl, solo, blue hair, green eyes'
    f.state.replies.push({ positive, params: { steps: -7, cfg: 'n/a', sampler: { name: 'Euler' }, size: '0x13', unrelated: 1 } })
    const result = await f.api('/api/compose', { family: 'noobai', brief: 'A portrait of a woman.', verifyAnchors: false })
    assert.equal(result.status, 200, result.body.error)
    assert.deepEqual(result.body.params, rules.families.noobai.params)
    assert.match(result.body.notes.join(' '), /unrelated/)
    assert.match(result.body.notes.join(' '), /steps、cfg、sampler、size/)

    const layout = { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
      summary: { caption: 'A blue vase.', canvas: 'single' },
      items: [{ label: 'object', caption: 'A blue vase.', bbox: [100, 100, 800, 900] }] }
    f.state.replies.push({ positive: layout, params: { size: { width: 320, height: 320 }, shift: -42, unknown: true } })
    const laid = await f.api('/api/compose', { family: 'moss', brief: 'A blue vase.', bboxStyle: true, verifyAnchors: false })
    assert.equal(laid.status, 200, laid.body.error)
    assert.equal(laid.body.params.size, '1024x1024', 'compiled Layout dimensions override invalid model size')
    assert.equal(laid.body.params.shift, rules.families.moss.params.shift)
    assert.equal(Object.hasOwn(laid.body.params, 'unknown'), false)
    assert.match(laid.body.notes.join(' '), /shift/)
  } finally { await f.close() }
})

test('parameter fallback notes survive a later format-repair response', async () => {
  const f = await fixture()
  try {
    f.state.replies.push(
      { positive: '1girl, solo, white shirt', params: { steps: -7, unrelated: 1 } },
      { positive: good, params: { steps: '42' } },
    )
    const result = await f.api('/api/compose', { family: 'anima', brief: 'A woman reading beside a window.', verifyAnchors: false })
    assert.equal(result.status, 200, result.body.error)
    assert.equal(result.body.params.steps, '42')
    assert.match(result.body.notes.join(' '), /已忽略模型返回的未知参数键：unrelated/)
    assert.match(result.body.notes.join(' '), /模型参数 .*steps.*无效，已回退到当前模型族默认推荐值/)
  } finally { await f.close() }
})
