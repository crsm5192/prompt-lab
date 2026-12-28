import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { parseHTML } from 'linkedom'

const source = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8')
const segment = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
const helpers = segment('function escapeHtml(', '// ── 设置：')

test('model notes, parameters and labels render as text without creating elements', () => {
  const { document } = parseHTML('<html><body>' + ['outPos', 'outLen', 'outKv', 'outNotes'].map((id) => `<div id="${id}"></div>`).join('') + '</body></html>')
  const value = '<img src=x onerror="alert(1)">'
  const code = segment('function renderResult(', '// ── 动作')
  vm.runInNewContext(helpers + code + '\nrenderResult(result);', { document, $: (id) => document.getElementById(id), state: {}, result: { positive: 'prompt', notes: [value], params: { steps: value, cfg: value, sampler: value, size: value }, model: value, familyLabel: value } })
  assert.equal(document.querySelectorAll('img').length, 0)
  assert.equal(document.getElementById('outNotes').textContent, value)
  assert.match(document.getElementById('outKv').textContent, /<img src=x/)
})

test('rule-provided family labels are escaped in selectable buttons', () => {
  const { document } = parseHTML('<html><body><div id="fams"></div></body></html>')
  const code = segment('function renderFams(', 'function setTab(')
  vm.runInNewContext(helpers + code + '\nrenderFams();', { document, $: (id) => document.getElementById(id), state: { family: 'test', families: [{ id: 'test', label: '<img src=x>', kind: 'tag' }] } })
  assert.equal(document.querySelectorAll('img').length, 0)
  assert.match(document.getElementById('fams').textContent, /<img src=x>/)
})

test('native weight guidance is shown for Nibbles', () => {
  const { document } = parseHTML(source)
  const $ = (id) => document.getElementById(id)
  const state = { family: 'anima', families: [{ id: 'anima', label: 'Anima' }, { id: 'nibbles', label: 'Nibbles / Noob2' }] }
  vm.runInNewContext(helpers + segment('function renderFams(', 'function setTab(') + '\nrenderFams();', { document, $, state })
  const hint = $('nibblesWeightHint')
  assert.ok(hint.classList.contains('hidden'))
  $('fams').lastElementChild.click()
  assert.ok(!hint.classList.contains('hidden'))
  assert.ok(hint.textContent.includes('[young girl:: 1.3]'))
  assert.ok($('naiProfile').querySelector('option[value="native"]').textContent.includes('[文本::数值]'))
})

test('settings UA menu exposes local Codex presets and submits the chosen mode', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', {
      get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? '' },
      set(value) {
        for (const option of this.querySelectorAll('option')) {
          if (option.value === value) option.setAttribute('selected', '')
          else option.removeAttribute('selected')
        }
      },
    })
  }
  const values = [...$('setUserAgentMode').querySelectorAll('option')].map(o => o.value)
  assert.deepEqual(values, ['runtime', 'prompt-lab', 'codex-desktop', 'codex-cli'])
  assert.deepEqual([...$('setTls').querySelectorAll('option')].map(o => o.value), ['verify', 'allowSelfSigned'])
  const requests = []
  let saved = { baseURL: 'https://api.example/v1', userAgentMode: 'codex-desktop', tlsMode: 'verify', defaultModel: 'gpt-test', hasApiKey: true, models: [{ id: 'gpt-test' }] }
  const context = vm.createContext({ document, $, fetchedModels: [], setTab() {}, loadVlmSettings: async () => {},
    api: async () => saved,
    post: async (path, body) => {
      requests.push({ path, body: structuredClone(body) })
      if (path === '/models') return { ok: true, models: [{ id: 'gpt-test' }] }
      saved = { ...saved, ...body }
      return { ok: true, settings: saved, probe: { ok: true, available: 1 } }
    } })
  vm.runInContext(helpers + segment('// ── 设置：', '// ── VLM 独立配置'), context)
  await vm.runInContext('loadSettings()', context)
  assert.equal($('setUserAgentMode').value, 'codex-desktop')
  assert.equal($('setTls').value, 'verify')
  $('setUserAgentMode').value = 'codex-cli'
  $('setTls').value = 'allowSelfSigned'
  await $('fetchModels').onclick()
  assert.equal(requests.at(-1).path, '/models')
  assert.equal(requests.at(-1).body.userAgentMode, 'codex-cli')
  assert.equal(requests.at(-1).body.tlsMode, 'allowSelfSigned')
  await $('saveSettings').onclick()
  assert.equal(requests.at(-1).path, '/settings')
  assert.equal(requests.at(-1).body.userAgentMode, 'codex-cli')
  assert.equal(requests.at(-1).body.tlsMode, 'allowSelfSigned')
  // 保存后按服务端回值回填，避免界面与服务端不一致
  assert.equal($('setTls').value, 'allowSelfSigned')
})

test('composition selection is submitted for generation and refinement', async () => {
  const { document } = parseHTML(source)
  document.querySelector('#composition option[value="scale_contrast"]').selected = true
  document.querySelector('#reasoningEffort option[value="high"]').selected = true
  const requests = []
  const state = { family: 'anima', cabinetIds: ['second', 'first'], cabinetModes: new Map() }
  const cabinetItems = [{ id: 'first', name: 'Ink', text: 'ink', mode: 'prefix' }, { id: 'second', name: 'Grain', text: 'grain', mode: 'blend' }]
  const context = { document, $: (id) => document.getElementById(id), state, cabinetItems, busy() {}, renderResult() {}, setStatus() {},
    post: async (path, payload) => { requests.push({ path, payload }); return { positive: 'test', notes: [] } } }
  const code = segment('function cabinetSelection(', 'function editCabinet(') + segment('async function run(', "$('runGen').onclick")
  vm.runInNewContext(code + '\nrenderCabinet();', context)
  const buttons = document.querySelectorAll('.cabinet-mode button')
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true')
  buttons[0].click()
  buttons[3].click()
  await vm.runInNewContext(code + '\nrun("gen");', context)
  await vm.runInNewContext(code + '\nrun("refine");', context)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].payload.composition, 'scale_contrast')
  assert.equal(requests[1].payload.composition, 'scale_contrast')
  assert.ok(requests.every(r => r.payload.reasoningEffort === 'high'))
  assert.ok(requests.every(r => JSON.stringify(r.payload.cabinetSelection) === JSON.stringify([{ id: 'second', mode: 'prefix' }, { id: 'first', mode: 'blend' }])))
  assert.equal(requests.every(r => r.path === '/compose'), true)
})

test('cabinet supports reordering both permanent list and selected execution order', async () => {
  const { document } = parseHTML(source)
  const requests = []
  const state = { family: 'anima', cabinetIds: ['second', 'first'], cabinetModes: new Map([['first', 'prefix'], ['second', 'blend']]) }
  const cabinetItems = [
    { id: 'first', name: 'Ink', text: 'ink', mode: 'prefix' },
    { id: 'second', name: 'Grain', text: 'grain', mode: 'blend' },
    { id: 'third', name: 'Light', text: 'light', mode: 'blend' },
  ]
  const context = {
    document,
    $: (id) => document.getElementById(id),
    state,
    cabinetItems,
    savingCabinet: false,
    post: async (path, payload) => {
      requests.push({ path, payload })
      if (path === '/cabinet' && payload.action === 'reorder') {
        const byId = new Map(cabinetItems.map(item => [item.id, item]))
        return { items: payload.ids.map(id => byId.get(id)) }
      }
      return { items: cabinetItems }
    },
  }
  const code = segment('function cabinetSelection(', 'function editCabinet(')
  vm.runInNewContext(code + '; renderCabinet();', context)

  // 已选顺序栏：初始为 [second, first]，点第二项（first）的 ← 后应变为 [first, second]
  const selChipsBefore = document.querySelectorAll('#cabinetSelected .cabinet-sel-item')
  assert.equal(selChipsBefore.length, 2)
  selChipsBefore[1].querySelector('button[aria-label="前移已选 Ink"]').click()
  assert.deepEqual(state.cabinetIds, ['first', 'second'])
  assert.deepEqual(
    vm.runInNewContext('cabinetSelection()', context).map(x => x.id),
    ['first', 'second'],
  )

  // 永久排序：点第二项（Grain）的 ↑ 应触发 /cabinet reorder [second, first, third] 且保留已选顺序
  const upGrain = document.querySelector('.cabinet-order button[aria-label="上移 Grain"]')
  upGrain.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].path, '/cabinet')
  assert.equal(JSON.stringify(requests[0].payload), JSON.stringify({ action: 'reorder', ids: ['second', 'first', 'third'] }))
  assert.deepEqual(cabinetItems.map(item => item.id), ['second', 'first', 'third'])
  assert.deepEqual(state.cabinetIds, ['first', 'second'])
})

test('VLM form saves and reloads its own connection, model, effort and key state', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  // linkedom has a read-only select value. Supply the browser setter for this form test.
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', {
      get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? '' },
      set(value) {
        for (const option of this.querySelectorAll('option')) {
          if (option.value === value) option.setAttribute('selected', '')
          else option.removeAttribute('selected')
        }
      },
    })
  }
  const requests = []
  let saved = { useTextService: true, baseURL: '', defaultModel: '', reasoningEffort: 'auto', tlsMode: 'verify', hasApiKey: false, models: [] }
  let delayModels = false, replyModels
  const context = vm.createContext({ document, $, setTab() {}, api: async () => saved,
    post: async (path, body) => {
      requests.push({ path, body: structuredClone(body) })
      if (path === '/vlm/models' && delayModels) return new Promise(resolve => { replyModels = resolve })
      if (path === '/vlm/models') return { ok: true, models: [{ id: 'vision-a' }, { id: '<img src=x>' }] }
      saved = { ...saved, ...body, hasApiKey: body.apiKey === '' ? false : Boolean(body.apiKey || saved.hasApiKey) }
      delete saved.apiKey
      return { ok: true, settings: saved, probe: { ok: true } }
    } })
  vm.runInContext(segment('// ── VLM 独立配置', '// ── 启动'), context)
  await vm.runInContext('loadVlmSettings()', context)
  assert.equal($('vlmConnectionFields').hidden, true)
  $('setVlmConnection').value = 'independent'
  $('setVlmConnection').onchange()
  assert.equal($('vlmConnectionFields').hidden, false)
  $('setVlmBase').value = 'https://vision.example/v1'
  $('setVlmKey').value = 'FAKE_VLM_FORM_KEY'
  await $('fetchVlmModels').onclick()
  assert.equal(requests.at(-1).path, '/vlm/models')
  assert.equal(requests.at(-1).body.apiKey, 'FAKE_VLM_FORM_KEY')
  assert.equal($('setVlmModelSel').querySelectorAll('img').length, 0)
  $('setVlmModelSel').value = 'vision-a'
  $('setVlmModelSel').onchange()
  $('setVlmEffort').value = 'high'
  await $('saveVlmSettings').onclick()
  assert.equal(requests.at(-1).path, '/vlm/settings', $('vlmSettingsOut').textContent)
  assert.equal(requests.at(-1).body.defaultModel, 'vision-a')
  assert.equal(requests.at(-1).body.reasoningEffort, 'high')
  assert.equal(requests.at(-1).body.tlsMode, 'verify')
  assert.equal(requests.at(-1).body.useTextService, false)
  assert.equal($('setVlmKey').value, '')
  assert.equal($('saveVlmSettings').disabled, false)
  assert.equal($('setVlmModelManual').value, 'vision-a')
  assert.equal($('setVlmEffort').value, 'high')
  assert.equal($('setVlmTls').value, 'verify')
  assert.ok(!$('vlmSettingsOut').textContent.includes('FAKE_VLM_FORM_KEY'))
  $('setVlmTls').value = 'allowSelfSigned'
  await $('fetchVlmModels').onclick()
  assert.equal(requests.at(-1).body.tlsMode, 'allowSelfSigned')
  await $('saveVlmSettings').onclick()
  assert.equal(requests.at(-1).body.tlsMode, 'allowSelfSigned')
  assert.equal($('setVlmTls').value, 'allowSelfSigned')
  await $('saveVlmSettings').onclick()
  assert.equal(Object.hasOwn(requests.at(-1).body, 'apiKey'), false)
  $('setVlmKeyClear').onclick()
  await $('fetchVlmModels').onclick()
  assert.equal(requests.at(-1).body.apiKey, '')
  await $('saveVlmSettings').onclick()
  assert.equal(requests.at(-1).body.apiKey, '')
  assert.equal($('setVlmKey').dataset.clear, undefined)
  $('setVlmKeyClear').onclick()
  await vm.runInContext('loadVlmSettings()', context)
  assert.equal($('setVlmKey').dataset.clear, undefined)
  delayModels = true
  const pending = $('fetchVlmModels').onclick()
  assert.equal($('saveVlmSettings').disabled, true)
  $('setVlmBase').value = 'https://changed.example/v1'
  $('setVlmBase').oninput()
  replyModels({ ok: true, models: [{ id: 'outdated-model' }] })
  await pending
  assert.doesNotMatch($('setVlmModelSel').textContent, /outdated-model/)
  assert.match($('vlmSettingsOut').textContent, /连接配置已改变/)
  assert.equal($('saveVlmSettings').disabled, false)
  $('setVlmConnection').value = 'shared'
  $('setVlmConnection').onchange()
  $('setVlmModelManual').value = ''
  await $('saveVlmSettings').onclick()
  assert.equal(requests.at(-1).body.useTextService, true)
  assert.equal(Object.hasOwn(requests.at(-1).body, 'baseURL'), false)
  assert.equal(Object.hasOwn(requests.at(-1).body, 'apiKey'), false)
})

test('image reverse uses saved VLM configuration while text options remain available for WD14 organization', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  $('reasoningEffort').querySelector('option[value="high"]').selected = true
  const requests = []
  const context = vm.createContext({ document, $, state: { family: 'anima', imageB64: 'test' }, escapeHtml: s => s, cabinetSelection: () => [],
    busy() {}, renderResult() {}, renderEngineInfo() {}, setStatus() {},
    post: async (path, body) => { requests.push({ path, body }); return { ok: true } } })
  await vm.runInContext(segment('async function run(', "$('runGen').onclick") + '\nrun("reverse")', context)
  assert.equal(requests[0].path, '/reverse')
  assert.equal(requests[0].body.reasoningEffort, 'high')
  assert.equal(Object.hasOwn(requests[0].body, 'vlmModel'), false)
  assert.equal(Object.hasOwn(requests[0].body, 'vlmReasoningEffort'), false)
})

test('image-assisted iteration uses its own selected image and submits the chosen image role', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  $('reasoningEffort').querySelector('option[value="auto"]').selected = true
  $('iterImageAssist').checked = true
  $('iterImageRole').querySelector('option[value="preserve"]').selected = true
  const requests = []
  const context = vm.createContext({ document, $, state: { family: 'anima', imageB64: 'reverse-image', iterImageB64: 'iteration-image' },
    busy() {}, renderResult() {}, setStatus() {}, escapeHtml: s => s, cabinetSelection: () => [],
    post: async (path, body) => { requests.push({ path, body }); return { ok: true, positive: 'revised' } } })
  const code = segment('async function run(', "$('runGen').onclick")
  await vm.runInContext(code + '\nrun("iterate")', context)
  assert.equal(requests[0].path, '/compose')
  assert.equal(requests[0].body.imageAssist, true)
  assert.equal(requests[0].body.imageRole, 'preserve')
  assert.equal(requests[0].body.imageB64, 'iteration-image')
})

test('image-assisted iteration refuses to run without a selected image', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  $('iterImageAssist').checked = true
  let requests = 0
  const context = vm.createContext({ document, $, state: { family: 'anima', imageB64: 'reverse-image', iterImageB64: null },
    busy() {}, renderResult() {}, setStatus() {}, escapeHtml: s => s, cabinetSelection: () => [],
    post: async () => { requests++; return { ok: true } } })
  await vm.runInContext(segment('async function run(', "$('runGen').onclick") + '\nrun("iterate")', context)
  assert.equal(requests, 0)
  assert.match($('outNotes').textContent, /请先在迭代页选择本轮图片/)
})

test('reverse and iteration submit their own isolated image and telemetry', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  $('iterImageAssist').checked = true
  const reverseMeta = { imageBytes: 1234, imageWidth: 1536, imageHeight: 768, imageResized: true, originalWidth: 4000, originalHeight: 2000 }
  const iterationMeta = { imageBytes: 567, imageWidth: 800, imageHeight: 600, imageResized: false, originalWidth: 800, originalHeight: 600 }
  const requests = []
  const context = vm.createContext({ document, $, state: { family: 'anima', imageB64: 'reverse-image', imageMeta: reverseMeta,
    iterImageB64: 'iteration-image', iterImageMeta: iterationMeta },
    busy() {}, renderResult() {}, renderEngineInfo() {}, setStatus() {}, escapeHtml: s => s, cabinetSelection: () => [],
    post: async (path, body) => { requests.push({ path, body }); return { ok: true, positive: 'revised' } } })
  const code = segment('async function run(', "$('runGen').onclick")
  await vm.runInContext(code + '\nrun("iterate")', context)
  await vm.runInContext(code + '\nrun("reverse")', context)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].body.imageB64, 'iteration-image')
  assert.deepEqual(requests[0].body.imageMeta, iterationMeta)
  assert.deepEqual(requests[1].body.imageMeta, reverseMeta)
  assert.equal(requests[1].body.imageB64, 'reverse-image')
})

test('VLM timeout field is submitted, persisted and reloaded with the rest of the settings', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', {
      get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? '' },
      set(value) {
        for (const option of this.querySelectorAll('option')) {
          if (option.value === value) option.setAttribute('selected', '')
          else option.removeAttribute('selected')
        }
      },
    })
  }
  const requests = []
  let saved = { useTextService: true, baseURL: '', defaultModel: '', reasoningEffort: 'auto', tlsMode: 'verify',
    timeoutSeconds: 120, hasApiKey: false, models: [] }
  const context = vm.createContext({ document, $, setTab() {}, api: async () => saved,
    post: async (path, body) => {
      requests.push({ path, body: structuredClone(body) })
      if (path === '/vlm/models') return { ok: true, models: [{ id: 'vision-a' }] }
      saved = { ...saved, ...body }
      delete saved.apiKey
      return { ok: true, settings: saved, probe: { ok: true } }
    } })
  vm.runInContext(segment('// ── VLM 独立配置', '// ── 启动'), context)
  await vm.runInContext('loadVlmSettings()', context)
  assert.equal(Number($('setVlmTimeout').value), 120)
  $('setVlmTimeout').value = 300
  await $('saveVlmSettings').onclick()
  assert.equal(requests.at(-1).path, '/vlm/settings', $('vlmSettingsOut').textContent)
  assert.equal(requests.at(-1).body.timeoutSeconds, 300)
  assert.equal(Number($('setVlmTimeout').value), 300)
  $('setVlmTimeout').value = 45
  await $('fetchVlmModels').onclick()
  assert.equal(requests.at(-1).body.timeoutSeconds, 45)
  await vm.runInContext('loadVlmSettings()', context)
  assert.equal(Number($('setVlmTimeout').value), 300)
})

test('selected images are scaled to a 1536px long edge and report their telemetry', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  const original = 'data:image/jpeg;base64,ORIGINAL'
  const scaled = 'data:image/jpeg;base64,SCALED'
  const drawn = []
  const canvases = []
  const realCreate = document.createElement.bind(document)
  document.createElement = (tag) => {
    if (tag !== 'canvas') return realCreate(tag)
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => drawn.push(args) }), toDataURL: () => scaled }
    canvases.push(canvas)
    return canvas
  }
  const load = (width, height, { fails = false } = {}) => {
    const state = { imageB64: null, imageName: '', imageMeta: null, iterImageB64: null, iterImageName: '', iterImageMeta: null }
    const context = vm.createContext({ document, $, state,
      Image: class { set src(value) { this._src = value; setTimeout(() => fails ? this.onerror() : this.onload(), 0) }
        get naturalWidth() { return width } get naturalHeight() { return height } },
      FileReader: class { readAsDataURL() { this.result = original; this.onload() } },
      setTimeout })
    vm.runInContext(segment('function readFile(', "$('drop').onclick"), context)
    vm.runInContext('readFile({ type: "image/jpeg", name: "scene.jpg" })', context)
    return new Promise((resolve) => setTimeout(resolve, 5)).then(() => state)
  }

  const large = await load(4000, 2000)
  assert.equal(canvases.length, 1)
  assert.deepEqual([canvases[0].width, canvases[0].height], [1536, 768])
  assert.equal(drawn.length, 1)
  assert.deepEqual({ ...large.imageMeta }, { imageBytes: Math.floor('SCALED'.length * 3 / 4), imageWidth: 1536, imageHeight: 768, imageResized: true,
    originalWidth: 4000, originalHeight: 2000 })
  assert.equal(large.imageB64, 'SCALED')
  assert.equal(large.imageDataUrl, original)
  assert.ok(large.imageId)
  assert.equal(large.imageName, 'scene.jpg')
  assert.equal($('preview').firstElementChild.getAttribute('src'), scaled)
  assert.match($('imageStatus').textContent, /已缩放 4000×2000 → 1536×768/)

  const small = await load(800, 600)
  assert.equal(canvases.length, 1)
  assert.deepEqual({ ...small.imageMeta }, { imageBytes: Math.floor('ORIGINAL'.length * 3 / 4), imageWidth: 800, imageHeight: 600, imageResized: false,
    originalWidth: 800, originalHeight: 600 })
  assert.equal(small.imageB64, 'ORIGINAL')
  assert.match($('imageStatus').textContent, /800×600/)

  const broken = await load(0, 0, { fails: true })
  assert.equal(canvases.length, 1)
  assert.equal(broken.imageMeta, null)
  assert.equal(broken.imageB64, 'ORIGINAL')
  assert.match($('imageStatus').textContent, /无法读取尺寸，未缩放/)
})

test('iteration image upload uses a separate state, preview and resize pipeline', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  const original = 'data:image/jpeg;base64,ORIGINAL'
  const scaled = 'data:image/jpeg;base64,SCALED'
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => scaled }
  const create = document.createElement.bind(document)
  document.createElement = tag => tag === 'canvas' ? canvas : create(tag)
  const state = { imageB64: 'reverse-image', imageName: 'reverse.png', imageMeta: { imageWidth: 1000 }, iterImageB64: null, iterImageName: '', iterImageMeta: null }
  const context = vm.createContext({ document, $, state,
    Image: class { set src(value) { this._src = value; setTimeout(() => this.onload(), 0) }
      get naturalWidth() { return 3000 } get naturalHeight() { return 2000 } },
    FileReader: class { readAsDataURL() { this.result = original; this.onload() } }, setTimeout })
  vm.runInContext(segment('function readFile(', "$('drop').onclick"), context)
  vm.runInContext("readFile({ type: 'image/jpeg', name: 'iteration.jpg' }, 'iterate')", context)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(canvas.width, 1536)
  assert.equal(canvas.height, 1024)
  assert.equal(state.imageB64, 'reverse-image')
  assert.deepEqual(state.imageMeta, { imageWidth: 1000 })
  assert.equal(state.iterImageB64, 'SCALED')
  assert.equal(state.iterImageName, 'iteration.jpg')
  assert.equal(state.iterImageMeta.originalWidth, 3000)
  assert.equal($('iterPreview').firstElementChild.getAttribute('src'), scaled)
  assert.match($('iterImageStatus').textContent, /本轮图片：iteration.jpg.*3000×2000 → 1536×1024/)
})

test('generation displays a pending indicator and restores the button on success and failure', async () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  const state = { family: 'generic' }
  let resolve, reject, tick, elapsed = 0
  const context = vm.createContext({ $, document, state, performance: { now: () => elapsed },
    setInterval(fn) { tick = fn; return 1 }, clearInterval() { tick = null }, renderResult() {},
    cabinetSelection: () => [], escapeHtml: s => s, post: () => new Promise((yes, no) => { resolve = yes; reject = no }) })
  vm.runInContext(segment('function setStatus(', 'function copy(') + segment('async function run(', "$('runGen').onclick"), context)
  for (const fails of [false, true]) {
    const pending = vm.runInContext('run("gen")', context)
    assert.equal($('runGen').disabled, true)
    assert.match($('runGen').textContent, /正在生成/)
    assert.equal($('taskProgress').classList.contains('hidden'), false)
    elapsed += 2000; tick()
    assert.equal($('taskElapsed').textContent, '2 秒')
    if (fails) reject(new Error('provider unavailable'))
    else resolve({ positive: 'prompt' })
    await pending
    assert.equal(tick, null)
    assert.equal($('runGen').disabled, false)
    assert.equal($('runGen').textContent, '生成提示词')
    assert.equal($('taskProgress').classList.contains('hidden'), true)
    assert.equal($('status').textContent, fails ? '失败' : '完成')
  }
})

test('composition controls are disabled for faithful reverse and local iteration', () => {
  const { document } = parseHTML(source)
  const context = { document, $: (id) => document.getElementById(id), state: {}, rulesData: null, loadRules() {}, loadSettings() {} }
  const code = segment('function setTab(', "\ndocument.querySelectorAll('.tab').forEach")
  vm.runInNewContext(code + '\nsetTab("reverse");', context)
  assert.equal(document.getElementById('composition').disabled, true)
  vm.runInNewContext(code + '\nsetTab("iterate");', context)
  assert.equal(document.getElementById('composition').disabled, true)
  vm.runInNewContext(code + '\nsetTab("gen");', context)
  assert.equal(document.getElementById('composition').disabled, false)
})

test('composition options use geometric previews and synchronize the submitted value', () => {
  const { document } = parseHTML(source)
  const options = [...document.querySelectorAll('.composition-option')]
  assert.equal(options.length, 14)
  assert.ok(options.every((option) => option.querySelector('svg')))
  assert.equal(options.filter((option) => option.getAttribute('aria-pressed') === 'true').length, 1)
  assert.equal(options.find((option) => option.getAttribute('aria-pressed') === 'true').getAttribute('data-composition'), document.getElementById('composition').value)

  const context = { document, $: (id) => document.getElementById(id), state: {} }
  const code = source.slice(source.indexOf("document.querySelectorAll('.composition-option').forEach((option) => {\r\n  option.onclick"), source.indexOf("// ── 相机雷达"))
  vm.runInNewContext(code, context)
  options.find((option) => option.dataset.composition === 'scale_contrast').click()
  assert.equal(document.getElementById('composition').value, 'scale_contrast')
  assert.deepEqual(options.map((option) => option.getAttribute('aria-pressed')), ['false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'true', 'false', 'false', 'false'])
})


test('the camera side view selects elevation and keeps the latest request result', async () => {
  const { document } = parseHTML(source)
  const $ = (id) => document.getElementById(id)
  const requests = []
  const state = { cam: { azimuth: 135, elevation: 0, distance: 'wide shot', extras: {} } }
  const context = vm.createContext({ $, document, state,
    post: (path, payload) => new Promise((resolve) => {
      requests.push({ path, payload: structuredClone(payload), resolve })
    }),
  })
  const code = segment('const AZ =', '// ── 图片')
  vm.runInContext(code + '\ndrawRadar = () => {}; renderCamElevation(); updateCamElevation();', context)
  assert.equal($('camStyle'), null)
  assert.doesNotMatch(document.querySelector('.cam-views').parentElement.textContent, /Multiple-Angles/)
  const buttons = [...$('camElevation').querySelectorAll('button')]
  assert.deepEqual(buttons.map((button) => Number(button.dataset.elevation)), [60, 30, 0, -30])
  for (let i = 1; i < buttons.length; i++) {
    assert.ok(parseFloat(buttons[i - 1].style.top) < parseFloat(buttons[i].style.top))
  }
  assert.equal(buttons[2].getAttribute('aria-pressed'), 'true')
  buttons[0].click()
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true')
  assert.equal($('camSightline').style.transform, 'rotate(-60deg)')
  buttons[3].click()
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'false')
  assert.equal(buttons[3].getAttribute('aria-pressed'), 'true')
  assert.equal($('camSightline').style.transform, 'rotate(30deg)')
  assert.deepEqual(requests.map(({ path, payload }) => [path, payload.azimuth, payload.distance, payload.elevation]), [
    ['/camera', 135, 'wide shot', 60], ['/camera', 135, 'wide shot', -30],
  ])
  assert.ok(requests.every(({ payload }) => !Object.hasOwn(payload, 'style')))
  requests[1].resolve({ text: 'back-right quarter view low-angle shot wide shot' })
  await new Promise(setImmediate)
  requests[0].resolve({ text: 'outdated result' })
  await new Promise(setImmediate)
  assert.match($('camOut').textContent, /low-angle shot/)
})


test('every functional panel toggles independently and keeps its original content', () => {
  const { document } = parseHTML(source)
  const $ = (id) => document.getElementById(id)
  const brief = $('brief')
  brief.value = 'Keep this text when folded.'
  let radarDraws = 0
  const context = vm.createContext({ document, $, state: {}, rulesData: null,
    drawRadar: () => { radarDraws++ }, loadRules() {}, loadSettings() {} })
  vm.runInContext(segment('function setCardExpanded(', "\ndocument.querySelectorAll('.tab').forEach"), context)
  const cards = [...document.querySelectorAll('.card')]
  assert.ok(cards.length > 0)
  for (const card of cards) {
    const buttons = card.querySelectorAll('.card-toggle')
    assert.equal(buttons.length, 1)
    const button = buttons[0]
    const content = $(button.getAttribute('aria-controls'))
    assert.ok(card.contains(content) && button.textContent.trim())
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    button.click()
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(content.hasAttribute('hidden'), true)
    assert.equal(card.classList.contains('is-collapsed'), true)
    button.click()
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    assert.equal(content.hasAttribute('hidden'), false)
    assert.equal(card.classList.contains('is-collapsed'), false)
  }
  assert.equal($('brief'), brief)
  assert.equal(brief.value, 'Keep this text when folded.')
  assert.equal(radarDraws, 1)

  const refine = $('card-refine').querySelector('.card-toggle')
  const generate = $('card-gen').querySelector('.card-toggle')
  refine.click()
  vm.runInContext('setTab("refine");', context)
  assert.equal(refine.getAttribute('aria-expanded'), 'false')
  assert.equal(generate.getAttribute('aria-expanded'), 'true')
  vm.runInContext('setTab("refine", true);', context)
  assert.equal(refine.getAttribute('aria-expanded'), 'true')
})

test('result length bar reports paragraph count for multi-paragraph prose and omits it for single block or Layout JSON', () => {
  const { document } = parseHTML('<html><body><textarea id="outPos"></textarea><div id="outLen"></div><div id="outKv"></div><div id="outNotes"></div></body></html>')
  const code = segment('function renderResult(', '// ── 动作')
  const $ = (id) => document.getElementById(id)

  vm.runInNewContext(helpers + code + '\nrenderResult(result);', {
    document, $, state: {},
    result: { positive: 'Para one.\n\nPara two.\n\nPara three.', length: { words: 6, value: 9 }, notes: [] },
  })
  assert.equal($('outLen').textContent, '正文 6 词 / 约 9 token · 3 段')

  vm.runInNewContext(helpers + code + '\nrenderResult(result);', {
    document, $, state: {},
    result: { positive: 'Single paragraph only.', length: { words: 3, value: 5 }, notes: [] },
  })
  assert.equal($('outLen').textContent, '正文 3 词 / 约 5 token')

  vm.runInNewContext(helpers + code + '\nrenderResult(result);', {
    document, $, state: {},
    result: { positive: '{\n\n"summary":{"caption":"Layout"}}', length: { words: 3, value: 5 }, notes: [] },
  })
  assert.equal($('outLen').textContent, '正文 3 词 / 约 5 token')
})

test('MOSS Layout switches are independent; WD14 disables only the reverse switch', () => {
  const { document } = parseHTML(source)
  const $ = (id) => document.getElementById(id)
  const engine = $('engine')
  engine.querySelector('option[value="vlm"]').selected = true
  const state = { family: 'anima', families: [{ id: 'anima', label: 'Anima', kind: 'tag+NL' }, { id: 'moss', label: 'MOSS-Image', kind: 'NL+layout' }] }
  const context = vm.createContext({ document, $, state })
  vm.runInContext(helpers + segment('function renderFams(', 'function setTab(') + '\nrenderFams();', context)
  const field = $('bboxStyleField')
  const gen = $('genBboxStyle')
  assert.equal(gen.getAttribute('role'), 'switch')
  assert.equal($('bboxStyle').getAttribute('role'), 'switch')
  assert.ok($('genBboxStyleField').classList.contains('hidden'))
  assert.ok(field.classList.contains('hidden'))
  $('fams').lastElementChild.click()
  assert.equal(state.family, 'moss')
  assert.ok(!field.classList.contains('hidden'))
  assert.ok(!$('genBboxStyleField').classList.contains('hidden'))
  assert.ok(!gen.checked && !$('bboxStyle').checked)
  assert.ok($('card-gen').contains(gen) && $('card-reverse').contains($('bboxStyle')))
  assert.match($('genBboxHint').textContent, /bbox_coord_space: abs_centralized，bbox_format: yxyx/)
  assert.equal($('bboxStyle').disabled, false)
  state.result = { family: 'moss', mode: 'gen', bboxStyle: false }
  gen.checked = true
  vm.runInContext('syncBboxStyle();', context)
  assert.ok(!$('bboxPrevious').classList.contains('hidden'))
  assert.ok(!$('bboxStyle').checked)
  $('bboxStyle').checked = true
  engine.querySelector('option[value="wd14"]').selected = true
  vm.runInContext('syncBboxStyle();', context)
  assert.equal($('bboxStyle').disabled, true)
  assert.equal($('bboxStyle').checked, false)
  assert.equal(gen.checked, true)
  assert.ok(!gen.disabled)
  assert.match($('bboxHint').textContent, /WD14 不提供坐标/)
  engine.querySelector('option[value="wd14"]').selected = false
  engine.querySelector('option[value="vlm"]').selected = true
  vm.runInContext('syncBboxStyle();', context)
  assert.equal($('bboxStyle').disabled, false)
  assert.equal($('bboxStyle').checked, true)
  assert.match($('organizeLabel').textContent, /原图重试/)
  $('fams').firstElementChild.click()
  assert.ok(field.classList.contains('hidden') && $('genBboxStyleField').classList.contains('hidden'))
  assert.match($('organizeLabel').textContent, /LLM/)
})

test('only checked MOSS requests send bboxStyle; other families and modes never inherit the switches', async () => {
  const { document } = parseHTML(source)
  const $ = (id) => document.getElementById(id)
  const requests = []
  const state = { family: 'moss', imageB64: 'test', families: [{ id: 'moss', kind: 'NL+layout' }, { id: 'anima', kind: 'tag+NL' }] }
  const context = vm.createContext({ document, $, state,
    escapeHtml: s => s, cabinetSelection: () => [{ id: 'ink', mode: 'blend' }],
    busy() {}, renderResult() {}, renderEngineInfo() {}, setStatus() {},
    post: async (path, body) => { requests.push({ path, body }); return { ok: true } } })
  const code = segment('async function run(', "$('runGen').onclick")
  await vm.runInContext(code + '\nrun("reverse")', context)
  assert.deepEqual(requests[0].body.cabinetSelection, [{ id: 'ink', mode: 'blend' }])
  assert.equal(Object.hasOwn(requests[0].body, 'bboxStyle'), false)
  $('bboxStyle').checked = true
  await vm.runInContext(code + '\nrun("reverse")', context)
  assert.equal(requests[1].body.bboxStyle, true)
  const run = async mode => {
    const count = requests.length
    await vm.runInContext(`run("${mode}")`, context)
    assert.equal(requests.length, count + 1)
    return requests.at(-1).body
  }
  assert.ok(!Object.hasOwn(await run('gen'), 'bboxStyle'))
  $('bboxStyle').checked = false
  $('genBboxStyle').checked = true
  const gen = await run('gen')
  assert.equal(gen.bboxStyle, true)
  assert.equal(gen.mode, 'gen')
  assert.deepEqual(gen.cabinetSelection, [{ id: 'ink', mode: 'blend' }])
  assert.ok(!Object.hasOwn(await run('reverse'), 'bboxStyle'))
  $('bboxStyle').checked = true
  for (const mode of ['iterate', 'refine']) assert.ok(!Object.hasOwn(await run(mode), 'bboxStyle'))
  state.family = 'anima'
  for (const mode of ['gen', 'reverse']) assert.ok(!Object.hasOwn(await run(mode), 'bboxStyle'))
})

test('the result preserves compact Layout JSON and marks the coordinate system rather than a prose budget', () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  const positive = JSON.stringify({ summary: { caption: 'A poster.' }, items: [{ label: 'object', caption: 'Sky.', bbox: [-768, -432, 768, 432] }],
    bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' })
  vm.runInNewContext(helpers + segment('function renderResult(', '// ── 动作') + '\nrenderResult(result);', {
    document, $, state: {}, result: { positive, bboxStyle: true, length: { words: 1, value: 20 } },
  })
  assert.equal($('outPos').value, positive)
  assert.match($('outLen').textContent, /Layout JSON.*yxyx/)
  assert.doesNotMatch($('outLen').textContent, /token/)
})

test('Web MOSS canvas controls validate custom dimensions and submit independent reverse fit settings', () => {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', {
      configurable: true,
      get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? '' },
      set(value) {
        for (const option of this.querySelectorAll('option')) {
          if (option.value === value) option.setAttribute('selected', '')
          else option.removeAttribute('selected')
        }
      },
    })
  }
  const stored = new Map()
  const state = {
    family: 'moss', families: [{ id: 'moss', kind: 'NL+layout' }], result: null,
    imageMeta: { originalWidth: 1728, originalHeight: 3072, imageWidth: 864, imageHeight: 1536, imageResized: true },
    imageDataUrl: 'data:image/png;base64,current',
  }
  const context = vm.createContext({
    document, $, state,
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) },
  })
  const shared = readFileSync(new URL('./public/layout-canvas.js', import.meta.url), 'utf8')
  const canvasUi = segment('const CANVAS_STORAGE_KEYS', '// ── 功能框')
  vm.runInContext(shared + '\n' + canvasUi, context)

  $('genBboxStyle').checked = true
  vm.runInContext('syncCanvas("gen")', context)
  $('genCanvasMode').value = 'custom'
  $('genCanvasMode').onchange({ target: $('genCanvasMode') })
  assert.equal($('genCanvasWidth').value, '1024')
  $('genCanvasWidth').value = '1000'
  $('genCanvasWidth').oninput({ target: $('genCanvasWidth') })
  assert.match($('genCanvasError').textContent, /宽度须为 16 的正整数倍/)
  assert.ok(!$('genCanvasSuggest').classList.contains('hidden'))
  $('genCanvasWidth').dispatchEvent(new document.defaultView.Event('blur'))
  assert.equal($('genCanvasWidth').value, '1000')
  assert.equal(vm.runInContext('canvasSubmission("gen", null).canvas', context), null)
  assert.match($('genCanvasSuggest').textContent, /点击应用，不会自动修改/)
  $('genCanvasSuggest').onclick()
  assert.equal($('genCanvasWidth').value, '1008')
  assert.equal($('genCanvasError').textContent, '')
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('canvasSubmission("gen", null).canvas', context))),
    { width: 1008, height: 1536, fit: 'contain' })

  $('bboxStyle').checked = true
  vm.runInContext('syncCanvas("reverse")', context)
  assert.equal($('reverseCanvasWidth').value, '1728')
  assert.equal($('reverseCanvasHeight').value, '3072')
  const followed = vm.runInContext('canvasSubmission("reverse", state.imageMeta).canvas', context)
  assert.deepEqual(JSON.parse(JSON.stringify(followed)), { width: 1728, height: 3072, fit: 'contain' })
  $('reverseCanvasMode').value = 'custom'
  $('reverseCanvasMode').onchange({ target: $('reverseCanvasMode') })
  $('reverseCanvasWidth').value = '1024'
  $('reverseCanvasWidth').oninput({ target: $('reverseCanvasWidth') })
  assert.equal($('reverseCanvasHeight').value, '1824')
  assert.ok(!$('reverseCanvasFitRow').classList.contains('hidden'))
  $('reverseCanvasFit').value = 'stretch'
  $('reverseCanvasFit').onchange({ target: $('reverseCanvasFit') })
  const custom = vm.runInContext('canvasSubmission("reverse", state.imageMeta).canvas', context)
  assert.deepEqual(JSON.parse(JSON.stringify(custom)), { width: 1024, height: 1824, fit: 'stretch' })
  assert.ok(stored.has('plCanvas.gen'))
  assert.ok(stored.has('plCanvas.reverse'))
})

function canvasPage() {
  const { document } = parseHTML(source)
  const $ = id => document.getElementById(id)
  for (const el of document.querySelectorAll('select')) {
    Object.defineProperty(el, 'value', { value: el.value || '', writable: true, configurable: true })
  }
  $('bboxStyle').checked = true
  const state = { result: null, family: 'moss', families: [{ id: 'moss', kind: 'NL+layout' }],
    imageDataUrl: 'data:image/png;base64,current', imageB64: 'scaled', imageId: 1,
    imageMeta: { originalWidth: 2048, originalHeight: 3072, imageWidth: 1024, imageHeight: 1536, imageResized: true } }
  const copied = []
  const context = vm.createContext({ document, $, state, copy: value => copied.push(value) })
  const shared = readFileSync(new URL('./public/layout-canvas.js', import.meta.url), 'utf8')
  const canvasUi = segment('const CANVAS_STORAGE_KEYS', '// ── 功能框')
  vm.runInContext(shared + '\n' + canvasUi, context)
  vm.runInContext('canvasEdit("reverse", "preset", [1024,1024], true)', context)
  const data = { summary: { caption: 'A centered subject.' }, items: [{ label: 'subject', caption: 'center', bbox: [-256, -256, 256, 256] }],
    bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  const result = {
    positive: JSON.stringify(data), bboxStyle: true,
    layout: { width: 1024, height: 1024, fit: 'contain', sourceWidth: 1024, sourceHeight: 1536, key: '1024x1024:contain' },
    layoutKey: '1024x1024:contain',
  }
  Object.assign(context, { cabinetSelection: () => [], busy() {}, renderEngineInfo() {}, setStatus() {}, escapeHtml: s => s,
    renderResult(r) { state.result = r; context.renderPreview(r); context.updateResultWarnings() },
    post: async () => result })
  vm.runInContext(segment('async function run(', "$('runGen').onclick"), context)
  return { $, state, context, copied, data, result }
}

test('Web iteration keeps original canvas on transfer, unlocks explicitly and resets for new geometry', async () => {
  const { $, state, context, result, data } = canvasPage()
  const requests = []
  data.items[0].label = 'object'
  result.positive = JSON.stringify(data)
  state.result = result
  context.setTab = () => {}
  context.post = async (_url, payload) => { requests.push(payload); return result }
  vm.runInContext(segment("$('iterPos').oninput", "$('iterImageAssist').onchange")
    + segment("$('toIterate').onclick", "$('probe').onclick"), context)
  $('outPos').value = result.positive
  $('toIterate').onclick()
  assert.ok(!$('iterLockField').classList.contains('hidden'))
  assert.equal($('iterLock').checked, true)
  assert.match($('iterLockHint').textContent, /1 个框 · 1024x1024/)
  $('iterPos').value = result.positive.replace('centered', 'blue')
  $('iterPos').oninput()
  await context.run('iterate')
  assert.equal(requests.at(-1).lockLayout, true)
  assert.equal(requests.at(-1).params.size, '1024x1024')
  assert.equal(requests.at(-1).layoutCanvas, undefined)
  $('iterLock').checked = false
  $('iterLock').onchange()
  assert.match($('iterLockHint').textContent, /已解锁/)
  const edited = $('iterPos').value
  $('iterPos').value = edited.slice(0, -1)
  $('iterPos').oninput()
  assert.ok($('iterLockField').classList.contains('hidden'))
  $('iterPos').value = edited.replace('blue', 'green')
  $('iterPos').oninput()
  assert.equal($('iterLock').checked, false)
  assert.equal(state.iterLayout.size, '1024x1024')
  state.family = 'anima'
  context.syncIterationLock()
  assert.ok($('iterLockField').classList.contains('hidden'))
  state.family = 'moss'
  context.syncIterationLock()
  assert.equal($('iterLock').checked, false)
  await context.run('iterate')
  assert.equal(requests.at(-1).lockLayout, false)
  assert.equal(requests.at(-1).params, undefined)
  $('toIterate').onclick()
  assert.equal($('iterLock').checked, true)
  $('iterLock').checked = false
  $('iterLock').onchange()
  $('iterPos').value = result.positive.replace('-256', '-128')
  $('iterPos').oninput()
  assert.equal($('iterLock').checked, true)
  assert.match($('iterLockHint').textContent, /缺少原尺寸/)
  await context.run('iterate')
  assert.equal(requests.at(-1).params, undefined)
  $('iterPos').value = 'A plain caption.'
  $('iterPos').oninput()
  assert.ok($('iterLockField').classList.contains('hidden'))
  await context.run('iterate')
  assert.equal(requests.at(-1).lockLayout, undefined)
  state.family = 'anima'
  $('toIterate').onclick()
  assert.ok($('iterLockField').classList.contains('hidden'))
  await context.run('iterate')
  assert.equal(requests.at(-1).lockLayout, undefined)
})

test('Web MOSS preview exports complete JSON and invalidates the original overlay on fit, size or image changes', async () => {
  const { $, state, context, copied, data } = canvasPage()
  await context.run('reverse')
  const overlay = () => $('plPreview').querySelector('.pl-preview-bg')
  assert.equal(overlay().getAttribute('src'), state.imageDataUrl)
  assert.equal(state.result.layoutPreview.sourceWidth, 2048)
  assert.doesNotMatch(JSON.stringify([state.result, state.preview]), /base64|scaled/)
  assert.ok(!$('copyLayoutFull').classList.contains('hidden'))
  $('copyLayoutFull').onclick()
  assert.equal(copied.length, 1)
  const full = JSON.parse(copied[0])
  assert.equal(full.width, 1024)
  assert.equal(full.height, 1024)
  assert.equal(full.summary.caption, data.summary.caption)

  $('reverseCanvasFit').onchange({ target: { value: 'recompose' } })
  assert.equal(overlay(), null)
  assert.match($('canvasPrevious').textContent, /画布设置已更改/)
  $('reverseCanvasFit').onchange({ target: { value: 'contain' } })
  assert.ok(overlay())
  $('reverseCanvasWidth').oninput({ target: { value: '1536' } })
  assert.equal(overlay(), null)
  $('reverseCanvasWidth').oninput({ target: { value: '1024' } })
  assert.ok(overlay())
  state.imageId++
  state.imageDataUrl = 'data:image/png;base64,replaced'
  context.syncAllCanvas()
  assert.equal(overlay(), null)
  assert.equal($('plPreview').querySelectorAll('.pl-preview-box').length, 1)
})

test('Web reverse binds image A before awaiting the response even if B has the same resolution', async () => {
  const { $, state, context, result } = canvasPage()
  let finish, submitted
  context.post = (path, payload) => new Promise(resolve => { submitted = payload; finish = resolve })
  const pending = context.run('reverse')
  assert.equal(submitted.imageB64, 'scaled')
  assert.doesNotMatch(JSON.stringify(submitted), /base64,current/)
  state.imageId++
  state.imageDataUrl = 'data:image/png;base64,replaced'
  state.imageB64 = 'new-image'
  finish(result)
  await pending
  assert.equal(state.result.layoutPreview.imageId, 1)
  assert.equal($('plPreview').querySelector('.pl-preview-bg'), null)
  assert.match($('canvasPrevious').textContent, /反推图片已更换/)
})
