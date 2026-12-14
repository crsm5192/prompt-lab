// TLS 信任策略测试：自签证书下「严格校验失败 / 允许自签成功」的实证。
//
// 背景：内网 VLM 网关（10.147.18.100:3443）用的是自签证书，且 SAN 只写了
// 192.168.5.100，用 ZeroTier 地址访问时 Node 内置 fetch 必然报
// DEPTH_ZERO_SELF_SIGNED_CERT，但错误在接口层只剩一句 fetch failed。
// 这里用 test-fixtures/tls 里的自签证书复现并锁定修复后的行为。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { readFileSync } from 'node:fs'

import { createLLM, resolveTlsMode, validateTlsMode } from './llm.js'

const cert = readFileSync(new URL('./test-fixtures/tls/cert.pem', import.meta.url))
const key = readFileSync(new URL('./test-fixtures/tls/key.pem', import.meta.url))

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)))
const close = (server) => new Promise((r) => { server.closeAllConnections?.(); server.close(r) })

function selfSignedServer(handler) {
  return createServer({ cert, key }, handler)
}

test('strict TLS rejects a self-signed gateway and names the reason', async () => {
  const server = selfSignedServer((_req, res) => res.end('{"data":[{"id":"vision-model"}]}'))
  const port = await listen(server)
  try {
    const llm = createLLM({ baseURL: `https://127.0.0.1:${port}/v1` })
    const r = await llm.listModels()
    assert.equal(r.ok, false)
    // 关键：不再是一句无从下手的 fetch failed
    assert.match(r.error, /DEPTH_ZERO_SELF_SIGNED_CERT|self-signed|自签/)
    assert.match(r.error, /允许自签证书/)
    // 建议放在最前面，避免被接口层 notes 的截断吃掉
    assert.match(r.error, /^对端是自签证书/)
  } finally { await close(server) }
})

test('allowSelfSigned reaches the same gateway', async () => {
  const seen = []
  const server = selfSignedServer((req, res) => {
    seen.push(req.url)
    res.setHeader('Content-Type', 'application/json')
    res.end('{"data":[{"id":"vision-model"},{"id":"qwen4-35b-obliterated"}]}')
  })
  const port = await listen(server)
  try {
    const llm = createLLM({ baseURL: `https://127.0.0.1:${port}/v1`, tlsMode: 'allowSelfSigned' })
    const r = await llm.listModels()
    assert.equal(r.ok, true)
    assert.deepEqual(r.models.map((m) => m.id), ['vision-model', 'qwen4-35b-obliterated'])
    assert.equal(seen.at(-1), '/v1/models')
    const probe = await llm.probe()
    assert.equal(probe.ok, true)
    assert.equal(probe.tlsMode, 'allowSelfSigned')
  } finally { await close(server) }
})

test('image chat over allowSelfSigned carries the vision payload', async () => {
  let body = null
  const server = selfSignedServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    body = JSON.parse(Buffer.concat(chunks))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { content: '{"positive":"1girl"}' } }] }))
  })
  const port = await listen(server)
  try {
    const llm = createLLM({ baseURL: `https://127.0.0.1:${port}/v1`, defaultModel: 'vision-model', tlsMode: 'allowSelfSigned' })
    const r = await llm.chat({ system: 'sys', user: 'look', image: { b64: 'AAAA', mediaType: 'image/png' } })
    assert.equal(r.text, '{"positive":"1girl"}')
    assert.equal(body.messages[1].content[1].type, 'image_url')
    assert.equal(body.messages[1].content[1].image_url.url, 'data:image/png;base64,AAAA')
  } finally { await close(server) }
})

test('strict mode is the default for chat too', async () => {
  const server = selfSignedServer((_req, res) => res.end('{"choices":[{"message":{"content":"ok"}}]}'))
  const port = await listen(server)
  try {
    const llm = createLLM({ baseURL: `https://127.0.0.1:${port}/v1`, defaultModel: 'vision-model' })
    await assert.rejects(() => llm.chat({ user: 'hi' }), (e) => {
      assert.match(e.message, /^对端是自签证书/)
      assert.equal(e.networkError, true)
      return true
    })
  } finally { await close(server) }
})

test('tlsMode is validated and unknown values fall back to strict', () => {
  assert.equal(resolveTlsMode(undefined), 'verify')
  assert.equal(resolveTlsMode('nonsense'), 'verify')
  assert.equal(resolveTlsMode('allowSelfSigned'), 'allowSelfSigned')
  assert.throws(() => validateTlsMode('off'), (e) => e.status === 400)
  assert.equal(validateTlsMode('verify'), 'verify')
})

test('plain http gateways are unaffected by the TLS option', async () => {
  const { createServer: createHttp } = await import('node:http')
  const server = createHttp((_req, res) => res.end('{"data":[{"id":"local-model"}]}'))
  const port = await listen(server)
  try {
    for (const tlsMode of ['verify', 'allowSelfSigned']) {
      const llm = createLLM({ baseURL: `http://127.0.0.1:${port}/v1`, tlsMode })
      const r = await llm.listModels()
      assert.equal(r.ok, true)
      assert.equal(r.models[0].id, 'local-model')
    }
  } finally { await close(server) }
})

// 换掉内置 fetch 后要补回它原本的行为：自动跟随重定向。
// 网关做 http→https 或 /v1 补斜杠跳转时，不能让调用方突然收到 301。
test('redirects are followed like the built-in fetch did', async () => {
  const { createServer: createHttp } = await import('node:http')
  const target = createHttp((_req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end('{"data":[{"id":"redirected-model"}]}')
  })
  const targetPort = await listen(target)
  const hops = []
  const front = createHttp((req, res) => {
    hops.push(`${req.method} ${req.url}`)
    if (req.url === '/v1/models') {
      res.writeHead(301, { Location: `http://127.0.0.1:${targetPort}/models` })
      res.end()
      return
    }
    res.writeHead(404).end()
  })
  const frontPort = await listen(front)
  try {
    const llm = createLLM({ baseURL: `http://127.0.0.1:${frontPort}/v1` })
    const r = await llm.listModels()
    assert.equal(r.ok, true)
    assert.equal(r.models[0].id, 'redirected-model')
    assert.deepEqual(hops, ['GET /v1/models'])
  } finally { await close(front); await close(target) }
})

test('a redirect loop fails fast instead of hanging', async () => {
  const { createServer: createHttp } = await import('node:http')
  const server = createHttp((req, res) => {
    res.writeHead(302, { Location: '/v1/models' })
    res.end()
  })
  const port = await listen(server)
  try {
    const llm = createLLM({ baseURL: `http://127.0.0.1:${port}/v1` })
    const r = await llm.listModels()
    assert.equal(r.ok, false)
    assert.match(r.error, /重定向次数过多/)
  } finally { await close(server) }
})
