/**
 * dsh/model-settings.js 离线自测（假表 + 运行时生成的合成凭据，不接触真实凭据/NAS/DSH profile）。
 * 运行：node dsh/test-model-settings.mjs
 *
 * 合成密钥只在运行时生成并进内存，本文件与输出都不含任何真实或固定明文密钥。
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { checkedURL, createModelSettings, CREDENTIAL_REFS, MASK } from './model-settings.js'

let passed = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('ok  ' + name)
  } catch (err) {
    failures.push(name)
    console.log('FAIL ' + name + ' :: ' + String(err && err.message || err).split('\n')[0])
  }
}

/** 合成密钥：运行时随机，绝不打印。 */
const fakeKey = (tag) => `sk-synthetic-${tag}-${randomBytes(9).toString('base64url')}`

const LOCAL_LLM = 'http://127.0.0.1:1234/v1'
const LOCAL_ALT = 'http://localhost:2234/v1'
const REMOTE = 'https://llm.example.test/v1'

/** 假表：get 同步、put 异步；只允许 llm / vlm；值做深拷贝；记录写入历史与并发状态。 */
function makeTable(initial = {}) {
  const store = new Map()
  for (const [k, v] of Object.entries(initial)) store.set(k, structuredClone(v))
  const table = {
    store,
    writes: [],
    illegalKeys: [],
    inFlight: 0,
    maxInFlight: 0,
    putDelayMs: 0,
    failNextPut: 0,
    get(key) {
      return store.has(key) ? structuredClone(store.get(key)) : undefined
    },
    async put(key, value) {
      if (key !== 'llm' && key !== 'vlm') {
        table.illegalKeys.push(key)
        throw new Error('illegal table key')
      }
      table.inFlight += 1
      table.maxInFlight = Math.max(table.maxInFlight, table.inFlight)
      try {
        if (table.putDelayMs) await new Promise((r) => setTimeout(r, table.putDelayMs))
        if (table.failNextPut > 0) { table.failNextPut -= 1; throw new Error('synthetic put failure') }
        store.set(key, structuredClone(value))
        table.writes.push({ key, value: structuredClone(value) })
      } finally { table.inFlight -= 1 }
    },
    keys() { return [...store.keys()] },
  }
  return table
}

/** 假凭据：内存 map；resolve 返回 {value,source}；describe 被调用即失败（不允许取掩码/预览）。 */
function makeCredentials(initial = {}) {
  const map = new Map(Object.entries(initial))
  const cred = {
    map,
    calls: [],
    failNextSet: 0,
    failNextUnset: 0,
    async resolve(ref) {
      cred.calls.push(['resolve', ref])
      return map.has(ref) && map.get(ref) ? { value: map.get(ref), source: 'memory' } : undefined
    },
    async describe() { throw new Error('describe must not be called') },
    async set(ref, value) {
      cred.calls.push(['set', ref])
      if (typeof value !== 'string' || !value) throw new Error('empty credential')
      if (cred.failNextSet > 0) { cred.failNextSet -= 1; throw new Error('synthetic set failure') }
      map.set(ref, value)
    },
    async unset(ref) {
      cred.calls.push(['unset', ref])
      if (cred.failNextUnset > 0) { cred.failNextUnset -= 1; throw new Error('synthetic unset failure') }
      map.delete(ref)
    },
  }
  return cred
}

async function rejects400(promiseOrFn, label) {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn)
  } catch (err) {
    assert.equal(err.status, 400, `${label} 应为 400，实际 ${err.status}: ${err.message}`)
    return err
  }
  assert.fail(`${label} 应抛 400`)
}

// ───────────────────────────── checkedURL ─────────────────────────────
await test('checkedURL: 标准化（去空白、尾斜杠、host 小写）', async () => {
  assert.equal(checkedURL('  HTTP://127.0.0.1:1234/v1///  ', false), 'http://127.0.0.1:1234/v1')
  assert.equal(checkedURL('http://LOCALHOST:1234/v1/', false), 'http://localhost:1234/v1')
  assert.equal(checkedURL('http://[::1]:1234/v1/', false), 'http://[::1]:1234/v1')
})

await test('checkedURL: 空值返回空串', async () => {
  assert.equal(checkedURL('', false), '')
  assert.equal(checkedURL('   ', true), '')
  assert.equal(checkedURL(null, false), '')
  assert.equal(checkedURL(undefined, true), '')
})

await test('checkedURL: 非法协议/无凭据规则拒绝并抛 400', async () => {
  for (const bad of ['ftp://127.0.0.1/x', 'file:///c:/x', 'ws://127.0.0.1:1234', 'not a url', 'http://', 'javascript:alert(1)']) {
    const err = await rejects400(() => checkedURL(bad, true), bad)
    assert.equal(err.status, 400)
  }
})
await test('checkedURL: 含用户名/密码/查询/片段的 URL 拒绝', async () => {
  for (const bad of [
    'http://u:p@127.0.0.1:1234/v1',
    'http://user@127.0.0.1:1234/v1',
    'http://127.0.0.1:1234/v1?api_key=x',
    'http://127.0.0.1:1234/v1#frag',
  ]) {
    const err = await rejects400(() => checkedURL(bad, true), bad)
    assert.equal(err.status, 400)
  }
})
await test('checkedURL: 离线只允许回环（127.0.0.1 / localhost / [::1]），远程抛 400', async () => {
  assert.equal(checkedURL('http://127.0.0.1:1234/v1/', false), LOCAL_LLM)
  assert.equal(checkedURL('https://localhost:9999/v1/', undefined), 'https://localhost:9999/v1')
  assert.equal(checkedURL('http://[::1]:1234/v1/', null), 'http://[::1]:1234/v1')
  for (const remote of [REMOTE, 'http://192.168.1.10:1234/v1', 'http://127.0.0.2:1234/v1', 'http://0.0.0.0:1234/v1', 'http://[::ffff:127.0.0.1]:1234/v1']) {
    const err = await rejects400(() => checkedURL(remote, false), remote)
    assert.match(err.message, /离线模式/)
    // online 只有 true 才放行
    await rejects400(() => checkedURL(remote, 'true'), remote)
  }
})
await test('checkedURL: online === true 允许任意合法 http/https 地址', async () => {
  assert.equal(checkedURL(REMOTE + '/', true), REMOTE)
  assert.equal(checkedURL('http://192.168.1.10:1234/v1', true), 'http://192.168.1.10:1234/v1')
})

// ───────────────────────────── 默认值 ─────────────────────────────
await test('默认：本机 OpenAI-compatible，默认模型留空，未配密钥', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  const r = settings.resolve()
  assert.equal(r.baseURL, LOCAL_LLM)
  assert.equal(r.defaultModel, '')
  assert.equal(r.apiKey, '')
  assert.equal(r.apiKeyEnv, '')
  assert.deepEqual(r.models, [])
  assert.equal(r.timeoutSeconds, 180)
  assert.equal(r.tlsMode, 'verify')
  assert.equal(r.userAgentMode, 'runtime')
  assert.equal(r.offlineBlocked, false)
  assert.deepEqual(r.source, { baseURL: 'config', apiKey: 'none', models: 'config' })
  assert.equal(r.temperature.gen, 0.8)
  const v = vlmSettings.resolve()
  assert.equal(v.baseURL, '')
  assert.equal(v.useTextService, true)
  assert.equal(v.reasoningEffort, 'auto')
  assert.equal(v.timeoutSeconds, 120)
  const pv = settings.publicView()
  assert.equal(pv.baseURL, LOCAL_LLM)
  assert.equal(pv.hasApiKey, false)
  assert.equal(pv.apiKeyMask, '')
  assert.equal(pv.offlineBlocked, false)
  assert.ok(!('apiKey' in pv))
  assert.equal(table.writes.length, 0)
})

await test('exports: 凭据 ref 名固定且 MASK 与 NAS 一致', async () => {
  assert.deepEqual({ ...CREDENTIAL_REFS }, { llm: 'DSH_PROMPT_LAB_LLM_KEY', vlm: 'DSH_PROMPT_LAB_VLM_KEY' })
  assert.equal(MASK, '••••••••')
})

await test('参数守卫：缺 table/credentials 抛 TypeError', async () => {
  await assert.rejects(() => createModelSettings(null, makeCredentials(), false), TypeError)
  await assert.rejects(() => createModelSettings(makeTable(), {}, false), TypeError)
})

// ───────────────────────────── 离线模式 ─────────────────────────────
await test('离线：保存远程 URL 抛 400 且不写表、不动凭据', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('offlineReject')
  const err = await rejects400(() => settings.save({ baseURL: REMOTE, apiKey: key }), 'offline remote save')
  assert.match(err.message, /离线模式/)
  assert.equal(table.writes.length, 0)
  assert.equal(cred.map.size, 0)
  assert.equal(settings.resolve().baseURL, LOCAL_LLM)
  assert.equal(settings.resolve().apiKey, '')
})

await test('离线：已存远程 URL 可展示但禁止使用（离线阻断）', async () => {
  const key = fakeKey('blockedRemote')
  const table = makeTable({ llm: { baseURL: REMOTE, defaultModel: 'm', apiKeyURL: REMOTE } })
  const cred = makeCredentials({ [CREDENTIAL_REFS.llm]: key })
  const { settings } = await createModelSettings(table, cred, false)
  const pv = settings.publicView()
  assert.equal(pv.baseURL, REMOTE, 'publicView 仍展示原远程地址')
  assert.equal(pv.offlineBlocked, true)
  assert.equal(pv.hasApiKey, false)
  assert.equal(pv.apiKeyMask, '')
  assert.equal(pv.defaultModel, 'm')
  const r = settings.resolve()
  assert.equal(r.baseURL, '', '阻断时 resolve().baseURL 为空串')
  assert.equal(r.apiKey, '', '阻断时不得携带密钥')
  assert.equal(r.offlineBlocked, true)
  assert.equal(r.source.apiKey, 'none')
  assert.equal(r.source.baseURL, 'settings')
  // 离线保存任何远程地址仍被拒，且原值不被破坏
  await rejects400(() => settings.save({ baseURL: 'https://other.example.test/v1' }), 'offline other remote')
  assert.equal(table.get('llm').baseURL, REMOTE)
  // 改回本机地址：被阻断的远程密钥不能沿用
  const after = await settings.save({ baseURL: LOCAL_LLM + '/' })
  assert.equal(after.baseURL, LOCAL_LLM)
  assert.equal(after.apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
  assert.equal(settings.publicView().offlineBlocked, false)
})

await test('在线：远程 URL 可保存并生效；同一份表切到离线即被阻断', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const online = await createModelSettings(table, cred, true)
  const key = fakeKey('onlineRemote')
  const r = await online.settings.save({ baseURL: REMOTE, apiKey: key, defaultModel: 'remote-m' })
  assert.equal(r.baseURL, REMOTE)
  assert.equal(r.apiKey, key)
  assert.equal(table.get('llm').baseURL, REMOTE)
  assert.equal(table.get('llm').apiKeyURL, REMOTE)

  const offline = await createModelSettings(table, cred, false)
  assert.equal(offline.settings.publicView().baseURL, REMOTE)
  assert.equal(offline.settings.publicView().offlineBlocked, true)
  assert.equal(offline.settings.resolve().baseURL, '')
  assert.equal(offline.settings.resolve().apiKey, '')
  // 凭据本身未被离线实例删除（重新联网后同一地址仍可用）
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key)
  const again = await createModelSettings(table, cred, true)
  assert.equal(again.settings.resolve().apiKey, key)
})

// ───────────────────────────── 保存 / 密钥语义 ─────────────────────────────
await test('save：baseURL 标准化写入表并绑定密钥；resolve 立即刷新，publicView 不泄密钥', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('basic')
  const r = await settings.save({ baseURL: '  http://localhost:2234/v1/ ', apiKey: '  ' + key + '  ', defaultModel: ' qwen3 ', models: ['m1', { id: 'm2', label: 'M2', contextWindow: 4096 }], userAgentMode: 'codex-cli', tlsMode: 'allowSelfSigned' })
  assert.equal(r.baseURL, LOCAL_ALT)
  assert.equal(r.apiKey, key)
  assert.equal(r.defaultModel, 'qwen3')
  assert.deepEqual(r.models, [{ id: 'm1' }, { id: 'm2', label: 'M2', contextWindow: 4096 }])
  assert.equal(r.userAgentMode, 'codex-cli')
  assert.equal(r.tlsMode, 'allowSelfSigned')
  assert.equal(r.source.apiKey, 'settings')
  assert.equal(r.source.baseURL, 'settings')
  assert.equal(r.source.models, 'settings')
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key)
  assert.deepEqual(table.keys(), ['llm'])
  assert.deepEqual(cred.calls.filter(([m]) => m === 'set').map(([, ref]) => ref), ['DSH_PROMPT_LAB_LLM_KEY'])
  // 存储的表记录与公共视图均不含明文密钥
  assert.equal(JSON.stringify(table.get('llm')).includes(key), false)
  const viewJson = JSON.stringify(settings.publicView())
  assert.equal(viewJson.includes(key), false)
  assert.equal(settings.publicView().hasApiKey, true)
  assert.equal(settings.publicView().apiKeyMask, MASK)
  assert.equal('apiKey' in settings.publicView(), false)
})

await test('save：apiKey 未提供不改；掩码不改；空串明确清除', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('keepme')
  await settings.save({ apiKey: key })
  assert.equal(settings.resolve().apiKey, key)
  // 未提供 apiKey：改别的字段不动密钥
  const r1 = await settings.save({ defaultModel: 'x' })
  assert.equal(r1.apiKey, key)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key)
  // 掩码原样回传：忽略
  const r2 = await settings.save({ apiKey: MASK })
  assert.equal(r2.apiKey, key)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key)
  // 带空白掩码同样忽略
  const r3 = await settings.save({ apiKey: '  ' + MASK + ' ' })
  assert.equal(r3.apiKey, key)
  // '' 明确清除
  const r4 = await settings.save({ apiKey: '' })
  assert.equal(r4.apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
  assert.equal(r4.source.apiKey, 'none')
  assert.equal(settings.publicView().hasApiKey, false)
  const r5 = await settings.save({ defaultModel: 'y' })
  assert.equal(r5.apiKey, '')
  // 再保存非空密钥
  const key2 = fakeKey('again')
  const r6 = await settings.save({ apiKey: key2 })
  assert.equal(r6.apiKey, key2)
})

await test('save：只懂白名单字段，未知字段不持久化（旧表里的脏字段也会在下次保存时清掉）', async () => {
  const table = makeTable({ llm: { defaultModel: 'm', legacy: 'x', apiKey: 'should-never-live-here', temperature: { evil: 1 } } })
  const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('whitelist')
  await settings.save({ apiKey: key, baseURL: LOCAL_LLM, unknownField: 'nope', apiKeyURL: 'https://evil.example.test/v1', source: { apiKey: 'settings' } })
  const stored = table.get('llm')
  assert.deepEqual(Object.keys(stored).sort(), ['apiKeyURL', 'baseURL', 'defaultModel'].sort())
  assert.equal(stored.defaultModel, 'm')
  assert.equal(stored.apiKeyURL, LOCAL_LLM)
  assert.equal('legacy' in stored, false)
  assert.equal('unknownField' in stored, false)
  assert.equal(stored.apiKey, undefined)
  assert.equal(settings.resolve().temperature.gen, 0.8, 'temperature 始终来自出厂默认')
})

await test('save：空 baseURL 重置回默认（LLM 本机 / VLM 空），清 defaultModel/models 回落', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  await settings.save({ baseURL: LOCAL_ALT, defaultModel: 'm', models: ['m'] })
  const r = await settings.save({ baseURL: '', defaultModel: '', models: [] })
  assert.equal(r.baseURL, LOCAL_LLM)
  assert.equal(r.defaultModel, '')
  assert.deepEqual(r.models, [])
  assert.equal(table.get('llm').baseURL, undefined)
  assert.equal(table.get('llm').defaultModel, undefined)
  assert.equal(table.get('llm').models, undefined)
  // VLM 允许显式存空模型清单覆盖默认
  const v = await vlmSettings.save({ defaultModel: '', models: [], useTextService: false, baseURL: 'http://[::1]:8080/v1' })
  assert.equal(v.baseURL, 'http://[::1]:8080/v1')
  assert.deepEqual(v.models, [])
  assert.equal(v.defaultModel, '')
  assert.equal(v.useTextService, false)
  assert.equal(table.get('vlm').baseURL, 'http://[::1]:8080/v1')
})

// ───────────────────────────── 改 URL 与密钥绑定 ─────────────────────────────
await test('改 URL：旧密钥不得沿用（明确移除凭据），带新密钥则绑定新地址', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const keyA = fakeKey('urlA')
  const keyB = fakeKey('urlB')
  await settings.save({ baseURL: LOCAL_LLM, apiKey: keyA })
  assert.equal(settings.resolve().apiKey, keyA)

  // 只改地址不给密钥 → 旧密钥作废
  const r1 = await settings.save({ baseURL: LOCAL_ALT })
  assert.equal(r1.baseURL, LOCAL_ALT)
  assert.equal(r1.apiKey, '')
  assert.equal(r1.source.apiKey, 'none')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
  assert.equal(table.get('llm').apiKeyURL, undefined)

  // 给新地址带新密钥 → 绑定新密钥
  const r2 = await settings.save({ baseURL: LOCAL_ALT, apiKey: keyB })
  assert.equal(r2.apiKey, keyB)
  assert.equal(table.get('llm').apiKeyURL, LOCAL_ALT)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), keyB)

  // 改回旧地址（不给密钥）：keyB 不能沿用到旧地址
  const r3 = await settings.save({ baseURL: LOCAL_LLM })
  assert.equal(r3.baseURL, LOCAL_LLM)
  assert.equal(r3.apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
  assert.equal(table.get('llm').apiKeyURL, undefined)

  // 同一次保存里换地址 + 新密钥
  await settings.save({ baseURL: LOCAL_ALT, apiKey: keyA })
  const keyC = fakeKey('urlC')
  const r4 = await settings.save({ baseURL: LOCAL_LLM, apiKey: keyC })
  assert.equal(r4.apiKey, keyC)
  assert.equal(table.get('llm').apiKeyURL, LOCAL_LLM)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), keyC)
})

await test('改 URL（尾斜杠差异不算变更）：仅规范等价时保留密钥', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('slash')
  await settings.save({ baseURL: 'http://localhost:2234/v1', apiKey: key })
  const r = await settings.save({ baseURL: 'http://LOCALHOST:2234/v1///' })
  assert.equal(r.baseURL, LOCAL_ALT)
  assert.equal(r.apiKey, key, '同一地址的规范化写法不丢密钥')
})

await test('改 URL：返回默认地址（清空自定义）也属于地址变化，旧密钥作废', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key = fakeKey('backToDefault')
  await settings.save({ baseURL: LOCAL_ALT, apiKey: key })
  const r = await settings.save({ baseURL: '' })
  assert.equal(r.baseURL, LOCAL_LLM)
  assert.equal(r.apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
})

await test('密钥绑定以表记录为准：同地址但绑定缺失/错位时不返回密钥', async () => {
  const key = fakeKey('bindingCheck')
  // 表里密钥绑定的是别的地址
  const t1 = makeTable({ llm: { baseURL: LOCAL_LLM, apiKeyURL: LOCAL_ALT } })
  const c1 = makeCredentials({ [CREDENTIAL_REFS.llm]: key })
  const s1 = await createModelSettings(t1, c1, false)
  assert.equal(s1.settings.resolve().apiKey, '')
  assert.equal(s1.settings.publicView().hasApiKey, false)
  // 没有绑定（旧版迁移记录）
  const t2 = makeTable({ llm: { baseURL: LOCAL_LLM } })
  const c2 = makeCredentials({ [CREDENTIAL_REFS.llm]: key })
  const s2 = await createModelSettings(t2, c2, false)
  assert.equal(s2.settings.resolve().apiKey, '')
  // 绑定匹配才用
  const t3 = makeTable({ llm: { baseURL: LOCAL_LLM, apiKeyURL: LOCAL_LLM } })
  const c3 = makeCredentials({ [CREDENTIAL_REFS.llm]: key })
  const s3 = await createModelSettings(t3, c3, false)
  assert.equal(s3.settings.resolve().apiKey, key)
  // 无绑定时不允许「沿用」：保存其它字段时顺手清掉无主密钥
  const r = await s2.settings.save({ defaultModel: 'x' })
  assert.equal(r.apiKey, '')
  assert.equal(c2.map.has(CREDENTIAL_REFS.llm), true, '仅未改动密钥时不会擅自删除（保留给同地址重新绑定）')
})

// ───────────────────────────── 双服务 / 凭据隔离 ─────────────────────────────
await test('双服务：LLM 与 VLM 凭据隔离、各自绑定；VLM 独立连接参数', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  const llmKey = fakeKey('isoLlm'); const vlmKey = fakeKey('isoVlm')
  await settings.save({ baseURL: LOCAL_LLM, apiKey: llmKey })
  const v = await vlmSettings.save({
    useTextService: false, baseURL: 'http://[::1]:9001/v1', apiKey: vlmKey,
    defaultModel: 'vision-m', reasoningEffort: 'high', timeoutSeconds: 240, tlsMode: 'allowSelfSigned', models: ['vision-m'],
  })
  assert.equal(v.apiKey, vlmKey)
  assert.equal(v.useTextService, false)
  assert.equal(v.reasoningEffort, 'high')
  assert.equal(v.timeoutSeconds, 240)
  assert.equal(v.tlsMode, 'allowSelfSigned')
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), llmKey)
  assert.equal(cred.map.get(CREDENTIAL_REFS.vlm), vlmKey)
  assert.notEqual(cred.map.get(CREDENTIAL_REFS.llm), cred.map.get(CREDENTIAL_REFS.vlm))
  assert.deepEqual(table.keys().sort(), ['llm', 'vlm'])
  assert.deepEqual(cred.calls.filter(([m]) => m === 'set').map(([, ref]) => ref).sort(), [CREDENTIAL_REFS.llm, CREDENTIAL_REFS.vlm].sort())
  // LLM 的 TLS/UA/超时不受 VLM 影响
  assert.equal(settings.resolve().tlsMode, 'verify')
  assert.equal(settings.resolve().timeoutSeconds, 180)
  assert.equal(vlmSettings.resolve().tlsMode, 'allowSelfSigned')
  // 改 VLM 地址并清密钥：LLM 的密钥与绑定完全不受影响
  await vlmSettings.save({ baseURL: 'http://127.0.0.1:9002/v1' })
  assert.equal(vlmSettings.resolve().apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.vlm), false)
  assert.equal(settings.resolve().apiKey, llmKey)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), llmKey)
  // 清 LLM 密钥：VLM 独立
  const vlmKey2 = fakeKey('isoVlm2')
  await vlmSettings.save({ apiKey: vlmKey2 })
  await settings.save({ apiKey: '' })
  assert.equal(settings.resolve().apiKey, '')
  assert.equal(vlmSettings.resolve().apiKey, vlmKey2)
  // 表记录里都不含明文密钥
  assert.equal(JSON.stringify([...table.store.values()]).includes(llmKey), false)
  assert.equal(JSON.stringify([...table.store.values()]).includes(vlmKey), false)
  assert.equal(JSON.stringify(vlmSettings.publicView()).includes(vlmKey2), false)
})

await test('双服务：VLM 未独立开启时默认复用文本连接（useTextService 默认 true）', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { vlmSettings } = await createModelSettings(table, cred, false)
  assert.equal(vlmSettings.resolve().useTextService, true)
  await vlmSettings.save({ useTextService: false, baseURL: LOCAL_ALT, apiKey: fakeKey('vlmIndep') })
  assert.equal(vlmSettings.resolve().useTextService, false)
  await vlmSettings.save({ useTextService: true })
  assert.equal(vlmSettings.resolve().useTextService, true)
})

// ───────────────────────────── 校验（不写坏现状） ─────────────────────────────
await test('校验：非法 timeout / reasoningEffort / useTextService / tlsMode / userAgentMode / baseURL 全部 400 且零写入', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  const goodKey = fakeKey('guard')
  await settings.save({ baseURL: LOCAL_ALT, apiKey: goodKey, tlsMode: 'verify', userAgentMode: 'runtime' })
  const snapTable = JSON.stringify([...table.store.entries()])
  const snapCred = JSON.stringify([...cred.map.entries()])
  const snapCalls = cred.calls.length
  const snapWrites = table.writes.length

  for (const bad of [29, 601, 0, -1, 1.5, 'abc', null, NaN, Infinity, '30.5']) {
    await rejects400(() => vlmSettings.save({ timeoutSeconds: bad, apiKey: '' }), `timeout=${String(bad)}`)
  }
  await rejects400(() => vlmSettings.save({ reasoningEffort: 'invalid', apiKey: '' }), 'reasoning invalid')
  await rejects400(() => vlmSettings.save({ useTextService: 'yes', apiKey: '' }), 'useTextService non-bool')
  await rejects400(() => settings.save({ tlsMode: 'off', apiKey: '' }), 'tls off')
  await rejects400(() => settings.save({ userAgentMode: 'curl', apiKey: '' }), 'ua curl')
  await rejects400(() => settings.save({ baseURL: 'ftp://127.0.0.1/x', apiKey: '' }), 'ftp base')
  await rejects400(() => settings.save({ baseURL: 'http://u:p@127.0.0.1:1234/v1', apiKey: '' }), 'userinfo base')
  await rejects400(() => settings.save({ baseURL: REMOTE, apiKey: '' }), 'offline remote')
  await rejects400(() => settings.save('not-an-object'), 'non-object patch')
  await rejects400(() => settings.save([1, 2]), 'array patch')

  assert.equal(JSON.stringify([...table.store.entries()]), snapTable, '非法输入不得改写表')
  assert.equal(JSON.stringify([...cred.map.entries()]), snapCred, '非法输入不得改动凭据（apiKey:"" 未被生效）')
  assert.equal(table.writes.length, snapWrites, '非法输入不得触发任何 table.put')
  assert.equal(cred.calls.filter(([m]) => m === 'set' || m === 'unset').length, cred.calls.slice(0, snapCalls).filter(([m]) => m === 'set' || m === 'unset').length)
  assert.equal(settings.resolve().apiKey, goodKey)
  assert.equal(settings.resolve().baseURL, LOCAL_ALT)
  // 合法边界
  const v = await vlmSettings.save({ timeoutSeconds: 30 })
  assert.equal(v.timeoutSeconds, 30)
  assert.equal((await vlmSettings.save({ timeoutSeconds: '600' })).timeoutSeconds, 600)
})

await test('校验：数组/对象 models 清洗、非法项丢弃；vlm 数组清洗后空则存 []', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  const r = await settings.save({ models: [' a ', { id: 'b', label: 'B', contextWindow: '1024', maxTokens: 512 }, { id: '  ' }, 42, null, ''] })
  assert.deepEqual(r.models, [{ id: 'a' }, { id: 'b', label: 'B', contextWindow: 1024, maxTokens: 512 }])
  const v = await vlmSettings.save({ models: [{ nope: 1 }, 7] })
  assert.deepEqual(v.models, [])
  // 非数组 models 视为空（llm 回落默认）
  const r2 = await settings.save({ models: 'oops' })
  assert.deepEqual(r2.models, [])
  assert.equal(table.get('llm').models, undefined)
  // resolve 返回的 models/temperature 是副本，改它不影响内部状态
  r2.models.push({ id: 'mutated' })
  r2.temperature.gen = 99
  assert.deepEqual(settings.resolve().models, [])
  assert.equal(settings.resolve().temperature.gen, 0.8)
})

// ───────────────────────────── 读取现值 / 刷新 / 损坏容错 ─────────────────────────────
await test('每次 createModelSettings 读取现值；save 后本实例立即刷新', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const a = await createModelSettings(table, cred, false)
  const key1 = fakeKey('inst1')
  await a.settings.save({ baseURL: LOCAL_ALT, apiKey: key1, defaultModel: 'm1' })
  // 新实例（模拟下一次业务调用）
  const b = await createModelSettings(table, cred, false)
  assert.equal(b.settings.resolve().baseURL, LOCAL_ALT)
  assert.equal(b.settings.resolve().apiKey, key1)
  assert.equal(b.settings.resolve().defaultModel, 'm1')
  assert.equal(b.settings.publicView().hasApiKey, true)
  // 修改另一个实例后，旧实例仍是自己的旧快照（按业务调用独立读取）
  const key2 = fakeKey('inst2')
  await b.settings.save({ apiKey: key2, defaultModel: 'm2' })
  assert.equal(b.settings.resolve().apiKey, key2)
  assert.equal(b.settings.resolve().defaultModel, 'm2')
  assert.equal(a.settings.resolve().defaultModel, 'm1')
  // 同一个 vlmSettings 的 save 不影响 settings 句柄；重新创建能看到两者
  await b.vlmSettings.save({ useTextService: false, baseURL: LOCAL_LLM, apiKey: fakeKey('instVlm') })
  const c = await createModelSettings(table, cred, false)
  assert.equal(c.settings.resolve().defaultModel, 'm2')
  assert.equal(c.vlmSettings.resolve().useTextService, false)
  // save() 的返回值与紧随其后的 resolve() 一致
  const saved = await c.settings.save({ defaultModel: 'm3' })
  assert.deepEqual(saved, c.settings.resolve())
})

await test('坏表记录只净化不崩溃：未知类型/越界值回落默认', async () => {
  const table = makeTable({
    llm: { baseURL: 123, defaultModel: 5, models: 'x', tlsMode: 'off', userAgentMode: 'curl', timeoutSeconds: 'oops', apiKeyURL: 7, extra: true },
    vlm: { baseURL: 'javascript:alert(1)', timeoutSeconds: 5, reasoningEffort: 'turbo', useTextService: 'no', tlsMode: 1 },
  })
  const cred = makeCredentials({ [CREDENTIAL_REFS.llm]: fakeKey('badRecord') })
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  const r = settings.resolve()
  assert.equal(r.baseURL, LOCAL_LLM)
  assert.equal(r.defaultModel, '')
  assert.deepEqual(r.models, [])
  assert.equal(r.tlsMode, 'verify')
  assert.equal(r.userAgentMode, 'runtime')
  assert.equal(r.timeoutSeconds, 180)
  assert.equal(r.apiKey, '', '损坏的绑定不能带出密钥')
  const v = vlmSettings.resolve()
  assert.equal(v.baseURL, '')
  assert.equal(v.timeoutSeconds, 120)
  assert.equal(v.reasoningEffort, 'auto')
  assert.equal(v.useTextService, true)
  assert.equal(v.tlsMode, 'verify')
  // 用坏记录做一次保存：未知字段全部丢弃
  await settings.save({ apiKey: MASK })
  const stored = table.get('llm')
  assert.deepEqual(Object.keys(stored).sort(), ['baseURL', 'defaultModel', 'models', 'tlsMode', 'userAgentMode'].filter((k) => k in stored).sort())
  assert.equal('extra' in stored, false)
  assert.equal('apiKeyURL' in stored, false)
})

await test('非对象表值/读取抛错：按空记录处理', async () => {
  const table = makeTable({ llm: 'garbage', vlm: [1, 2, 3] })
  const cred = makeCredentials()
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  assert.equal(settings.resolve().baseURL, LOCAL_LLM)
  assert.equal(vlmSettings.resolve().useTextService, true)
  const throwing = { get() { throw new Error('boom') }, async put() {} }
  const ok = await createModelSettings(throwing, cred, false)
  assert.equal(ok.settings.resolve().baseURL, LOCAL_LLM)
})

await test('凭据读取抛错/返回裸字符串：按未配置或值处理', async () => {
  const table = makeTable({ llm: { baseURL: LOCAL_LLM, apiKeyURL: LOCAL_LLM }, vlm: { baseURL: LOCAL_ALT, apiKeyURL: LOCAL_ALT } })
  const key = fakeKey('rawString')
  const cred = {
    async resolve(ref) {
      if (ref === CREDENTIAL_REFS.llm) throw new Error('credential backend down')
      return key
    },
    async set() {}, async unset() {},
  }
  const { settings, vlmSettings } = await createModelSettings(table, cred, false)
  assert.equal(settings.resolve().apiKey, '')
  assert.equal(vlmSettings.resolve().apiKey, key)
})

// ───────────────────────────── 失败回滚 / 并发 ─────────────────────────────
await test('保存失败：写表出错后本实例回读现值，不残留半套状态', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key1 = fakeKey('fail1')
  await settings.save({ baseURL: LOCAL_LLM, apiKey: key1 })
  table.failNextPut = 1
  await assert.rejects(() => settings.save({ baseURL: LOCAL_ALT, apiKey: fakeKey('fail2') }), /synthetic put failure/)
  assert.equal(settings.resolve().baseURL, LOCAL_LLM)
  assert.equal(settings.resolve().apiKey, key1)
  assert.equal(table.get('llm').baseURL, LOCAL_LLM)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key1)
})

await test('保存失败：credentials.set 失败后绝不出现「新地址+旧密钥」或半绑定', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const key1 = fakeKey('setfail1'); const key2 = fakeKey('setfail2')
  await settings.save({ baseURL: LOCAL_LLM, apiKey: key1 })
  cred.failNextSet = 1
  await assert.rejects(() => settings.save({ baseURL: LOCAL_ALT, apiKey: key2 }), /synthetic set failure/)
  const stored = table.get('llm')
  assert.equal(stored.baseURL, LOCAL_ALT)
  assert.equal(stored.apiKeyURL, undefined, '表里不能留下指向新地址的绑定')
  assert.equal(settings.resolve().apiKey, '', '本次实例刷新后不得沿用旧密钥')
  assert.equal(settings.resolve().baseURL, LOCAL_ALT)
  assert.equal(cred.map.get(CREDENTIAL_REFS.llm), key1, '旧密钥仍在凭据里但已无绑定，无法被当前地址使用')
  // 之后一次成功的保存可恢复
  const r = await settings.save({ apiKey: key2 })
  assert.equal(r.apiKey, key2)
})

await test('保存失败：credentials.unset 失败后不写入新绑定', async () => {
  const table = makeTable(); const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  await settings.save({ baseURL: LOCAL_LLM, apiKey: fakeKey('unsetfail1') })
  cred.failNextUnset = 1
  await assert.rejects(() => settings.save({ baseURL: LOCAL_ALT }), /synthetic unset failure/)
  const stored = table.get('llm')
  assert.equal(stored.baseURL, LOCAL_ALT)
  assert.equal(stored.apiKeyURL, undefined)
  assert.equal(settings.resolve().apiKey, '')
  // 用旧地址重新保存（不提供密钥）：旧密钥不得复活
  const r = await settings.save({ baseURL: LOCAL_LLM })
  assert.equal(r.apiKey, '')
  assert.equal(cred.map.has(CREDENTIAL_REFS.llm), false)
})

await test('并发 save 串行执行（table.put 不重叠），最终状态一致', async () => {
  const table = makeTable(); table.putDelayMs = 5
  const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const keyA = fakeKey('concA'); const keyB = fakeKey('concB')
  const p1 = settings.save({ baseURL: LOCAL_LLM, apiKey: keyA, defaultModel: 'first' })
  const p2 = settings.save({ baseURL: LOCAL_ALT, apiKey: keyB, defaultModel: 'second' })
  const p3 = settings.save({ defaultModel: 'third' })
  const [r1, r2, r3] = await Promise.all([p1, p2, p3])
  assert.equal(table.maxInFlight, 1, '保存之间不得并发重叠')
  assert.equal(r1.defaultModel, 'first')
  assert.equal(r2.baseURL, LOCAL_ALT)
  assert.equal(r2.apiKey, keyB)
  assert.equal(r3.baseURL, LOCAL_ALT)
  assert.equal(r3.apiKey, keyB, '第三次保存不给密钥，沿用第二次的绑定')
  assert.equal(r3.defaultModel, 'third')
  const c = await createModelSettings(table, cred, false)
  assert.equal(c.settings.resolve().defaultModel, 'third')
  assert.equal(c.settings.resolve().apiKey, keyB)
  assert.equal(c.settings.resolve().baseURL, LOCAL_ALT)
})

await test('并发 save 中一个被拒不影响后续调用', async () => {
  const table = makeTable(); table.putDelayMs = 2
  const cred = makeCredentials()
  const { settings } = await createModelSettings(table, cred, false)
  const p1 = settings.save({ baseURL: REMOTE }) // 离线 → 拒绝
  const p2 = settings.save({ defaultModel: 'after-reject' })
  await rejects400(() => p1, 'queued invalid save')
  const r2 = await p2
  assert.equal(r2.defaultModel, 'after-reject')
  assert.equal(table.get('llm').defaultModel, 'after-reject')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.log('failed: ' + failures.join(' | '))
  process.exitCode = 1
}
