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
import { validateOutput, validateTask, compileResultLayout, repairInstruction } from './output.js'
import { bboxInstruction, bboxTargetSize } from './moss-bbox.js'
import { cleanNibbles, nibblesCheck } from './nibbles.js'
import { buildUser, buildSystem, finalizeText, stripForbidden, stripQualityAndSafety } from './engine.js'
import { reviewPrompt } from './prompt-quality.js'
import { COMPOSITION_MODES, resolveComposition } from './art-direction.js'

const rules = JSON.parse(readFileSync(new URL('./rules.json', import.meta.url)))
const compositionLibrary = JSON.parse(readFileSync(new URL('./composition-library.json', import.meta.url)))
const compositionLedger = JSON.parse(readFileSync(new URL('./composition-ledger.json', import.meta.url)))
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)))
const close = (server) => new Promise((r) => { server.closeAllConnections?.(); server.close(r) })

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
