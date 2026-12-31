import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLLM } from './llm.js'
import { createBooru, createViking } from './services.js'
import { createRuleStore, validateRules } from './rule-store.js'
import { validateOutput, validateTask, compileResultLayout, repairInstruction, normalizeParams, wantsLayout, wantsPlainDescription } from './output.js'
import { bboxInstruction, bboxTargetSize } from './moss-bbox.js'
import { cleanNibbles, nibblesCheck } from './nibbles.js'
import { buildUser, buildSystem, finalizeText, stripForbidden, stripQualityAndSafety } from './engine.js'
import { reviewPrompt } from './prompt-quality.js'
import { COMPOSITION_MODES, resolveComposition } from './art-direction.js'
import { createPromptRuntime } from './runtime.js'
import { cleanMossCaption, planMossCaption, reviewMossCaption } from './moss-fidelity.js'
import { buildPromptPlan } from './prompt-plan.js'

const rules = JSON.parse(readFileSync(new URL('./rules.json', import.meta.url)))
const compositionLibrary = JSON.parse(readFileSync(new URL('./composition-library.json', import.meta.url)))
const compositionLedger = JSON.parse(readFileSync(new URL('./composition-ledger.json', import.meta.url)))
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)))
const close = (server) => new Promise((r) => { server.closeAllConnections?.(); server.close(r) })

test('Layout intent detector rejects negatives and ordinary prepositional phrases', () => {
  for (const brief of ['使用 Layout JSON', 'two people, use Layout JSON', '输出 Layout JSON']) {
    assert.equal(wantsLayout({ brief }), true, `explicit Layout request: ${brief}`)
  }
  for (const brief of [
    '不要使用 Layout',
    '不要按 Layout 排版',
    '请不要按 Layout 输出',
    '不要按照 Layout 输出',
    "don't use layout",
    'avoid using layout',
    'a garden in layout of flowers',
    'a garden as layout inspiration',
    'a woman in a garden with layout of flowers',
  ]) {
    assert.equal(wantsLayout({ brief }), false, `not a Layout request: ${brief}`)
  }
  assert.equal(wantsLayout({ brief: 'use Layout JSON', layout: false }), false, 'explicit false flag takes priority')
})

test('MOSS generation Prompt Plan honors an explicit Layout request', async () => {
  const llmCalls = []
  const moss = 'A silver-haired librarian in a long cream dress sits behind a wooden desk, turning the page of an open book. Warm window lighting falls across her hands and the book, with tall walnut shelves softly blurred in the background.'
  const runtime = createPromptRuntime({
    config: { llm: { temperature: {} }, vlm: { enabled: false, temperature: 0.3 }, wd14: { enabled: false } },
    rules,
    ruleStore: { warning: '' },
    cabinet: { select: () => [] },
    llm: { async chat(request) { llmCalls.push(request); return { text: JSON.stringify({ positive: moss, params: {}, notes: [] }), model: 'text-mock', ms: 1 } } },
    vlm: { async chat() { throw new Error('unexpected VLM call') } },
    booru: { search: async () => [], verify: async () => [], related: async () => [], posts: async () => [], wiki: async () => ({}), probe: async () => ({ ok: true }) },
    viking: { find: async () => ({ ok: true }), probe: async () => [] },
    resolveVlmSettings: () => ({ defaultModel: 'vlm-mock', useTextService: true, reasoningEffort: 'low', timeoutSeconds: 30 }),
  })
  const result = await runtime.calls.compose({ family: 'moss', mode: 'gen', brief: 'Two people, use Layout JSON', artIntensity: 'emphasis' })
  assert.equal(llmCalls.length, 1, 'Prompt Plan must not add a model call')
  assert.match(llmCalls[0].system, /【工作台提示计划】场景=layout/)
  assert.match(llmCalls[0].system, /本轮不设普通正文软预算；Layout 独立/)
  assert.equal(result.validation?.valid, true)
})

test('MOSS iterate explicit Layout opt-out and prose conversion override an existing Layout JSON', async () => {
  const oldLayout = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] }] })
  const feedbacks = [
    ['explicit Layout negative', '不要使用 Layout', {}],
    ['explicit prose conversion', '转换为普通英文描述', { lockLayout: false }],
  ]
  for (const [label, feedback, extra] of feedbacks) {
    const llmCalls = []
    const runtime = createPromptRuntime({
      config: { llm: { temperature: {} }, vlm: { enabled: false, temperature: 0.3 }, wd14: { enabled: false } },
      rules,
      ruleStore: { warning: '' },
      cabinet: { select: () => [] },
      llm: { async chat(request) {
        llmCalls.push(request)
        return { text: JSON.stringify({ positive: 'A woman reads by a quiet window.', params: {}, notes: [] }), model: 'text-mock', ms: 1 }
      } },
      vlm: { async chat() { throw new Error('unexpected VLM call') } },
      booru: { search: async () => [], verify: async () => [], related: async () => [], posts: async () => [], wiki: async () => ({}), probe: async () => ({ ok: true }) },
      viking: { find: async () => ({ ok: true }), probe: async () => [] },
      resolveVlmSettings: () => ({ defaultModel: 'vlm-mock', useTextService: true, reasoningEffort: 'low', timeoutSeconds: 30 }),
    })
    const result = await runtime.calls.compose({
      family: 'moss', mode: 'iterate', positive: oldLayout, feedback, params: { size: '1024x1024' }, ...extra,
    })
    assert.equal(llmCalls.length, 1, `${label} must not add a model call`)
    assert.match(llmCalls[0].system, /【工作台提示计划】场景=unknown；艺术强度=balanced；普通正文软目标约 450 个应用估算 token，仅作告警。/)
    assert.equal(result.validation?.valid, true, `${label} should accept the unlocked prose result`)
  }
})

test('MOSS locked Layout conflicts with an explicit opt-out before calling a model', async () => {
  const positive = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] }] })
  let calls = 0
  const runtime = createPromptRuntime({
    config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
    rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
    llm: { async chat() { calls++; throw new Error('a conflict must not call the model') } },
    vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
  })
  for (const extra of [{}, { layout: true }, { layout: false }]) {
    await assert.rejects(runtime.calls.compose({
      family: 'moss', mode: 'iterate', positive, lockLayout: true, feedback: '不要使用 Layout', ...extra,
    }), (error) => error.status === 400 && /关闭 Layout 锁定/.test(error.message))
  }
  assert.equal(calls, 0, 'all conflicts must be reported before any model call')
})

test('MOSS 按/按照 Layout negatives honor opt-out without changing the geometry-lock policy', async () => {
  const positive = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] }] })
  for (const feedback of ['不要按 Layout 排版', '请不要按 Layout 输出', '不要按照 Layout 输出']) {
    for (const lockLayout of [true, false]) {
      const requests = []
      const runtime = createPromptRuntime({
        config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
        rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
        llm: { async chat(request) {
          requests.push(request)
          return { text: JSON.stringify({ positive: 'A woman reads by a quiet window.', params: {}, notes: [] }), model: 'mock', ms: 1 }
        } },
        vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
      })
      const payload = { family: 'moss', mode: 'iterate', positive, feedback, lockLayout }
      if (lockLayout) {
        await assert.rejects(runtime.calls.compose(payload), (error) => error.status === 400 && /关闭 Layout 锁定/.test(error.message))
        assert.equal(requests.length, 0, 'locked opt-out conflicts must not call a model')
      } else {
        const result = await runtime.calls.compose(payload)
        assert.equal(requests.length, 1, 'unlocked opt-out uses only its existing first call')
        assert.equal(result.validation.valid, true)
        assert.equal(result.length.softTargetMax, 450)
        assert.doesNotMatch(requests[0].system, /【延续原 Layout 形态】|【保持 Layout 几何】|【保留 Layout 原标签】/)
      }
    }
  }
})

test('MOSS Layout style exclusions do not opt out or conflict with geometry locks', async () => {
  const layout = { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] }] }
  for (const feedback of [
    '按 Layout 输出，不要按 Layout 的默认风格',
    '使用 Layout 输出，但不要按 Layout 默认的字号层级',
    '按 Layout 输出海报，不要按 Layout 默认模板的标题',
    '不要按 Layout 的默认风格，按 Layout 输出',
  ]) {
    for (const lockLayout of [true, false]) {
      const requests = []
      const runtime = createPromptRuntime({
        config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
        rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
        llm: { async chat(request) {
          requests.push(request)
          return { text: JSON.stringify({ positive: layout, params: {}, notes: [] }), model: 'mock', ms: 1 }
        } },
        vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
      })
      const result = await runtime.calls.compose({ family: 'moss', mode: 'iterate', positive: JSON.stringify(layout), feedback, lockLayout })
      assert.equal(requests.length, 1, 'style exclusions must not produce a false 400 or extra repair call')
      assert.equal(result.validation.valid, true)
      assert.ok(Array.isArray(JSON.parse(result.positive).items))
      assert.equal(result.length.softTargetMax, undefined)
      assert.match(requests[0].system, /【工作台提示计划】场景=layout/)
      assert.match(requests[0].system, /本轮不设普通正文软预算；Layout 独立/)
    }
  }
})

test('MOSS base text cues preserve explicit copy in actual requests without promoting unrelated quotes', async () => {
  const placeholder = rules.families.moss.rules.find((rule) => rule.startsWith('【写真实文案，不写占位符】'))
  for (const [brief, literal, keep] of [
    ['a poster that says "OPEN NOW"', 'OPEN NOW', true],
    ['a poster with the words "HELLO WORLD"', 'HELLO WORLD', true],
    ['a poster with text "SALE"', 'SALE', true],
    ['a chalkboard with writing "MENU"', 'MENU', true],
    ['a bottle with a label "COLA"', 'COLA', true],
    ['A woman\'s sign reads "OPEN" beside another woman\'s desk.', 'OPEN', true],
    ['a sign saying "OPEN"', 'OPEN', true],
    ['a neon sign with "OPEN"', 'OPEN', true],
    ['the sign shows "OPEN"', 'OPEN', true],
    ['a sign displaying "OPEN"', 'OPEN', true],
    ['a neon sign that spells "OPEN"', 'OPEN', true],
    ['a poster titled "HELLO"', 'HELLO', true],
    ['a poster captioned "HELLO"', 'HELLO', true],
    ['a painting titled "Sunrise"', 'Sunrise', true],
    ['a poster with no text; a bottle with a label "COLA"', 'COLA', true],
    ['a poster design with no text', '', false],
    ['a book cover with no lettering', '', false],
    ['a girl at a signing desk', '', false],
    ['a woman reads a letter', '', false],
    ['a man says hello to a friend', '', false],
    ['a man says "HELLO" to a friend', '', false],
    ['an instruction that says "turn left"', '', false],
  ]) {
    const requests = []
    const runtime = createPromptRuntime({
      config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
      rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
      llm: { async chat(request) {
        requests.push(request)
        const positive = literal ? `A scene in soft window light. A small sign reads "${literal}".` : 'A quiet scene in soft window light.'
        return { text: JSON.stringify({ positive, params: {}, notes: [] }), model: 'mock', ms: 1 }
      } },
      vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
    })
    const result = await runtime.calls.compose({ family: 'moss', mode: 'gen', brief, artIntensity: 'base' })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].system.includes(placeholder), keep, brief)
    assert.ok(requests[0].user.includes(brief), 'the user source is never trimmed')
    if (literal) assert.ok(result.positive.includes(literal), 'the exact requested text remains in the result')
    assert.equal(result.validation.valid, true)
  }
})

test('MOSS text scope separates spaced dash and slash only before a new object', async () => {
  const placeholder = rules.families.moss.rules.find((rule) => rule.startsWith('【写真实文案，不写占位符】'))
  for (const separator of ['—', '/']) {
    for (const [brief, literal, keep] of [
      [`a poster with no text ${separator} a sign reads "OPEN"`, 'OPEN', true],
      [`a poster with text "no text ${separator} a sign reads OPEN"`, `no text ${separator} a sign reads OPEN`, true],
      [`a poster with no text ${separator} no lettering`, '', false],
      [`an instruction with no text ${separator} a woman says "HELLO"`, '', false],
    ]) {
      for (const artIntensity of ['base', 'balanced', 'emphasis']) {
        const requests = []
        const runtime = createPromptRuntime({
          config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
          rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
          llm: { async chat(request) {
            requests.push(request)
            const positive = literal ? `A quiet scene. A small sign reads "${literal}".` : 'A quiet scene in soft window light.'
            return { text: JSON.stringify({ positive, params: {}, notes: [] }), model: 'mock', ms: 1 }
          } },
          vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
        })
        const result = await runtime.calls.compose({ family: 'moss', mode: 'gen', brief, artIntensity })
        assert.equal(requests.length, 1, 'local scope does not change the call policy')
        assert.equal(requests[0].system.includes(placeholder), keep || artIntensity !== 'base', brief)
        assert.ok(requests[0].user.includes(brief), 'preserve the entire supplied source')
        if (literal) assert.ok(result.positive.includes(literal), 'preserve the exact requested copy')
        assert.equal(result.validation.valid, true)
      }
    }
  }
})

test('MOSS geometry unlock retains the Layout contract and its independent budget', async () => {
  const layout = { width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] }] }
  for (const shouldReturnLayout of [true, false]) {
    const requests = []
    const moved = structuredClone(layout)
    moved.items[0].bbox = [200, 100, 900, 900]
    const runtime = createPromptRuntime({
      config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
      rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
      llm: { async chat(request) {
        requests.push(request)
        return { text: JSON.stringify({ positive: shouldReturnLayout ? moved : 'A woman reads by a quiet window.', params: {}, notes: [] }), model: 'mock', ms: 1 }
      } },
      vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
    })
    const payload = { family: 'moss', mode: 'iterate', positive: JSON.stringify(layout), lockLayout: false,
      feedback: 'Move the character to the right.', params: { size: '1024x1024' } }
    if (shouldReturnLayout) {
      const result = await runtime.calls.compose(payload)
      assert.equal(requests.length, 1)
      assert.equal(result.validation.valid, true)
      assert.ok(Array.isArray(JSON.parse(result.positive).items), 'the result is still a Layout')
      assert.equal(result.length.softTargetMax, undefined)
      assert.equal(result.length.softWarn, undefined)
    } else {
      await assert.rejects(runtime.calls.compose(payload), (error) => error.status === 502 && /Layout/.test(error.message))
      assert.ok(requests.length >= 1 && requests.length <= 9, 'use only the existing repair allowance')
    }
    assert.match(requests[0].system, /【延续原 Layout 形态】/)
    assert.match(requests[0].system, /本轮不设普通正文软预算；Layout 独立/)
    assert.doesNotMatch(requests[0].system, /【保持 Layout 几何】/)
  }
})

test('MOSS Layout opt-out drops Layout-only copy instructions but preserves authorized literals', async () => {
  const positive = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.', meta: ['@ink_style', '(soft_light:1.2)', '<lora:glass_style:0.7>'] },
    items: [{ label: 'character', caption: 'A woman reads.', bbox: [100, 100, 800, 900] },
      { label: 'text', caption: 'A small label.', text: 'OPEN', bbox: [100, 10, 400, 90] }] })
  for (const text of ['OPEN', 'CLOSED']) {
    const requests = []
    const runtime = createPromptRuntime({
      config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
      rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
      llm: { async chat(request) {
        requests.push(request)
        return { text: JSON.stringify({ positive: `A woman reads by a quiet window. A small sign reads ${text}.`, params: {}, notes: [] }), model: 'mock', ms: 1 }
      } },
      vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
    })
    const feedback = text === 'OPEN' ? '不要使用 Layout；保留画内文字 OPEN，其余触发词和权重保留。'
      : '不要使用 Layout；把画内文字 OPEN 改成 CLOSED，其余触发词和权重保留。'
    const result = await runtime.calls.compose({ family: 'moss', mode: 'iterate', positive, feedback, lockLayout: false })
    assert.equal(requests.length, 1)
    assert.doesNotMatch(requests[0].system + '\n' + requests[0].user, /【保留 Layout 原标签】|【延续原 Layout 形态】|【保持 Layout 几何】/)
    for (const literal of ['@ink_style', '(soft_light:1.2)', '<lora:glass_style:0.7>', text]) {
      assert.ok(result.positive.includes(literal), `preserve the authorized literal ${literal}`)
    }
    if (text === 'CLOSED') assert.doesNotMatch(result.positive, /\bOPEN\b/, 'do not restore the explicitly replaced text')
    assert.equal(result.validation.valid, true)
    assert.equal(result.length.softTargetMax, 450)
  }
})

test('MOSS scene soft budgets warn only after the final result without extra calls or truncation', async () => {
  const prose = (count) => Array.from({ length: count }, (_,i) => `surface${i}`).join(' ') + '.'
  const cases = [
    { brief: 'still life', words: 370, target: 450, warn: true },
    { brief: 'two people', words: 370, target: 900, warn: false },
    { brief: 'two people', words: 700, target: 900, warn: true },
    { brief: 'still life', words: 150, target: 450, warn: false },
  ]
  for (const entry of cases) {
    let calls = 0
    const positive = prose(entry.words)
    const runtime = createPromptRuntime({
      config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
      rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
      llm: { async chat() { calls++; return { text: JSON.stringify({ positive, params: rules.families.moss.params, notes: [] }), model: 'mock', ms: 1 } } },
      vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
    })
    const result = await runtime.calls.compose({ family: 'moss', mode: 'gen', brief: entry.brief })
    assert.equal(calls, 1)
    assert.equal(result.positive, positive)
    assert.equal(result.length.softTargetMax, entry.target)
    assert.equal(result.length.softWarn, entry.warn)
    assert.equal(result.notes.some((note) => /场景软目标/.test(note)), entry.warn)
    assert.equal(result.validation.valid, true)
  }
})

test('MOSS Layout stays independent from the ordinary result soft budget', async () => {
  const positive = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: Array.from({ length: 370 }, (_,i) => `surface${i}`).join(' ') + '.' },
    items: [{ label: 'object', caption: 'A glass vase.', bbox: [100, 100, 800, 900] }] })
  let calls = 0
  const runtime = createPromptRuntime({
    config: { llm: { temperature: {} }, vlm: { enabled: false }, wd14: { enabled: false } },
    rules, ruleStore: { warning: '' }, cabinet: { select: () => [] },
    llm: { async chat() { calls++; return { text: JSON.stringify({ positive, params: rules.families.moss.params, notes: [] }), model: 'mock', ms: 1 } } },
    vlm: { async chat() { throw new Error('unexpected VLM') } }, booru: {}, viking: {}, resolveVlmSettings: () => ({}),
  })
  const result = await runtime.calls.compose({ family: 'moss', mode: 'gen', brief: 'use Layout JSON' })
  assert.equal(calls, 1)
  assert.equal(result.length.softTargetMax, undefined)
  assert.equal(result.length.softWarn, undefined)
  assert.equal(result.notes.some((note) => /场景软目标/.test(note)), false)
  assert.equal(result.validation.valid, true)
})

test('changing model URL does not send the existing key to the new service', async () => {
  const seen = []
  const server = createServer((req, res) => { seen.push(req.headers.authorization); res.end('{"data":[{"id":"test-model"}]}') })
  const address = await listen(server)
  try {
    const llm = createLLM({ baseURL: address + '/v1', apiKey: 'FAKE_EXISTING_KEY' })
    await llm.listModels()
    await llm.listModels({ baseURL: address + '/other' })
    await llm.listModels({ baseURL: address + '/other', apiKey: 'FAKE_TEMP_KEY' })
    assert.deepEqual(seen, ['Bearer FAKE_EXISTING_KEY', undefined, 'Bearer FAKE_TEMP_KEY'])
  } finally { await close(server) }
})

test('disabled optional services perform no network requests', async () => {
  const booru = createBooru({ enabled: false, baseURL: 'http://127.0.0.1:1' })
  assert.deepEqual(await booru.search('tag', 1), [])
  assert.deepEqual(await booru.verify(['tag']), [])
  assert.deepEqual(await booru.related('tag'), [])
  assert.deepEqual(await booru.posts('tag'), [])
  assert.equal((await booru.wiki('tag')).disabled, true)
  assert.equal((await booru.probe()).disabled, true)
  const viking = createViking({ enabled: false, instances: [{ name: 'test', baseURL: 'http://127.0.0.1:1' }] })
  assert.equal((await viking.find({ query: 'tag' })).disabled, true)
  assert.equal((await viking.probe())[0].disabled, true)
})

test('Danbooru requests actually traverse the configured proxy tunnel', async () => {
  let tunnels = 0
  const sockets = new Set()
  const upstream = createServer((_req, res) => res.end('[{"name":"long_hair","post_count":10,"category":0}]'))
  const address = await listen(upstream)
  const proxy = createServer()
  proxy.on('connect', (req, client, head) => {
    tunnels++
    const [host, port] = req.url.split(':')
    const socket = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) socket.write(head)
      client.pipe(socket); socket.pipe(client)
    })
    sockets.add(client); sockets.add(socket)
    socket.on('error', () => client.destroy())
  })
  const proxyAddress = await listen(proxy)
  try {
    const tags = await createBooru({ baseURL: address, proxy: proxyAddress }).search('long_hair', 1)
    assert.equal(tags[0].name, 'long_hair')
    assert.equal(tunnels, 1)
  } finally {
    for (const socket of sockets) socket.destroy()
    await close(proxy); await close(upstream)
  }
})

test('rules refresh, reject invalid saves, preserve bind inode and recover from backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-lab-rules-'))
  const file = join(dir, 'rules.json'), backups = join(dir, 'backups')
  try {
    writeFileSync(file, JSON.stringify(rules))
    const store = createRuleStore({ readPath: file, writePath: file, backupDir: backups })
    const changed = structuredClone(rules)
    changed.families.anima.label = 'Changed on host'
    writeFileSync(file, JSON.stringify(changed))
    assert.equal(store.refresh().families.anima.label, 'Changed on host')
    const before = readFileSync(file, 'utf8'), inode = statSync(file).ino
    const badStyle = structuredClone(rules)
    badStyle.families.anima.modeStyle.gen = 'constructor'
    assert.throws(() => validateRules(badStyle), /缺失风格档/)
    const badBlock = structuredClone(rules)
    badBlock.families.anima.sharedBlocks = ['__proto__']
    assert.throws(() => validateRules(badBlock), /缺失共享块/)
    assert.throws(() => store.save({ families: { bad: { kind: 'invalid' } } }))
    assert.equal(readFileSync(file, 'utf8'), before)
    const saved = store.save(rules)
    assert.equal(statSync(file).ino, inode)
    assert.equal(JSON.parse(readFileSync(saved.backup)).families.anima.label, 'Changed on host')
    writeFileSync(file, '{broken')
    assert.equal(store.refresh().families.anima.label, 'Anima')
    assert.match(store.warning, /上次有效/)
    const recovered = createRuleStore({ readPath: file, writePath: file, backupDir: backups })
    assert.equal(recovered.refresh().families.anima.label, 'Changed on host')
    assert.match(recovered.warning, /规则文件无效/)
    assert.throws(() => validateRules({ ...rules, families: { ...rules.families, anima: { ...rules.families.anima, sharedBlocks: ['missing'] } } }))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Nibbles lint separates hard errors from non-blocking advisories', () => {
  const valid = nibblesCheck('An anime illustration by [@artist one::1.3] with a blue dress. [bbox:0,0,500,1000] person;')
  assert.equal(valid.valid, true)
  assert.deepEqual(valid.errors, [])
  assert.equal(valid.metrics.weightCount, 1)
  const advisory = nibblesCheck('portrait, full body, boots, [soft light::-0.8], [blue dress::1.9]')
  assert.equal(advisory.valid, true)
  assert.deepEqual(advisory.errors, [])
  assert.deepEqual(advisory.issues, [])
  assert.ok(advisory.advisories.some((item) => /负权重/.test(item)))
  assert.ok(advisory.advisories.some((item) => /权重超过 1.8/.test(item)))
  const artists = nibblesCheck('@a and @b in 2025, @c, @d, @e, @f, @g')
  assert.equal(artists.metrics.artistCount, 7)
  assert.ok(artists.advisories.some((item) => /画师超过 5/.test(item)))
  const hard = nibblesCheck('best quality, low quality, [hat:1.2], no watermark, [x::2.7]')
  assert.equal(hard.valid, false)
  assert.ok(hard.errors.some((item) => /质量档/.test(item)))
  assert.ok(hard.errors.some((item) => /单冒号/.test(item)))
  assert.ok(hard.errors.some((item) => /否定排斥词/.test(item)))
  assert.ok(hard.errors.some((item) => /2.5/.test(item)))
  assert.equal(nibblesCheck('「best quality, low quality」').valid, true)
})

test('Nibbles cleanup and output validation expose advisories without retry errors', () => {
  assert.equal(cleanNibbles('artist:yoneyama_mai, [blue_hair::1.5], (soft_light:1.2)'), '@yoneyama mai, [blue_hair::1.5], soft light')
  const family = rules.families.nibbles
  const result = validateOutput('portrait, skirt, boots, [hat::1.9]', family)
  assert.equal(result.valid, true)
  assert.ok(result.advisories.length > 0)
  assert.deepEqual(result.issues, [])
  const invalid = validateOutput('artist:yoneyama_mai, [hat:1.2]', family)
  assert.equal(invalid.valid, false)
  assert.ok(invalid.issues.some((item) => /artist/.test(item)))
})

test('real malformed output samples and empty task inputs are detected', () => {
  assert.equal(validateOutput('1girl, solo, white shirt, reading, window', rules.families.anima).valid, false)
  assert.equal(validateOutput('白衬衫，窗边，读书。\nThe woman reads a book. Warm light falls on her shirt.', rules.families.anima).valid, false)
  assert.equal(validateOutput('1girl, solo, white shirt,\nThe woman reads an open book. Warm sunlight falls across the quiet room.', rules.families.anima).valid, true)
  assert.equal(validateOutput('1girl, solo, white shirt,\nThe woman reads an open book. Warm sunlight falls across the quiet room. She sits beside a window. The room has wooden walls.', rules.families.anima).valid, false)
  assert.equal(validateOutput('...', rules.families.krea2).unusable, true)
  assert.throws(() => validateTask({ mode: 'refine', draft: 'wrong field' }))
  assert.throws(() => validateTask({ mode: 'iterate', positive: 'some text', feedback: '' }))
  assert.throws(() => validateTask({ engine: 'wd14', path: '/images/../etc/file' }, true))
  assert.equal(validateOutput('A sign displays "你好" above the doorway.', rules.families.krea2).valid, true)
  assert.equal(validateOutput('A full-body eye-level caption of a woman painting.', rules.families.moss).valid, false)
  assert.equal(validateOutput('A sign displays "A caption of a woman painting" above the doorway.', rules.families.moss).valid, true)
  assert.equal(validateOutput('{"summary":{"caption":"A cup on a table."},"bbox_coord_space":"abs_centralized","bbox_format":"yxyx","items":[{"label":"object","caption":"A red cup.","bbox":[-256,-256,256,256]}]}', rules.families.moss).valid, true)
})

test('Layout compilation is shared by all completed output paths', () => {
  const result = { positive: JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A cup on a table.', meta: [], canvas: 'single' }, items: [{ label: 'object', caption: 'A red cup.', bbox: [0, 0, 512, 512] }] }), params: {}, notes: [] }
  compileResultLayout(result, rules.families.moss)
  assert.equal(JSON.parse(result.positive).bbox_coord_space, 'abs_centralized')
  assert.equal(result.params.size, '1024x1024')
  assert.throws(() => compileResultLayout({ positive: '{"positive":"nested envelope"}', params: {}, notes: [] }, rules.families.moss), /Layout/)
  assert.equal(validateOutput('{"type":"layout","elements":[]}', rules.families.moss).valid, false)
  assert.match(buildUser({ familyKind: 'NL+layout', brief: 'A cup.' }, 'gen'), /summary.*items/)
})

test('all families receive spatial and art rules while keeping their output language and user intent', () => {
  for (const family of Object.values(rules.families)) {
    const system = buildSystem(family, 'gen', rules)
    assert.match(system, /动作、接触与空间精度/)
    assert.match(system, /艺术构图、光色与材质/)
    assert.doesNotMatch(system, /每帧只给 1 个主导动作|末段必为情绪收尾|男性角色统一最简配色/)
  }
  const tags = buildUser({ familyKind: 'tag', brief: 'A violinist.', composition: 'diagonal' }, 'gen')
  assert.match(tags, /本族只输出短标签/)
  assert.match(tags, /构图偏好「对角动势」/)
  const preserve = buildUser({ familyKind: 'NL', source: 'Centered watercolor portrait.', composition: 'preserve' }, 'refine')
  assert.match(preserve, /保留原有主体位置、景别、机位/)
  assert.match(preserve, /保留用户明确要求的非现实结构/)
})

test('covering guidance is conditional, preserves material choices and respects mode and family', () => {
  for (const family of Object.values(rules.families)) {
    for (const mode of ['gen', 'refine', 'iterate', 'reverse']) {
      const request = buildUser({ familyKind: family.kind }, mode)
      assert.match(request, /覆盖物、被覆盖部位或物体、覆盖范围、已知透光程度和最终可见形态/)
      assert.match(request, /仅对本次场景中有依据且影响画面的关系应用/)
      assert.match(request, /未明确的属性保留未指定状态/)
      assert.match(request, /不透明覆盖区域按可见的外层形状/)
      assert.match(request, /保留指定颜色、材质、印花、网孔、破损、开口、透明效果和非现实设定/)
      assert.match(request, /精简时保留覆盖范围、内外层次与可见程度/)
      assert.match(request, /透过布料可见的皮肤或轮廓仍属于被包覆区域/)
      assert.match(request, /交叉核对标签和正文的覆盖范围、露出区域与透光描述一致/)
      assert.doesNotMatch(request, /丝袜|脚趾|stockings|toes/i)
      if (family.kind === 'tag') assert.match(request, /相邻短标签表达/)
      else assert.match(request, /完整短句绑定到对应主体/)
      if (mode === 'reverse') assert.match(request, /反推的覆盖关系仅依据图像中可辨认的信息或已有反推结果/)
      if (mode === 'iterate') assert.match(request, /覆盖关系的实质调整以本轮反馈为范围/)
    }
  }
})

test('composition library stays aligned with runtime modes and audited positive-only samples', () => {
  const expectedCounts = {
    centered_symmetry: 27,
    vertical_split: 6,
    radial_focus: 42,
    editorial_poster: 28,
    collage_panels: 10,
    framed_depth: 10,
    negative_space: 15,
    diagonal_force: 24,
    scale_contrast: 5,
    edge_crop: 10,
    repeat_rhythm: 4,
    horizontal_bands: 3,
  }
  assert.equal(compositionLibrary.audit.totalWorks, 317)
  assert.equal(compositionLibrary.negativeWordsAllowed, false)
  assert.equal(compositionLibrary.families.length, 12)
  assert.equal(compositionLedger.length, 317)
  assert.equal(new Set(compositionLedger.map((work) => work.index)).size, 317)
  assert.equal(new Set(compositionLedger.map((work) => work.id)).size, 317)
  assert.ok(compositionLedger.every((work) => work.negativeWordsAllowed === false))
  assert.deepEqual(Object.keys(expectedCounts).sort(), compositionLibrary.families.map((family) => family.key).sort())

  const ledgerById = new Map(compositionLedger.map((work) => [work.id, work]))
  const sampleIndexes = new Set()
  const sampleIds = new Set()
  let dominantCount = 0
  let sampleCount = 0
  for (const family of compositionLibrary.families) {
    assert.ok(Object.hasOwn(COMPOSITION_MODES, family.key))
    assert.equal(family.evidence.negativeWordsAllowed, false)
    assert.equal(family.evidence.ledgerCount, expectedCounts[family.key])
    assert.equal(family.evidence.sampleCount, family.samples.length)
    assert.equal(COMPOSITION_MODES[family.key].instruction, family.instruction)
    dominantCount += family.evidence.ledgerCount
    sampleCount += family.samples.length
    for (const sample of family.samples) {
      assert.ok(Number.isInteger(sample.index) && sample.index > 0)
      assert.ok(sample.id)
      assert.ok(sample.evidence)
      assert.equal(sampleIndexes.has(sample.index), false)
      assert.equal(sampleIds.has(sample.id), false)
      assert.equal(ledgerById.get(sample.id)?.index, sample.index)
      assert.equal(ledgerById.get(sample.id)?.label, family.key)
      sampleIndexes.add(sample.index)
      sampleIds.add(sample.id)
    }
  }
  assert.equal(dominantCount, compositionLibrary.audit.withDominantStructure)
  assert.equal(sampleCount, 80)
  const ledgerCounts = Object.fromEntries(Object.keys(expectedCounts).map((key) => [
    key,
    compositionLedger.filter((work) => work.label === key).length,
  ]))
  assert.deepEqual(ledgerCounts, expectedCounts)
  assert.equal(compositionLedger.filter((work) => work.label === 'neutral').length, compositionLibrary.audit.neutral)
  assert.equal(compositionLedger.filter((work) => work.label === 'insufficient_evidence').length, compositionLibrary.audit.insufficientEvidence)
  assert.equal(compositionLedger.filter((work) => work.thumbnailAvailable).length, compositionLibrary.audit.availableThumbnails)
  assert.equal(compositionLedger.filter((work) => work.promptCue).length, compositionLibrary.audit.explicitCompositionCues)
  assert.equal(compositionLedger.filter((work) => work.reviewed).length, compositionLibrary.audit.singleImageReviewed)
  assert.equal(resolveComposition('diagonal'), 'diagonal_force')
  assert.equal(resolveComposition('framing'), 'framed_depth')
  assert.equal(resolveComposition('scale'), 'scale_contrast')
  assert.equal(resolveComposition('crop'), 'edge_crop')
  assert.equal(resolveComposition('repeat'), 'repeat_rhythm')
  assert.equal(resolveComposition('bands'), 'horizontal_bands')
  assert.match(COMPOSITION_MODES.diagonal_force.instruction, /X 形交叉/)
  assert.equal(resolveComposition('unknown'), null)
})

test('every model family uses a positive-only schema and preserves visual instructions', () => {
  assert.equal(Object.keys(rules.families).length, 6)
  for (const family of Object.values(rules.families)) {
    assert.equal(Object.hasOwn(family, 'negative'), false)
    for (const mode of ['gen', 'refine', 'iterate', 'reverse']) {
      const system = buildSystem(family, mode, rules)
      assert.match(system, /只编写正向提示词/)
      assert.match(system, /保留画内引用文字原样/)
      assert.doesNotMatch(system, /"negative"|推荐负面词/)
    }
  }
  const request = buildUser({ familyKind: 'NL', brief: '她右手握住杯柄，双脚踩地。' }, 'gen')
  assert.match(request, /她右手握住杯柄，双脚踩地/)
  assert.match(request, /重心落在哪侧/)
})

test('single-person pose conflicts are detected without comparing different people or panels', () => {
  const frame = { positive: 'An adult woman is shown in full body and half-body waist-up framing.', negative: '' }
  assert.match(reviewPrompt(frame, rules.families.moss).issues.join(' '), /景别/)
  assert.equal(reviewPrompt(frame, rules.families.moss, { brief: 'Two women in separate panels.' }).valid, true)
  const leap = { positive: 'A solo dancer is airborne with both bare feet planted flat on the stage.', negative: '' }
  assert.match(reviewPrompt(leap, rules.families.anima).issues.join(' '), /腾空又双脚接地/)
  assert.equal(reviewPrompt({ ...leap, positive: 'A solo dancer is airborne, both feet clear of the stage floor.' }, rules.families.anima).valid, true)
  assert.equal(reviewPrompt(leap, rules.families.anima, { mode: 'reverse' }).valid, true)
})

test('MOSS plain prose, requested tags and Layout retain their separate forms', () => {
  const tags = { positive: '1girl, solo, white dress, reading, garden', negative: '' }
  assert.equal(reviewPrompt(tags, rules.families.moss, { brief: 'A woman reads.' }).valid, false)
  assert.equal(reviewPrompt(tags, rules.families.moss, { brief: '只要英文 tag 串，不用 Layout。' }).valid, true)
  const layout = { positive: JSON.stringify({ summary: { caption: 'A cup.' }, items: [{ caption: 'A red cup.', bbox: [0,0,512,512] }] }), negative: '' }
  assert.equal(reviewPrompt(layout, rules.families.moss, { brief: 'Use Layout.' }).valid, true)
  assert.equal(reviewPrompt(layout, rules.families.moss, { brief: '不用 Layout。' }).valid, false)
})

test('repeated hands and feet raise a non-blocking advisory instead of a format error', () => {
  const detailed = '1girl, solo, holding a cup,\nThe woman stands by the window. Her right hand grips the warm ceramic handle, her left hand rests flat against the glass, and her fingers curl loosely around the rim. Both bare feet are planted on the floor, her toes spread on the boards, her left foot slightly forward and her right heel lifting, the ankle angled outward as her soles press down.'
  const result = reviewPrompt({ positive: detailed, negative: '' }, rules.families.anima, { mode: 'gen', brief: '窗边端杯子的女孩' })
  assert.equal(result.valid, true)
  assert.equal(result.issues.length, 0)
  assert.match(result.advisories.join(' '), /手与脚被反复描写/)
  assert.equal(reviewPrompt({ positive: detailed, negative: '' }, rules.families.anima, { mode: 'reverse' }).advisories.length, 0)
})

test('a full-body scene without any hand or foot anchor is nudged toward one limb-chain anchor', () => {
  const limbless = '1girl, solo, white dress,\nThe woman stands beside a tall arched window while pale morning light spreads across the quiet room and the wooden floorboards.'
  const result = reviewPrompt({ positive: limbless, negative: '' }, rules.families.anima, { mode: 'gen', brief: '窗边的女孩' })
  assert.equal(result.valid, true)
  assert.match(result.advisories.join(' '), /缺少手的锚点/)
  const cropped = '1girl, solo, close-up portrait,\nThe woman looks toward the camera in warm afternoon light, her expression calm.'
  assert.equal(reviewPrompt({ positive: cropped, negative: '' }, rules.families.anima, { mode: 'gen', brief: '人像特写' }).advisories.length, 0)
})

test('a single overall limb anchor passes without any advisory', () => {
  const anchored = '1girl, solo, white dress,\nThe woman stands by the window with both arms relaxed at her sides, her hands loose and her bare feet flat on the boards, her weight even on both soles. Warm light falls across the room.'
  assert.equal(reviewPrompt({ positive: anchored, negative: '' }, rules.families.anima, { mode: 'gen', brief: '窗边的女孩' }).advisories.length, 0)
})

test('conciseness repacks iteration wording without mutating source text or faithful reverse', () => {
  const scene = { positive: '1girl, solo, solo,\n' + 'The woman wears a red linen dress with ' + 'small '.repeat(215) + 'buttons. Warm light enters from the left window.', negative: '' }
  const saved = scene.positive
  assert.match(reviewPrompt(scene, rules.families.anima).issues.join(' '), /300/)
  assert.match(reviewPrompt(scene, rules.families.anima).issues.join(' '), /重复/)
  assert.equal(scene.positive, saved)
  const iteration = reviewPrompt(scene, rules.families.anima, { mode: 'iterate', positive: saved, feedback: 'Only change red to blue.' })
  assert.equal(iteration.valid, false)
  assert.deepEqual(iteration.budget, { maxTokens: 300, exceeded: true, enforced: true })
  assert.equal(scene.positive, saved)
  assert.equal(reviewPrompt(scene, rules.families.anima, { mode: 'reverse' }).valid, true)
  const short = { positive: '1girl, solo, blue dress\nThe woman stands beside a window. Warm light falls on the blue dress.', negative: '' }
  assert.equal(reviewPrompt(short, rules.families.anima, { mode: 'iterate', feedback: 'Only change red to blue.' }).valid, true)
  const text = { positive: 'A poster displays "Read this.\nRead this." on a white background.', negative: '' }
  assert.equal(reviewPrompt(text, rules.families.moss).valid, true)
})

test('iteration budgets cover text families and leave structured Layout data intact', () => {
  for (const [id, limit] of [['anima', 300], ['moss', 1200], ['krea2', 440], ['generic', 75]]) {
    const draft = 'blue '.repeat(Math.ceil((limit / 1.45) * 1.3))
    const result = reviewPrompt({ positive: draft, negative: '' }, rules.families[id], { mode: 'iterate', feedback: 'Keep the scene.' })
    assert.deepEqual(result.budget, { maxTokens: limit, exceeded: true, enforced: true })
  }
  const layout = { positive: JSON.stringify({ summary: { caption: 'blue '.repeat(400) }, items: [{ caption: 'A cup.', bbox: [0,0,512,512] }] }), negative: '' }
  const checked = reviewPrompt(layout, rules.families.moss, { mode: 'iterate', feedback: 'Keep the Layout.' })
  assert.equal(checked.valid, true)
  assert.equal(checked.budget, null)
})

test('post-processing preserves paragraph blank lines while collapsing horizontal extra whitespace', () => {
  const multiPara = [
    'A watercolor illustration of a young botanist in a cream linen apron and closed-toe dark brown leather ankle boots.',
    'She kneels beside a low wooden bench, holding a terracotta pot with both hands while her gaze rests on a sprouting fern.',
    'Terracotta pots and glass jars occupy the foreground greenhouse table, with misty glass panes receding into the background.\n\n\nWarm morning sunlight filters through the upper panes, casting soft pale-gold washes across rough paper grain.',
  ].join('\r\n \r\n')
  const cleaned = finalizeText(multiPara, rules.families.moss, rules)
  const paragraphs = cleaned.split('\n\n')
  assert.equal(paragraphs.length, 4)
  assert.ok(!cleaned.includes('\n\n\n'))
  assert.ok(!cleaned.includes('\r'))

  const withForbiddenAndQuality = 'masterpiece, First paragraph with   extra   spaces, @some_artist // inline note\n\nbest quality, Second paragraph stays separated.'
  const stripped = stripQualityAndSafety(stripForbidden(withForbiddenAndQuality, rules.wording))
  assert.equal(stripped, 'First paragraph with extra spaces\n\nSecond paragraph stays separated.')

  const animaTwoLine = '1girl, solo, masterpiece, brown boots\nShe stands by the window in warm afternoon light.'
  assert.equal(finalizeText(animaTwoLine, rules.families.anima, rules), '1girl, solo, brown boots\nShe stands by the window in warm afternoon light.')
})

test('quality review catches negative and occluded-anatomy token leaks without flagging quoted text or reverse mode', () => {
  const badCases = [
    'She wears closed dark leather boots with no toes visible against the wet stone floor.',
    'Her feet are shod in matte black ankle boots without exposing her toes.',
    'Thick opaque wool socks and boots completely concealing her bare toes as she steps forward.',
    'A quiet wooden study table free of clutter beside a rain-streaked window.',
    'Closed-toe Mary Jane shoes with unexposed toes resting on the footrest.',
    'Her bare toes remain completely hidden inside the thick leather boots.',
    'Rounded leather loafers where her toes are not visible at all.',
    'Matte ankle boots not showing any bare toes on the wooden floorboards.',
    'She wears tall black leather lace-up boots, their rounded toes planted firmly on the wooden floor.',
    'She wears closed-toe matte black leather ankle boots on the wooden floor.',
    'A vertical portrait capturing her entire figure from head to toe in black leather boots.',
  ]
  for (const positive of badCases) {
    const res = reviewPrompt({ positive, negative: '' }, rules.families.moss, { mode: 'gen', brief: '穿靴子的女孩，不露脚趾' })
    assert.equal(res.valid, false, `expected leak detection for: ${positive}`)
    assert.match(res.issues.join(' '), /反向激活|激活足趾词元/)
  }

  const cleanExterior = 'She wears matte black leather ankle boots with enclosed rounded fronts, both flat soles planted firmly on the damp stone steps.'
  assert.equal(reviewPrompt({ positive: cleanExterior, negative: '' }, rules.families.moss, { mode: 'gen', brief: '穿靴子的女孩，不露脚趾' }).valid, true)

  const quotedSign = 'A street photography shot of a brick alley where an enamel sign reads "NO BARE FEET VISIBLE" under a warm lantern.'
  assert.equal(reviewPrompt({ positive: quotedSign, negative: '' }, rules.families.moss, { mode: 'gen', brief: '巷口标牌' }).valid, true)

  assert.equal(reviewPrompt({ positive: badCases[0], negative: '' }, rules.families.moss, { mode: 'reverse' }).valid, true)
})

test('MOSS user prompt guides JSON blank-line paragraphs and nudges dense single-paragraph iterations', () => {
  const genUser = buildUser({ brief: '图书馆里的学者', familyKind: 'NL+layout' }, 'gen')
  assert.match(genUser, /\\n\\n/)
  assert.match(genUser, /2–4 个职责清晰的自然段/)
  assert.match(genUser, /不新增未要求的道具/)

  const denseCurrent = ('A young archivist in a charcoal wool coat stands beside a tall oak ladder, holding an open ledger with both hands while warm lamp light falls across leather spines. ').repeat(8).trim()
  const iterUser = buildUser({ positive: denseCurrent, feedback: '把灯光改成冷色月光', familyKind: 'NL+layout' }, 'iterate')
  assert.match(iterUser, /【排版提醒】/)
  assert.match(iterUser, /\\n\\n/)

  const multiParaCurrent = ('Paragraph one describes the archivist in a charcoal wool coat beside the ladder. ').repeat(4).trim()
    + '\n\n'
    + ('Paragraph two describes the tall oak bookshelves and cold moonlight across the floor. ').repeat(4).trim()
  const iterAlreadySplit = buildUser({ positive: multiParaCurrent, feedback: '把灯光改成冷色月光', familyKind: 'NL+layout' }, 'iterate')
  assert.doesNotMatch(iterAlreadySplit, /【排版提醒】/)
})

const bboxProse = [
  'A digital illustration in a 3:4 vertical frame at eye level. The silver-haired librarian sits behind the desk while the bright window on the left forms the strongest mass. Palette: warm amber #C98F4B at 35%, deep walnut #4A3324 at 25%, cream #F2E8D5 at 15%, muted teal #3F6B66 at 12%, shadow grey #6E6A63 at 8%, pale gold #E7C873 at 5%. Light falls from the upper-left window; soft paper grain; the frame edges stay quiet.',
  'librarian, seated, round glasses, turning a page. A single silver-haired woman sits behind the desk, her right hand turning the page of an open book.',
  '[bbox:330,180,760,880] The librarian fills the right half of the frame, her left cheek catching the light;',
  '[bbox:0,0,1000,220] The vaulted ceiling and the upper arch of the window, dimmer than the desk;',
].join('\n\n')

test('MOSS bbox requires a valid Layout for both generation and reverse, never legacy regional prose', () => {
  const moss = rules.families.moss
  const draft = { bbox_coord_space: 'abs', bbox_format: 'xyxy', summary: { caption: 'A cup.' },
    items: [{ label: 'object', caption: 'A red cup.', bbox: [0, 0, 864, 1536] }] }
  for (const mode of ['gen', 'reverse']) {
    const opts = { mode, bboxStyle: true, targetSize: '864x1536' }
    for (const bad of [bboxProse, 'A red cup on a windowsill.', '{"caption":"A cup."}', '{"summary":{},"items":[]}',
      { ...draft, items: [{ ...draft.items[0], bbox: [864, 0, 0, 300] }] }, { ...draft, bbox_format: 'yxyx' }]) {
      const checked = validateOutput(bad, moss, {}, opts)
      assert.equal(checked.valid, false)
      assert.match(checked.issues.join(' '), /Layout/)
    }
    assert.equal(validateOutput(draft, moss, {}, opts).valid, true)
    const result = { positive: JSON.stringify(draft), params: {}, notes: [] }
    compileResultLayout(result, moss, opts)
    assert.equal(result.params.size, '864x1536')
    assert.deepEqual(JSON.parse(result.positive).items[0].bbox, [-768, -432, 768, 432])
    assert.equal(validateOutput(result.positive, moss, result.params, opts).valid, true)
    assert.equal(validateOutput(result.positive, moss, { size: '512x512' }, { mode, bboxStyle: true }).valid, false)
  }
})

test('MOSS bbox repair guidance, task validation and helper checks are wired', () => {
  const moss = rules.families.moss
  assert.match(repairInstruction(moss, [], { bboxStyle: true }), /【MOSS bbox · Layout JSON】/)
  assert.doesNotMatch(repairInstruction(moss, [], { bboxStyle: true }), /【MOSS Layout 结构验收】/)
  assert.match(repairInstruction(moss, []), /【MOSS Layout 结构验收】/)
  assert.match(bboxInstruction(), /bbox_format="xyxy"/)
  assert.throws(() => validateTask({ family: 'moss', engine: 'vlm', imageB64: 'x', bboxStyle: 'yes' }, true), /bboxStyle 必须是布尔值/)
  assert.throws(() => validateTask({ family: 'moss', engine: 'wd14', imageB64: 'x', bboxStyle: true }, true), /需要 VLM 看图反推/)
  assert.equal(validateTask({ family: 'moss', engine: 'auto', imageB64: 'x', bboxStyle: true }, true), 'reverse')
  assert.equal(bboxTargetSize({ brief: 'Portrait 864 × 1536' }), '')
  assert.equal(bboxTargetSize({ brief: 'Portrait canvas 864 × 1536' }), '864x1536')
  assert.equal(bboxTargetSize({ brief: 'Render the text "1920x1088"' }), '')
  assert.equal(bboxTargetSize({ brief: 'A 512x512 inset panel on an 864x1536 canvas' }), '864x1536')
  assert.equal(bboxTargetSize({ brief: 'A 1024x1024 tapestry hangs on the wall.' }), '')
  assert.equal(bboxTargetSize({ brief: '原图 1920x1080，目标画布 864x1536' }), '864x1536')
  assert.equal(bboxTargetSize({ brief: '不要用 1024x1024，改用 864x1536' }), '864x1536')
  assert.equal(bboxTargetSize({ hardNote: '输出尺寸 1536x864', brief: '864x1536' }), '1536x864')
  assert.equal(bboxTargetSize({}, { imageWidth: 859, imageHeight: 1535 }), '864x1536')
  const webp = { imageB64: 'webp', imageMeta: { imageWidth: 864, imageHeight: 1536 } }
  assert.equal(bboxTargetSize(webp, {}), '864x1536')
  assert.equal(bboxTargetSize(webp, { imageWidth: 1536, imageHeight: 864 }), '1536x864')
  assert.equal(bboxTargetSize({ note: '画面中有一枚 512x512 的徽章' }, { imageWidth: 864, imageHeight: 1536 }), '864x1536')
  assert.equal(bboxTargetSize({ note: '输出画布 512x512' }, { imageWidth: 864, imageHeight: 1536 }), '512x512')
})

test('MOSS Layout preserves quoted artwork text and explicit triggers without tag cleanup', () => {
  const text = '冬日 // BREAK @store\nhttps://example.org/a?b=1'
  const layout = { width: 864, height: 1536, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'Ink, @PRINT_STYLE, blue washes.' },
    items: [{ label: 'text', text, caption: 'Two lines of text.', bbox: [10, 20, 800, 500] }] }
  const result = { positive: finalizeText(JSON.stringify(layout), rules.families.moss, rules), notes: [] }
  compileResultLayout(result, rules.families.moss, { bboxStyle: true })
  assert.equal(JSON.parse(result.positive).items[0].text, text)
  assert.deepEqual(JSON.parse(result.positive).summary.caption, layout.summary.caption)
  assert.ok(!result.positive.includes('\n'))
})

test('MOSS plain reverse rejects unsolicited Layout JSON and [bbox] regions unless requested', () => {
  const moss = rules.families.moss
  const layoutJson = JSON.stringify({
    width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman.', bbox: [100, 100, 800, 900] }],
  })
  const rejectedLayout = validateOutput(layoutJson, moss, {}, { mode: 'reverse', bboxStyle: false, allowLayout: false })
  assert.equal(rejectedLayout.valid, false)
  assert.match(rejectedLayout.issues.join(' '), /不要输出 JSON Layout/)
  const rejectedBbox = validateOutput(bboxProse, moss, {}, { mode: 'reverse', bboxStyle: false, allowLayout: false })
  assert.equal(rejectedBbox.valid, false)
  assert.match(rejectedBbox.issues.join(' '), /不要输出 \[bbox:x1,y1,x2,y2\] 区域段/)
  const allowedLayout = validateOutput(layoutJson, moss, {}, { mode: 'reverse', bboxStyle: false, allowLayout: true })
  assert.equal(allowedLayout.valid, true)
  const plainRepair = repairInstruction(moss, [], { mode: 'reverse', bboxStyle: false, allowLayout: false })
  assert.doesNotMatch(plainRepair, /【MOSS Layout 结构验收】/)
  assert.match(plainRepair, /【MOSS 普通英文反推验收】/)
})

test('MOSS unlocked Layout iterate keeps its JSON shape unless prose conversion is explicit', () => {
  const moss = rules.families.moss
  const layout = JSON.stringify({ width: 1024, height: 1024, bbox_coord_space: 'abs', bbox_format: 'xyxy',
    summary: { caption: 'A woman reads by the window.' },
    items: [{ label: 'character', caption: 'A woman.', bbox: [100, 100, 800, 900] }] })
  assert.equal(wantsPlainDescription({ feedback: '只移动框，仍输出 Layout。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '改成普通英文描述，不要坐标。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '不要改成普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '不要改为普通描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '不要转写成普通描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把框移动，不得转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把框移动，不能转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把框移动，不可转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把框移动，不可以转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Do not, for any reason, convert the Layout into a plain description.' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Don’t convert the Layout into a plain description.' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把招牌上的文字改成普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把招牌上的文字，改成普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Change the caption to a plain description.' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Keep the sign text, convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Keep the sign text, convert the Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Change the sign text to plain description and convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Change the sign text to plain description and then convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Change the sign text to plain description and also convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把招牌上的文字保持不动，转换为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '不要移动，转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '请转换为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '转换为普通英文描述，不要坐标。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '不要改为普通描述，但转换为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Convert the layout to a plain description.' }), true)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's caption into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's text into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's caption to plain description." }), false)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局的标题转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not just move the frame, convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not, for any reason, convert the whole Layout into prose.' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Not only convert the whole Layout into prose, but also keep the sign text.' }), true)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's captions into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's texts into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's titles into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole layout's labels into prose." }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Convert all the captions in the whole layout into prose.' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Convert the captions into prose.' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局里的所有文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局中的所有标题转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局中的全部文字改为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, please convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, then convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, next convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, instead convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, and then convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, just convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Not just convert the whole Layout into prose, but also keep the sign text.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Not merely convert the whole Layout into prose, but also keep the sign text.' }), true)
  assert.equal(wantsPlainDescription({ feedback: "Don't just convert the whole Layout into prose." }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not just convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not convert the whole Layout into prose.' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把图中的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画中的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画里的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画上的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把图中的标题转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把图片中的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把插画中的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把图中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把画面中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: "Convert the whole Layout's contents into prose." }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Convert all the contents in the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把图片中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把插画中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把画中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把图像中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把绘画中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把画作中的内容转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: '把图中的文字内容转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画面中的文字内容转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把图中文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画内文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把画面中的文字转为普通英文描述。' }), false)
  assert.equal(wantsPlainDescription({ feedback: '把整个布局转为普通英文描述。' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, kindly convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, immediately convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, directly convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, firstly convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, quickly convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not change the color, please kindly convert the whole Layout into prose.' }), true)
  assert.equal(wantsPlainDescription({ feedback: 'Do not, for any reason, convert the whole Layout into prose.' }), false)
  const rejected = validateOutput('A woman reads by a window.', moss, {}, { mode: 'iterate', requireLayout: true })
  assert.equal(rejected.valid, false)
  assert.match(rejected.issues.join(' '), /必须保持完整 MOSS Layout JSON/)
  assert.equal(validateOutput(layout, moss, {}, { mode: 'iterate', requireLayout: true }).valid, true)
})

test('model sampler parameters accept only family-known keys and typed values', () => {
  const moss = rules.families.moss
  const invalid = normalizeParams({ steps: -7, cfg: 'n/a', sampler: { name: 'Euler' }, size: '0x13', shift: -42, slg: ['bad'], unrelated: 1 }, moss)
  assert.deepEqual(invalid.params, moss.params)
  assert.match(invalid.notes.join(' '), /unrelated/)
  assert.match(invalid.notes.join(' '), /steps、cfg、sampler、size、shift、slg/)

  for (const sampler of ['   ', ' \t\n ', 'euler\nancestral']) {
    const rejected = normalizeParams({ sampler }, moss)
    assert.equal(rejected.params.sampler, moss.params.sampler, JSON.stringify(sampler))
    assert.match(rejected.notes.join(' '), /sampler 无效/)
  }

  const valid = normalizeParams({ steps: 48, cfg: '4.5', sampler: 'Euler a', size: '1536×1024', shift: 5, slg: 'uncond skip, layer 22' }, moss)
  assert.deepEqual(valid.params, { ...moss.params, steps: '48', cfg: '4.5', sampler: 'Euler a', size: '1536x1024', shift: '5', slg: 'uncond skip, layer 22' })
  assert.deepEqual(valid.notes, [])
  assert.deepEqual(normalizeParams({ steps: 42, unknownField: 'not propagated' }, rules.families.anima).params,
    { ...rules.families.anima.params, steps: '42' })
})

// Exercise the production assembly and finalizer, not just a prompt substring. No model or cabinet I/O.
async function runCaption(input, positive, notes = [], prefix = '') {
  const requests = []
  const params = { steps: 50, cfg: 3, size: '768x1344' }
  const runtime = createPromptRuntime({
    config: { llm: {} }, rules, ruleStore: { warning: '' },
    cabinet: { select: () => prefix ? [{ mode: 'prefix', text: prefix }] : [] },
    llm: { chat: async request => {
      requests.push(request)
      return { text: JSON.stringify({ positive, notes, params }), ms: 1 }
    } },
  })
  const payload = { family: 'moss', mode: 'gen', verifyAnchors: false, ...input }
  const before = structuredClone(payload)
  const result = await runtime.calls.compose(payload)
  assert.deepEqual(payload, before)
  assert.equal(requests.length, 1)
  assert.equal(result.validation.valid, true)
  assert.equal(result.quality.valid, true)
  assert.equal(result.quality.repairAttempts, 0)
  return { result, user: requests[0].user, system: requests[0].system }
}

function captionChecks(input) {
  return planMossCaption(input, buildPromptPlan({ family: 'moss', mode: 'gen', ...input }))
}

function inspectCaption(checks, positive, notes = []) {
  const result = { positive, notes, quality: { advisories: [] } }
  reviewMossCaption(result, checks)
  assert.equal(result.positive, positive)
  return result
}

test('MOSS fidelity: require the requested object on the support, not its frame coordinate or a neighbour', async () => {
  const brief = '桌面中央放着一只透明玻璃花瓶，花瓶旁边放着一杯饮品。'
  const checks = captionChecks({ brief })
  assert.deepEqual(checks.targets, ['花瓶'])
  for (const positive of [
    'The vase stands at the center of a wooden table, left of center in the frame.',
    'At the centre of the tabletop, one clear glass vase stands upright.',
    'A vase is centered on the table. The cup sits to its right.',
    'A vase rests at the desk’s center.',
    '花瓶放在桌面中央，画面中整体偏左。',
  ]) assert.deepEqual(inspectCaption(checks, positive).quality.advisories, [], positive)
  for (const positive of [
    'The vase is centered in the frame. The table is made of oak.',
    'The vase stands by a cup at the center of the table.',
    'A cup sits at the center of the table beside the vase.',
    'The vase is not at the center of the table.',
    'The vase rests at the center of the table edge.',
    'The label reads “A vase at the center of the tabletop”.',
  ]) assert.match(inspectCaption(checks, positive).quality.advisories.join(''), /位置待核对.*花瓶/, positive)
  for (const brief of ['花瓶在画面中央', '不要把花瓶放在桌面中央', '招牌写「桌面中央放花瓶」', '花瓶放在桌面正中间偏左']) {
    assert.deepEqual(captionChecks({ brief }).targets, [], brief)
  }
  assert.deepEqual(captionChecks({ hardNote: 'A book lies in the middle of the desk.' }).targets, ['书'])
  assert.deepEqual(captionChecks({ brief: '一只杯子放在餐桌中央。' }).targets, ['杯子'])
  const positive = 'The vase and two flowers occupy the left-of-center area. A cup rests beside the vase.'
  for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { result, user } = await runCaption({ brief, artIntensity }, positive)
    assert.ok(user.includes(brief))
    assert.match(user, /花瓶与桌面中央.*不能替代/)
    assert.equal(result.positive, positive)
    assert.equal(result.notes.filter(n => n.startsWith('建议：位置待核对')).length, 1)
    assert.equal(result.length.softTargetMax, 450)
  }
})

test('MOSS fidelity: recognise a direct table-centre claim in the final caption only', async () => {
  const brief = '窗边无人静物，桌面中央放着一只透明玻璃花瓶，旁边放着一杯饮品。'
  const checks = captionChecks({ brief })
  // M06: the first clause continues with a separate statement about visual focus.
  const placement = 'The vase occupies the exact center of the table'
  const sentence = `${placement} and carries the visual focus of the frame, seen from a slightly elevated three-quarter viewpoint so the tabletop reads as a broad horizontal band across the lower part of the image.`
  for (const positive of [sentence, `${placement}.`, 'A clear glass vase occupies the very centre of a wooden tabletop.',
    'The vase occupies the middle of the desk, left of center in the frame.']) {
    assert.deepEqual(inspectCaption(checks, positive).quality.advisories, [], positive)
  }
  for (const positive of [
    'The cup beside the vase occupies the exact center of the table.',
    'The vase occupies the exact center of the frame above the table.',
    'The vase occupies a spot near the center of the table.',
    'The vase never occupies the center of the table.', `The label reads “${placement}”.`,
    `${placement} lamp.`, `${placement} edge.`, `${placement}’s leg.`, `${placement} runner.`,
  ]) assert.match(inspectCaption(checks, positive).quality.advisories.join(''), /位置待核对.*花瓶/, positive)
  const pair = captionChecks({ brief: '桌面中央放花瓶。杯子放在桌面中央。' })
  const warnings = inspectCaption(pair, 'A mug occupies the center of the table.').quality.advisories
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /位置待核对.*花瓶/)
  assert.deepEqual(captionChecks({ brief: placement }).targets, [], 'do not change brief routing')
  const { result } = await runCaption({ brief }, sentence, ['透明花瓶放在桌面中央。'])
  assert.equal(result.positive, sentence)
  assert.deepEqual(result.notes, ['透明花瓶放在桌面中央。'])
  assert.equal(result.length.softTargetMax, 450)
})

test('MOSS fidelity: clear a whole post-sentence label run without changing prose, inscriptions or literals', async () => {
  const labels = 'masterpiece, very aesthetic, best quality, highres'
  const literals = '@clear_style, @ink_style, <lora:blue_ink:0.70>, (rim_light:1.25)'
  const base = `${labels}, ${literals}`
  const quote = '"Street. masterpiece, best quality, highres"'
  const prose = `A sign reads ${quote}. A painter displays a masterpiece on high quality fabric.`
  const { result, user } = await runCaption({ brief: `画一个招牌写着${quote}`, base },
    `On a bright street. ${base}\n\n${prose}`, [
      '竖构图，按要求逐字保留了 masterpiece / very aesthetic / best quality / highres 基底词与两个触发词，暖光。',
      '已省略质量词，仅保留触发词。', `保留${quote}`,
    ])
  assert.ok(user.includes(base))
  assert.match(user, /独立质量标签按输出禁令省略/)
  assert.equal(result.positive, `On a bright street. ${literals}\n\n${prose}`)
  assert.deepEqual(result.notes, ['竖构图，最终正文未保留独立质量标签，暖光。', '已省略质量词，仅保留触发词。', `保留${quote}`])
  for (const [input, expected] of [
    ['Sunset! (masterpiece:1.2), HIGHRES, glow.', 'Sunset! glow.'],
    ['A lamp. highres. A glass cup.', 'A lamp. A glass cup.'],
    ['A lamp. masterpiece, highres\n\nA table.', 'A lamp.\n\nA table.'],
    ['A lamp. Highly detailed brass rests on high quality oak.', 'A lamp. Highly detailed brass rests on high quality oak.'],
    ['A street. “Street. masterpiece, highres, ink”', 'A street. “Street. masterpiece, highres, ink”'],
    ['A lamp. \u0000MF0\u0000 and 「Ink. highres, glow」', 'A lamp. \u0000MF0\u0000 and 「Ink. highres, glow」'],
  ]) {
    assert.equal(cleanMossCaption(input), expected)
    assert.equal(cleanMossCaption(expected), expected)
  }
})

test('MOSS fidelity: compare only asserted labels to the delivered positive, including fixed cabinet prefixes', async () => {
  const base = 'masterpiece, highres'
  const { result } = await runCaption({ brief: '一片海', base }, 'The sea is blue. masterpiece, highres, sky.',
    ['所有质量词原样保留。', '保留 masterpiece。', '删除 highres。'], '(masterpiece:1.20), @fixed_style')
  assert.equal(result.positive, '(masterpiece:1.20), @fixed_style, The sea is blue. sky.')
  assert.deepEqual(result.notes, ['最终正文可见的独立质量标签：masterpiece。', '保留 masterpiece。', '删除 highres。'])
  const checks = captionChecks({ base })
  const accurate = ['逐字保留 @ink_style；按规则去掉质量词。', '未保留质量标签。', 'No quality tags were kept.',
    'Quality tags were not retained.', 'Kept highly detailed embroidery.',
    'Kept high quality fabric and the image of a masterpiece.', '保留“masterpiece, highres”作为画内文字。']
  const positive = 'A sign reads “masterpiece, highres”. A high quality painting hangs behind it.'
  assert.deepEqual(inspectCaption(checks, positive, accurate).notes, accurate)
  const stale = ['画面无人物；用户指定的质量词与 @ 触发词原样保留在开头。', '冷调，masterpiece, highres 已保留，暖光。']
  assert.deepEqual(inspectCaption(checks, positive, stale).notes,
    ['画面无人物；最终正文未保留独立质量标签。', '冷调，最终正文未保留独立质量标签，暖光。'])
  const retained = ['保留全部质量词。', '没有删除质量词。', 'Quality tags were not removed.']
  assert.deepEqual(inspectCaption(checks, 'masterpiece, highres, A lake.', retained).notes, retained)
})

test('MOSS fidelity: distinguish wind origin, destination and explicit downwind space from gaze or light', async () => {
  const brief = '海风吹动裙摆和发丝。'
  const checks = captionChecks({ brief })
  const source = 'Wind comes off the water from the left. '
  const space = 'Breathing room above and to the left, along the direction the wind and her gaze travel.'
  const { user, result } = await runCaption({ brief }, source + space, ['竖构图，风向与视线朝左留出天空空白，亮侧光。'])
  assert.match(user, /分清来风与吹向/)
  assert.equal(result.positive, source + space)
  assert.equal(result.notes[0], '竖构图，沿风留白方向待核对，亮侧光。')
  assert.equal(result.quality.advisories.length, 1)
  assert.match(result.notes.at(-1), /^建议：风向待核对.*左侧来.*顺风留白.*左侧/)
  const reversed = 'A breeze is blowing from the right. The breeze blows toward the right.'
  assert.match(inspectCaption(checks, reversed).quality.advisories.join(''), /右侧来.*吹向.*右侧/)
  for (const positive of [
    source + space.replace('the left', 'the right'), source + 'The wind blows to the right.',
    source + 'She looks left. Light enters from the left. Open space to the left follows her gaze.',
    source + 'Space on the left, along the direction the wind comes from.',
    source + 'Open space on the left, following the wind chimes.',
    source + 'A sign reads “The wind blows to the left”.',
    'Left panel: ' + source + 'Right panel: ' + space, source + 'A breeze comes from the right. ' + space,
    'A breeze comes off the sea. ' + space, 'No wind from the left. ' + space,
  ]) assert.deepEqual(inspectCaption(checks, positive).quality.advisories, [], positive)
})

test('MOSS fidelity: skip other modes, families, explicit tags and structured output', async () => {
  for (const input of [
    { family: 'krea2' }, { family: 'custom', familyKind: 'NL+layout' }, { familyKind: 'NL' },
    { mode: 'refine' }, { mode: 'iterate' }, { mode: 'reverse' }, { bboxStyle: true }, { layout: true },
    { brief: '只输出 tag 串' }, { hardNote: '纯英文标签' }, { brief: 'tags only' },
  ]) assert.equal(captionChecks(input), null, JSON.stringify(input))
  assert.ok(captionChecks({ brief: '不要输出标签串，写普通英文描述。' }))
  const positive = 'A lamp. masterpiece, blue lamp.'
  const notes = ['原样保留质量词。']
  for (const input of [{ mode: 'refine', source: 'A lamp.' }, { mode: 'iterate', positive, feedback: 'Add light.' },
    { family: 'krea2', brief: '一盏灯' }, { brief: '一盏灯，只输出 tag 串' }]) {
    const { result } = await runCaption(input, positive, notes)
    assert.equal(result.positive, positive)
    assert.deepEqual(result.notes, notes)
  }
  const layout = JSON.stringify({ summary: { caption: positive }, items: [] })
  const checked = inspectCaption(captionChecks({ brief: '桌面中央放花瓶' }), layout, notes)
  assert.deepEqual(checked.quality.advisories, [])
  assert.deepEqual(checked.notes, notes)
})

const singleBrief = '雨后湿路有倒影。成年女性独自站在一辆自行车旁，身体微倾，她的一只手自然握住车把，全身入镜。'
const handoffBrief = '两位成年人全身入镜。左边穿红外套的人把唯一一把收拢的伞递给右边的人，右边穿深蓝外套的人伸手接伞。'

// Disable only the new intent for the reference. All previous position, wind and base hints stay active.
function contactPair(input, modelRules = rules) {
  const task = { family: 'moss', mode: 'gen', base: '@paper_style', ...input }
  const familyKind = task.familyKind ?? modelRules.families[task.family]?.kind
  const promptPlan = buildPromptPlan({ ...task, familyKind, rules: modelRules })
  const before = structuredClone(promptPlan)
  const mossChecks = planMossCaption(task, promptPlan)
  const args = { ...task, familyKind, promptPlan, mossChecks }
  const user = buildUser(args, task.mode)
  const original = buildUser({ ...args, mossChecks: mossChecks && { ...mossChecks, contact: null } }, task.mode)
  assert.deepEqual(promptPlan, before)
  return { user, original, intent: mossChecks?.contact ?? null, scene: promptPlan.scene }
}

test('MOSS paragraphs: one system outline, flexible paragraph count and a JSON reminder across intensities', async () => {
  const brief = '无人静物，窗边的青瓷花瓶。展开描写釉面纹理。'
  const body = 'A celadon vase stands beside a window.\n\nA thin reflection follows the curve of the glaze.'
  for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { system, user, result } = await runCaption({ brief, artIntensity }, body)
    const outline = system.split('\n').find(s => s.includes('【caption 信息顺序与分段】'))
    assert.match(outline, /2–4 个自然段.*复杂群像或多层空间可至 5 段.*极简特写可 1–2 段.*简短场景可合为 2–3 段/)
    assert.match(outline, /媒介画幅.*主体身份数量.*外层可见闭合穿着.*关键动作.*左右手.*接触面.*视线目标.*支撑承重/)
    assert.match(outline, /主体位置.*前中后景.*构图留白.*有来源的光色方向.*已有材质表面响应.*220–450 token.*450–900 token/)
    for (const s of ['第 1 段', '第 2 段', '第 3 段', '第 4 段', '2–4 个', '极简特写可', '【MOSS 段落衔接】']) {
      assert.equal((system + user).split(s).length - 1, 1, s)
    }
    assert.ok(user.includes(brief))
    assert.match(user, /简短场景可合并后两段.*已有材质受光差异与整体色调.*不新增动作或改变空间关系/)
    assert.match(user, /剪裁、纹理、空间与光色.*道具、装饰、人物或特效.*不得压回一两句.*同一事实只写一次.*镜头参数和材质自检表/)
    assert.match(user, /【positive 形态验收】.*完整英文画面描述，不用标签列表.*JSON 的 positive 字符串.*\\n\\n.*禁止加段标题、序号或列表符.*可见细节.*不点名被不透明层完全遮挡/)
    assert.match(user, /notes 用至多三条简短中文/)
    assert.equal(result.positive, body)
    assert.equal(result.length.softTargetMax, 450)
  }
})

test('MOSS paragraphs: missing, incomplete or trimmed family guidance keeps both local fallbacks', () => {
  const task = { family: 'moss', familyKind: 'NL+layout', mode: 'gen', brief: '一位成年人在窗边读书。' }
  const title = '【caption 信息顺序与分段】'
  const check = (custom, trim = false) => {
    const promptPlan = buildPromptPlan({ ...task, rules: custom })
    if (trim) promptPlan.rulePlan.find(r => r.text.startsWith(title)).decision = 'trim'
    const args = { ...task, promptPlan, mossChecks: planMossCaption(task, promptPlan) }
    const user = buildUser(args, 'gen')
    assert.match(user, /【MOSS 主体与关系优先】.*第 1 段.*第 2 段.*第 3 段.*第 4 段/)
    assert.match(user, /【positive 形态验收】.*2–4 个职责清晰的自然段.*极简特写可 1–2 段/)
    assert.doesNotMatch(user, /【MOSS 段落衔接】|按系统分段规则/)
  }
  for (const missing of ['', '极简特写可 1–2 段', '外层可见闭合穿着', '视线目标', '构图留白', '材质表面响应', '简短场景可合为 2–3 段']) {
    const custom = structuredClone(rules)
    const family = custom.families.moss
    family.rules = family.rules.flatMap(s => !s.startsWith(title) ? [s] : missing ? [s.replace(missing, '')] : [])
    check(custom)
  }
  check(rules, true)
})

test('MOSS paragraphs: keep the original path for Layout, tags, non-generation tasks and other families', () => {
  for (const extra of [
    { layout: true }, { bboxStyle: true }, { brief: '两位成年人，使用 Layout JSON' }, { hardNote: '只输出 tag 串' },
    { mode: 'reverse' }, { mode: 'refine', source: singleBrief }, { mode: 'iterate', positive: 'A reader.', feedback: 'Keep the pose.' },
    { family: 'anima' }, { family: 'krea2' }, { family: 'custom', familyKind: 'NL+layout' },
  ]) {
    const { user } = contactPair({ brief: handoffBrief, ...extra })
    assert.doesNotMatch(user, /【MOSS 段落衔接】|按系统分段规则/, JSON.stringify(extra))
  }
})

test('MOSS paragraphs: a visual path cannot redefine contact; ambiguous replies still pass through unchanged', async () => {
  const brief = '两位成年人全身，右边的人左手握住伞杆中段，把收拢的伞递给左边的人。'
  const hardNote = '左边的人右手从上方跨过近端伸向远柄，指尖尚未碰到。'
  const body = 'The figure on the right grips the middle of the shaft. The other hand reaches above the canopy.\n\n'
    + 'The offering hand and the reaching hand sit at opposite ends of that line.'
  const { user, result } = await runCaption({ brief, hardNote }, body)
  assert.ok(user.includes(brief) && user.includes(hardNote))
  assert.match(user, /指定的反握、跨越接取或转动优先/)
  const link = user.split('\n').find(s => s.startsWith('【MOSS 段落衔接】'))
  assert.match(link, /主体介绍不预设握持或接触.*姿态、握点、手势、接触状态和物件朝向只在动作段交代一次/)
  assert.match(link, /构图沿用既定关系.*主体间距、空间层次和留白.*焦点.*引导线只表示观看路径，不决定实际位置或接触点/)
  assert.doesNotMatch(link, /伞|左手|右手|两端|递方|接方|opposite ends/)
  assert.equal(result.positive, body)
  assert.equal(result.length.softTargetMax, 900)
})

test('MOSS auto focus: viewer cues do not infer a new contact stage or override an explicit shared grip', () => {
  const examples = [
    ['两位成年人全身，甲把一本书递给乙，乙指尖尚未碰到书。', 'handoff'],
    ['两人全身，甲把一本书递给乙，乙刚触到书脊。', 'handoff'],
    ['两位成年人全身，左侧递给右侧的书已经接稳。', null],
    ['两人全身，双方共同握住同一根杖的同一处。', null],
  ]
  const hardNote = '两人看向窗外，主体靠左，右侧留白。'
  const cues = new Set()
  for (const [brief, expected] of examples) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const input = { brief, hardNote, artIntensity }
    const { user, intent } = contactPair(input)
    assert.equal(intent, expected, brief)
    assert.equal(contactPair({ ...input, composition: 'auto' }).user, user)
    assert.ok(user.includes(brief) && user.includes(hardNote))
    const lines = user.split('\n')
    const at = lines.findIndex(s => s.startsWith('构图偏好「自动艺术构图」'))
    assert.ok(at >= 0)
    const focus = lines.slice(at, at + 2).join('\n')
    cues.add(focus)
    assert.match(focus, /人物目光、接触状态与接触点只在动作段交代.*构图段写焦点区域、主体与背景的明暗大形和观者视线路径/)
    assert.match(lines[at + 1], /按需求.*动作、物件或文字所在的区域.*不另述动作/)
    assert.match(lines[at + 1], /哪一块最醒目.*已有轮廓、物件走向、留白或背景明暗.*观者视线引向那里.*哪些细节退居背景/)
    assert.match(focus, /动作线和运动空间.*形体与留白.*透视和几何秩序.*对称或偏置.*不固定套居中、三分法或倾斜机位/)
    assert.match(focus, /边缘、纹理或反差可以收弱.*群像、图案与均衡构图.*呼应和重复/)
    assert.doesNotMatch(focus, /接触路径|轮廓、视线|指尖|伞|书脊|同握|接稳|将接/)
    assert.equal(user.includes('指定的反握、跨越接取或转动优先'), expected === 'handoff')
    assert.equal(user.split('【MOSS 段落衔接】').length - 1, 1)
  }
  assert.equal(cues.size, 1)
})

test('MOSS auto focus: keep the viewer’s focal area independent of the subject’s gaze and contact', async () => {
  const brief = '一位成年人望向左边的窗外，手里拿着一本合上的书。'
  const hardNote = '画面右侧的招牌文字“OPEN”最醒目，保留左侧留白。'
  const body = 'An adult looks out the window on the left, holding a closed book.\n\n'
    + 'The word “OPEN” stands out on the right. The outline of the sign leads the eye to the lettering.'
  const { user, system, result } = await runCaption({ brief, hardNote, composition: 'auto' }, body)
  assert.ok(user.includes(brief) && user.includes(hardNote))
  const cues = user.split('\n').filter(s => s.includes('哪一块最醒目'))
  assert.equal(cues.length, 1)
  assert.match(cues[0], /观者视线.*退居背景.*边缘、纹理或反差可以收弱/)
  assert.doesNotMatch(cues[0], /人物目光|握点|接触|窗外|招牌|OPEN/)
  assert.doesNotMatch(system, /哪一块最醒目|哪些细节退居背景/)
  assert.equal(result.positive, body)
})

test('MOSS auto focus: preserve every manual preset and alias, including preserve and explicit composition', () => {
  for (const composition of [...Object.keys(COMPOSITION_MODES), 'diagonal', 'framing', 'scale', 'crop', 'repeat', 'bands']) {
    if (composition === 'auto') continue
    const selected = COMPOSITION_MODES[resolveComposition(composition)]
    const { user } = contactPair({ brief: handoffBrief, composition })
    assert.ok(user.includes(`构图偏好「${selected.label}」：${selected.instruction}`), composition)
    assert.match(user, /用场景已有的轮廓、视线、留白或相邻明暗衬托它/)
    assert.doesNotMatch(user, /观者视线路径|不另述动作|哪一块最醒目|哪些细节退居背景/)
  }
})

test('MOSS auto focus: require the normal caption outline and retain the original scene and mode fallbacks', () => {
  const custom = structuredClone(rules)
  custom.families.moss.rules = custom.families.moss.rules.map(s => s.replace('视线目标与支撑承重', '支撑承重'))
  const inputs = [
    { brief: '无人静物，一只青花瓷碗。' }, { brief: '无人风景，远处的群山。' },
    { layout: true }, { bboxStyle: true }, { hardNote: '只输出 tag 串' }, { mode: 'refine', source: singleBrief },
    { family: 'anima' }, { family: 'krea2' }, { family: 'custom', familyKind: 'NL+layout' },
  ]
  const fallbacks = inputs.map(input => contactPair({ brief: handoffBrief, ...input }).user)
  fallbacks.push(contactPair({ brief: handoffBrief }, custom).user, buildUser({ brief: handoffBrief, familyKind: 'NL+layout' }, 'gen'))
  for (const user of fallbacks) {
    assert.ok(user.includes(COMPOSITION_MODES.auto.instruction))
    assert.doesNotMatch(user, /观者视线路径|不另述动作|哪一块最醒目|哪些细节退居背景/)
  }
  for (const mode of ['iterate', 'reverse']) {
    const { user } = contactPair({ mode, positive: 'A reader.', feedback: 'Keep pose.', refDesc: handoffBrief })
    assert.doesNotMatch(user, /构图偏好「自动艺术构图」|观者视线路径|不另述动作|哪一块最醒目|哪些细节退居背景/)
  }
})

test('MOSS auto focus: the actual request changes guidance, not the ambiguous model reply or notes', async () => {
  const hardNote = '右手从上方跨过近端，指尖尚未碰到伞柄。'
  const body = 'Two adults stand on the ground, the fingers stopping short of the handle.\n\n'
    + 'Both gazes drop to the small gap where the reaching right hand meets the handle.'
  const note = '指尖尚未触及。'
  const { user, system, result } = await runCaption({ brief: handoffBrief, hardNote }, body, [note])
  assert.match(user, /构图偏好「自动艺术构图」.*观者视线路径/)
  assert.ok(user.includes(hardNote) && user.includes('指定的反握、跨越接取或转动优先'))
  assert.doesNotMatch(system, /观者视线路径|不另述动作/)
  assert.equal(result.positive, body)
  assert.ok(result.notes.includes(note))
  assert.equal(result.length.softTargetMax, 900)
})

test('MOSS contact: replace only the two duplicate lines across intensities, hands and directions', () => {
  const examples = [
    ['single', singleBrief], ['single', '全身，一名成年人单手提着行李箱。'], ['single', '全身，女人单手提箱，左手拿票。'],
    ['single', '一位成年人全身，只用左手端茶，右手翻书。'],
    ['single', '一人全身，单手握手机。'],
    ['single', '全身，单手握着车把，另一只手拿着书。'],
    ['single', '一位成年女性全身站立。', '单手握住栏杆。'],
    ['single', 'An adult woman stands full body holding a violin with one hand.'],
    ['single', 'Full body. One hand grips the rail.'],
    ['handoff', handoffBrief], ['handoff', '两人全身，右方把书递给左方，左方伸手接。'],
    ['handoff', '两人全身，左边正把钥匙递给右边，右手伸出还未碰到。'],
    ['handoff', 'Two people, one offers a cup to the other person.'],
    ['handoff', 'Two people smile. She passes a book to him, and he raises his hand to receive it.'],
    ['handoff', 'Two adults in full body, the person on the right passes a book to the person on the left.'],
    ['handoff', 'Two figures on stage.', 'The first hands a letter to the other.'],
  ]
  for (const [intent, brief, hardNote] of examples) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { user, original, intent: detected, scene } = contactPair({ brief, hardNote, artIntensity })
    assert.equal(detected, intent, brief)
    if (brief.startsWith('Two adults')) assert.equal(scene, 'full-body', 'do not change the global classifier')
    const old = /人物或动物存在时[^\n]+\n【肢体链条与末梢精度】[^\n]+/
    const updated = user.match(/人物或动物存在时[^\n]+/)[0]
    assert.ok(updated.length < original.match(old)[0].length)
    assert.equal(user, original.replace(old, updated), brief)
    assert.ok(user.includes(brief) && user.includes('@paper_style') && user.includes(`【艺术强度：${artIntensity}】`))
    if (hardNote) assert.ok(user.includes(hardNote))
    assert.match(updated, intent === 'single' ? /单手持物.*另一只手可见.*原有的任务.*独立位置/ : /递方.*递向谁.*接方.*同一物体.*将接、初触和接稳/)
    assert.match(updated, /同一帧.*构图不复述.*支撑.*重心.*不可见处不猜.*裁切或遮挡.*非现实结构/)
    assert.doesNotMatch(updated, /自行车|车把|伞|左手|右手|红色|深蓝|肩经肘|髋经膝/)
  }
})

test('MOSS contact: no inferred hand, shared grasp, completed transfer, negated or literal-only action', () => {
  const untouched = [
    '全身，一个人坐着读书，手里拿着一本书。', '全身，一人双手握住车把。', '全身，单手握拳。',
    '全身，一只手套放在地上。', '全身，脚边有一只手提包。', '单手握住栏杆。',
    '一位女性头像，单手拿花。', '一人全身，禁止单手扶车。', '两人全身，不要把伞递给另一人。',
    '两人共同握着伞柄。', '两人正递给对方一把伞，双方共同握住伞柄。',
    '两人全身，甲把书递给乙，两人都握着书脊。', '两人，甲将伞递给乙，两人各握一端。',
    '两人全身，左边把书递给右边，双方握在同一处。', '两人全身，其中一只手握着对方的手。',
    '两人全身，左边拒绝把花递给右边。', '一人全身，没有单手扶车的动作。', '全身，手里的卡片上写：单手握住。',
    '两位成年人全身，左侧递给右侧的书已经接稳。', '两人全身，一只手握车把，一只手把信递给同伴。',
    '两人全身，看到快递给的信。', '两人全身，海报上写着“递给他”。', '一人全身，手中卡片写着「单手握住」。',
    '两人全身，“把杯子递给对方”。', '全身，<lora:单手扶车:1.0>。', '全身，(单手持书:1.2)。',
    '全身，@单手持书。', '全身，文字内容：单手持书。', '窗边无人静物，纸上写着“递给”。',
    'A woman in full body waves with one hand.', 'Full body; do not grip the rail with one hand.',
    'Two people, one passes through a gate to the street.', 'Two adults in full body, one passes the other person on the way to the man.',
    'Two people, one offers a flower to the other person; both hands have already closed on the stem.',
    'Two people. One passes a box to the other. Both are holding it.', 'Two people. One offers a smile to the other.',
    'Two people. One passes a book to another, each holding the same corner.', 'Two adults full body, she holds his hand with one hand.',
    'Two people, one passes a book to him. He has taken it.', 'Two figures. A sign reads "She passes a book to her friend".',
  ].map(brief => ({ brief }))
  untouched.push({ brief: singleBrief, hardNote: '换成双手握住。' }, { brief: singleBrief, hardNote: '不要单手。' },
    { brief: handoffBrief, hardNote: '接方已接稳。' }, { brief: handoffBrief, composition: 'collage_panels' },
    { brief: '两个人全身站立。', refDesc: '左方把伞递给同伴。', base: '单手扶车。' })
  for (const input of untouched) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { intent, user, original } = contactPair({ ...input, artIntensity })
    assert.equal(intent, null, input.brief)
    assert.equal(user, original)
  }
})

test('MOSS contact: do not change Layout, requested tags, other modes or other families', () => {
  for (const extra of [
    { layout: true }, { bboxStyle: true }, { hardNote: '仅输出 tag 串' }, { hardNote: 'tags only' },
    { mode: 'iterate', positive: 'A woman.', feedback: 'Keep the pose.' }, { mode: 'refine', source: singleBrief },
    { mode: 'reverse' }, { family: 'anima' }, { family: 'krea2' }, { family: 'custom', familyKind: 'NL+layout' },
  ]) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { intent, user, original } = contactPair({ brief: singleBrief, artIntensity, ...extra })
    assert.equal(intent, null, JSON.stringify(extra))
    assert.equal(user, original)
    assert.doesNotMatch(user, /单手持物时|先写递方/)
  }
})

test('MOSS contact: retain fallback guidance when shared system anchors are absent, edited or trimmed', () => {
  for (const change of ['missing', 'edited', 'trimmed']) {
    const custom = structuredClone(rules)
    const block = custom.sharedBlocks.anatomySpatialDiscipline
    if (change === 'missing') custom.families.moss.sharedBlocks = custom.families.moss.sharedBlocks.filter(k => k !== 'anatomySpatialDiscipline')
    if (change === 'edited') block.rules = block.rules.map(r => r.startsWith('【肢体链条完整】') ? '【肢体链条完整】仅作一般性提醒。' : r)
    if (change === 'trimmed') block.rules = block.rules.map(r => r.startsWith('【肢体链条完整】') ? { text: r, scenes: ['still-life'] } : r)
    for (const brief of [singleBrief, handoffBrief]) {
      const { user, original, intent } = contactPair({ brief }, custom)
      assert.ok(intent)
      assert.equal(user, original, change)
      assert.match(user, /肩经肘.*髋经膝/)
    }
  }
})

test('MOSS contact: keep the handoff in the action paragraph and attribute hands to people in notes', async () => {
  // M04 excerpts: these are model outputs, never corrections to inject into the next request.
  const positive = "The left figure's right arm runs continuously from shoulder through elbow to wrist, and that hand grips the shaft of one single closed umbrella. "
    + "The right figure's left arm reaches out from shoulder through elbow to wrist.\n\n"
    + 'The pair occupy the left and right sides of a wide frame, the umbrella bridging the empty middle distance so the handover point sits at the visual center where the two hands nearly merge into one cluster.'
  const note = '递接按「初触」处理：左手握伞骨中段偏伞头处，右手仅在远端刚合拢，未写成双方握稳。'
  const { user, result } = await runCaption({ brief: handoffBrief }, positive, [note])
  const line = user.split('\n').find(s => s.startsWith('人物或动物存在时'))
  assert.match(line, /动作段.*递方.*何物递向谁.*哪只手持何处.*接方.*哪只手伸向或触及同一物体何处/)
  assert.match(line, /同物未必同握点.*按原意区分将接、初触和接稳.*伸手不等于握稳/)
  assert.match(line, /构图不复述或改变动作、接触与朝向.*物件走向.*双方间距.*背景明暗.*手势各自可辨/)
  assert.match(line, /notes.*递方、接方标明用手.*不凭站位推断.*不补正文外细节/)
  assert.doesNotMatch(line, /必须分开|不得接触|左手|右手|伞|nearly merge/)
  assert.equal(result.positive, positive)
  assert.ok(result.notes.includes(note))
  const reverse = '两人全身，右侧人物用左手把书递给左侧人物，左侧人物伸出右手，还未碰到书。'
  const reversed = contactPair({ brief: reverse }).user
  assert.ok(reversed.includes(reverse) && reversed.includes(line))
  for (const brief of [singleBrief, '一位成年人全身，双手托着一本打开的书。',
    '两人全身，甲把书递给乙，双方共同握着书。', '两人全身，甲把书递给乙，乙已经接稳。']) {
    assert.doesNotMatch(contactPair({ brief }).user, /不凭站位推断|手势各自可辨|两端功能有别/, brief)
  }
})

test('MOSS contact: bind the offered end to the reach without prescribing an object, direction or grip', () => {
  const examples = [
    [handoffBrief], ['两人全身，甲把小黄铜钥匙递给乙，乙的指尖刚触到齿端。'],
    ['两人全身，甲把球递给乙，乙张开手。'], // No distinct ends: keep the guidance conditional.
    ['两人全身，右侧人物把画笔递给左侧人物。', '递方反握笔杆，笔尾朝向接方。'],
    ['两人全身，甲把长笛递给乙。', '乙跨过近端，伸向远端。'],
    ['两人全身，甲把手杖递给乙。', '甲正在转动手杖，杖柄向上。'],
  ]
  const instructions = new Set()
  for (const [brief, hardNote] of examples) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const { user, intent } = contactPair({ brief, hardNote, artIntensity })
    assert.equal(intent, 'handoff', brief)
    assert.ok(user.includes(brief) && (!hardNote || user.includes(hardNote)))
    const lines = user.split('\n').filter(s => s.startsWith('人物或动物存在时'))
    assert.equal(lines.length, 1)
    instructions.add(lines[0])
    assert.equal(user.split('两端功能有别').length - 1, 1)
  }
  assert.equal(instructions.size, 1)
  const [line] = instructions
  assert.ok(line.length <= 302, 'keep the previous handoff line budget, including support and notes')
  assert.match(line, /动作段.*若两端功能有别，接哪端就让哪端朝向接方.*指定的反握、跨越接取或转动优先.*构图/)
  assert.doesNotMatch(line, /伞|钥匙|画笔|长笛|手杖|左手|右手|必须分开|各握一端/)
})

test('MOSS contact: endpoint guidance is input only, not a rewrite or retry of contradictory M04 text', async () => {
  const positive = 'Two adults stand with both feet on the ground. The left figure holds a closed umbrella with the tip end pointing toward the other person. '
    + 'The right figure reaches with an open hand toward the handle end being offered.'
  const note = '接方伸手接近伞柄。'
  const { user, system, result } = await runCaption({ brief: handoffBrief }, positive, [note])
  assert.match(user, /接哪端就让哪端朝向接方/)
  assert.doesNotMatch(system, /接哪端就让哪端朝向接方/)
  assert.doesNotMatch(user, /tip end pointing|handle end being offered/)
  assert.equal(result.positive, positive)
  assert.deepEqual(result.notes, [note, ...result.quality.advisories.map(a => '建议：' + a)])
  assert.equal(result.length.softTargetMax, 900)
})

test('MOSS contact: actual requests retain one chain; contradictory replies are not rewritten or retried', async () => {
  const inputs = [
    [singleBrief, 'A woman stands beside one bicycle on the wet pavement. Both hands grip the handlebar and her feet rest on the pavement.', /单手持物时/],
    [handoffBrief, 'Two adults stand on a street. The figure on the right offers a folded umbrella to the figure on the left, their feet on the pavement.', /先写递方/],
  ]
  for (const [brief, body, marker] of inputs) for (const artIntensity of ['base', 'balanced', 'emphasis']) {
    const base = '@ink_style, @paper_style'
    const positive = `${base}\n\n${body}`
    const { user, system, result } = await runCaption({ brief, artIntensity, base }, positive, ['保留明暗关系。'])
    assert.ok(user.includes(brief) && user.includes(base))
    assert.match(user, marker)
    assert.doesNotMatch(user, /肩经肘|髋经膝/)
    for (const text of ['肩经肘', '髋经膝', '同一人物的手与脚各只写一次']) assert.equal(system.split(text).length - 1, 1)
    assert.equal(result.positive, positive)
    // The second reply contains no hand term. Keep the original non-blocking advisory.
    assert.equal(result.quality.advisories.length, brief === handoffBrief ? 1 : 0)
    if (brief === handoffBrief) assert.match(result.quality.advisories[0], /缺少手的锚点/)
    assert.deepEqual(result.notes, ['保留明暗关系。', ...result.quality.advisories.map(a => '建议：' + a)])
    assert.equal(result.params.size, '768x1344')
    assert.equal(result.length.softTargetMax, 900)
  }
})
