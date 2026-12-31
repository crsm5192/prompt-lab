// Layout 编译器测试：基准值来自官方 references/layout.md 的换算验算
// （1536×1024 画布，杯子草稿框 [176,224,800,864] → [-288,-592,352,32]）
import assert from 'node:assert'
import { applyLayoutLock, compileLayoutDraft, createLayoutLock, looksLikeLayoutDraft } from './moss-layout.js'
import { createLayoutTags } from './moss-iteration.js'

let pass = 0, fail = 0
function t(label, fn) {
  try { fn(); pass++; console.log(`  ✓ ${label}`) }
  catch (e) { fail++; console.log(`  ✗ ${label}\n      ${e.message}`) }
}
const eq = (a, b, msg) => assert.strictEqual(a, b, msg || `${JSON.stringify(a)} !== ${JSON.stringify(b)}`)

console.log('='.repeat(70))
console.log(' MOSS-Image Layout 编译器')
console.log('='.repeat(70))

const draft = {
  width: 1536, height: 1024,
  bbox_coord_space: 'abs', bbox_format: 'xyxy',
  summary: { meta: ['product campaign', 'studio photography'], canvas: 'single',
    caption: 'A warm studio campaign for a handmade ceramic cup.' },
  items: [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
  ],
}

t('官方换算验算：杯子框 [-288,-592,352,32]', () => {
  const out = JSON.parse(compileLayoutDraft(draft))
  eq(out.items[0].bbox.join(','), '-288,-592,352,32')
})
t('输出为单行模型格式 yxyx / abs_centralized', () => {
  const s = compileLayoutDraft(draft)
  eq(s, JSON.stringify(s && JSON.parse(s)))
  const j = JSON.parse(s)
  eq(j.bbox_format, 'yxyx')
  eq(j.bbox_coord_space, 'abs_centralized')
  assert(!('width' in j) && !('height' in j), '画布尺寸不应进 prompt')
})
t('文字字段逐字保留', () => {
  const j = JSON.parse(compileLayoutDraft(draft))
  eq(j.items[1].text, '把日常，过成诗。')
})
t('1024×1024 画布中心为原点', () => {
  const out = JSON.parse(compileLayoutDraft({
    ...draft, width: 1024, height: 1024,
    items: [{ label: 'object', caption: 'x', bbox: [0, 0, 512, 512] }],
  }))
  eq(out.items[0].bbox.join(','), '-512,-512,0,0')
})
t('小数边缘：左/下取整、右/上取整', () => {
  const out = JSON.parse(compileLayoutDraft({
    ...draft, width: 1024, height: 1024,
    items: [{ label: 'object', caption: 'x', bbox: [10.4, 20.6, 300.2, 400.8] }],
  }))
  // x1→floor(10.4)=10-512=-502；y1→floor(20.6)=20-512=-492
  // x2→ceil(300.2)=301-512=-211；y2→ceil(400.8)=401-512=-111
  eq(out.items[0].bbox.join(','), '-492,-502,-111,-211')
})
t('caption 草稿直接返回文本', () => {
  eq(compileLayoutDraft({ caption: 'A cat.' }), 'A cat.')
})
t('未知字段拒绝（防创意被静默吞掉）', () => {
  assert.throws(() => compileLayoutDraft({ ...draft, items: [{ ...draft.items[0], id: 1 }] }),
    /未知字段/)
})
t('缺 text 字段的 text 元素拒绝', () => {
  assert.throws(() => compileLayoutDraft({
    ...draft, items: [{ label: 'text', caption: 'x', bbox: [0, 0, 100, 100] }],
  }), /text 元素必须有 text 字段/)
})
t('非 16 倍数尺寸拒绝', () => {
  assert.throws(() => compileLayoutDraft({ ...draft, width: 1000 }), /16 的正整数倍/)
})
t('出界框拒绝', () => {
  assert.throws(() => compileLayoutDraft({
    ...draft, items: [{ label: 'object', caption: 'x', bbox: [-10, 0, 100, 100] }],
  }), /超出/)
})
t('识别器：草稿认得出来，caption 和散文不误判', () => {
  eq(looksLikeLayoutDraft(JSON.stringify(draft)), true)
  eq(looksLikeLayoutDraft('{"caption":"A cat."}'), false)
  eq(looksLikeLayoutDraft('1girl, solo, long hair'), false)
})

console.log('\n[11] normalizeLayoutOutput：两种输出形态都接管')

// ── normalizeLayoutOutput：两种输出形态都接管 ──
import { normalizeLayoutOutput } from './moss-layout.js'

t('草稿 → 编译并带尺寸', () => {
  const r = normalizeLayoutOutput(JSON.stringify(draft))
  eq(r.kind, 'compiled')
  eq(r.width, 1536); eq(r.height, 1024)
  eq(JSON.parse(r.positive).items[0].bbox.join(','), '-288,-592,352,32')
})
t('模型自算的中心化坐标 → 校验后原样放行', () => {
  const j = { summary: { caption: 'x' },
    items: [{ label: 'text', caption: 't', text: 'HI', bbox: [-512, -512, 0, 0] }],
    bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  const r = normalizeLayoutOutput(JSON.stringify(j))
  eq(r.kind, 'model')
  eq(JSON.parse(r.positive).items[0].bbox.join(','), '-512,-512,0,0')
})
t('中心化坐标顺序错误 → 拒绝', () => {
  const j = { summary: { caption: 'x' },
    items: [{ label: 'text', caption: 't', text: 'HI', bbox: [0, 0, -512, -512] }],
    bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  assert.throws(() => normalizeLayoutOutput(JSON.stringify(j)), /正宽高/)
})
t('草稿缺尺寸 → draft-incomplete，回填后可编译', () => {
  const noSize = { ...draft }
  delete noSize.width; delete noSize.height
  const r1 = normalizeLayoutOutput(JSON.stringify(noSize))
  eq(r1.kind, 'draft-incomplete')
  // 模拟 server 从 params.size 回填
  const backfilled = { ...JSON.parse(r1.positive), width: 1536, height: 1024 }
  const r2 = normalizeLayoutOutput(JSON.stringify(backfilled))
  eq(r2.kind, 'compiled')
  eq(JSON.parse(r2.positive).items[0].bbox.join(','), '-288,-592,352,32')
})
t('caption 散文 → null', () => {
  eq(normalizeLayoutOutput('1girl, solo'), null)
})

t('864×1536 全图框和偏置局部框：两种输入只换轴一次，正向仅含模型字段', () => {
  const scene = { ...draft, width: 864, height: 1536, summary: { caption: 'A kite in the sky.' },
    items: [{ label: 'object', caption: 'A wide expanse of sky.', bbox: [0, 0, 864, 1536] },
      { label: 'object', caption: 'Soft watercolor washes.', bbox: [0, 0, 864, 1536] },
      { label: 'object', caption: 'The red kite.', bbox: [500, 100, 800, 400] }] }
  const opts = { bboxStyle: true, targetSize: '864x1536' }
  const r = normalizeLayoutOutput(JSON.stringify(scene), opts)
  const model = JSON.parse(r.positive)
  assert.deepStrictEqual(Object.keys(model), ['summary', 'items', 'bbox_coord_space', 'bbox_format'])
  eq(model.summary.canvas, 'single')
  assert.deepStrictEqual(model.items.map(it => it.bbox), [[-768, -432, 768, 432], [-768, -432, 768, 432], [-668, 68, -368, 368]])
  eq(normalizeLayoutOutput(r.positive, opts).positive, r.positive)
  assert.throws(() => normalizeLayoutOutput(JSON.stringify(scene), { ...opts, targetSize: '1536x864' }), /画布/)
})
t('中心坐标不得混用坐标系、越界、退化、漏字段或带入草稿元数据', () => {
  const model = JSON.parse(compileLayoutDraft(draft))
  const normalize = change => normalizeLayoutOutput(JSON.stringify({ ...model, ...change }), { bboxStyle: true, size: '1536x1024' })
  for (const change of [{ bbox_coord_space: 'abs' }, { bbox_format: 'xyxy' }, { summary: {} }, { items: [] }, { elements: [] },
    { items: [{ ...model.items[0], label: 'other' }] }, { items: [{ label: 'text', caption: 'Hi', bbox: [0, 0, 32, 32] }] }]) {
    assert.throws(() => normalize(change))
  }
  for (const bbox of [[-513, 0, 512, 300], [0, -769, 50, 0], [0, 0, 513, 10], [0, 0, 10, 769], [0, 0, 0, 1], [0, 0, 1.5, 1], [0, 0, 1]]) {
    assert.throws(() => normalize({ items: [{ ...model.items[0], bbox }] }))
  }
  const result = JSON.parse(normalize({ width: 1536, height: 1024 }).positive)
  assert.ok(!('width' in result) && !('height' in result))
})

t('几何锁：9 个框全部漂移，仅合入文字；再迭代中心坐标不换轴', () => {
  const poster = { ...draft, width: 1536, height: 864,
    items: Array.from({ length: 9 }, (_, i) => ({ label: i ? 'object' : 'character', caption: `Subject ${i}.`,
      bbox: [20.5 + i * 100, 12, 132 + i * 100, 640.1] })) }
  const lock = createLayoutLock(JSON.stringify(poster))
  eq(lock.size, '1536x864')
  const edited = JSON.parse(lock.prompt)
  edited.summary = { caption: 'Evening.', canvas: 'collage', meta: ['dusk'], palette: ['orange'] }
  edited.items.forEach((item, i) => Object.assign(item, { bbox: [-512, -512, 512, 512], caption: `New ${i}.`, tags: ['night'], palette: ['blue'] }))
  const output = applyLayoutLock(lock, JSON.stringify(edited))
  const j = JSON.parse(output)
  assert.deepStrictEqual(j.summary, { ...edited.summary, canvas: 'single' })
  assert.deepStrictEqual(j.items[0].bbox, [-420, -748, 209, -636])
  assert.deepStrictEqual(j.items, JSON.parse(compileLayoutDraft(poster)).items.map((item, i) =>
    ({ ...item, caption: `New ${i}.`, tags: ['night'], palette: ['blue'] })))
  assert.doesNotMatch(output, /sourceIndex|width|height/)
  const again = createLayoutLock(output, lock.size)
  eq(applyLayoutLock(again, again.prompt), output)
  const draftReply = { ...poster, items: poster.items.map(item => ({ ...item, caption: 'An updated subject.' })) }
  const legacy = JSON.parse(applyLayoutLock(lock, JSON.stringify(draftReply)))
  assert.deepStrictEqual(legacy.items.map(item => item.bbox), j.items.map(item => item.bbox))
})
t('几何锁：同标签元素交换或归属不明不能错配文字；可核实时兼容无临时序号的旧回复', () => {
  const lock = createLayoutLock(JSON.stringify({ ...draft, items: [draft.items[0],
    { label: 'object', caption: 'A teapot.', bbox: [800, 200, 1300, 750] }] }))
  const merge = items => applyLayoutLock(lock, JSON.stringify({ ...lock.base, items }))
  assert.throws(() => merge(JSON.parse(lock.prompt).items.reverse()), /顺序/)
  assert.throws(() => merge([...lock.base.items].reverse()), /顺序/)
  const edits = lock.base.items.map(item => ({ ...item, bbox: [0, 0, 20, 20] }))
  edits[0].caption = 'A golden cup.'
  eq(JSON.parse(merge(edits)).items[0].caption, 'A golden cup.')
  edits[1].caption = 'A blue teapot.'
  assert.throws(() => merge(edits), /sourceIndex/)
  assert.throws(() => merge([edits[0]]), /数量/)
})
t('几何锁：保护原画布与可选字段，拒绝错误结构或不完整原稿', () => {
  eq(createLayoutLock('A cup on a table.'), null)
  const noGrid = { ...draft, width: undefined, height: undefined }
  assert.throws(() => createLayoutLock(JSON.stringify(noGrid)), /width/)
  const lock = createLayoutLock(JSON.stringify(noGrid), '1536×1024')
  const edit = JSON.parse(lock.prompt)
  delete edit.summary.meta
  delete edit.items[1].bbox
  edit.items[1].text = '雨后\nA/B @ noon'
  const j = JSON.parse(applyLayoutLock(lock, JSON.stringify(edit)))
  assert.deepStrictEqual(j.summary.meta, draft.summary.meta)
  eq(j.items[1].text, edit.items[1].text)
  assert.deepStrictEqual(j.items[1].bbox, lock.base.items[1].bbox)
  for (const change of [{ label: 'object' }, { caption: '' }, { text: 1 }, { nested: true }]) {
    assert.throws(() => applyLayoutLock(lock, JSON.stringify({ ...edit, items: [edit.items[0], { ...edit.items[1], ...change }] })))
  }
  assert.throws(() => compileLayoutDraft({ ...draft, items: [
    { label: 'character', caption: 'A woman.', text: 'UNAUTHORIZED', bbox: [40, 40, 420, 900] },
  ] }), /仅允许出现在 label=text/)
})

const prefix = '(Masterpiece:1.20), best_quality, highres, @dorop_style_moss, (@tnari_style:0.85)'
const tagged = createLayoutLock(JSON.stringify({ ...draft, summary: { caption: prefix + ', A blue cup.' } }))
const iterateCaption = (feedback, caption = 'A red cup.', hardNote) => {
  const edit = structuredClone(tagged.base)
  edit.summary.caption = caption
  const fix = createLayoutTags(tagged, feedback, hardNote)
  return fix ? JSON.parse(fix(JSON.stringify(edit), true)).summary.caption : caption
}

t('标签保护：缺词、改权重、重复、乱序均恢复原样，原样输入不改标点且多轮幂等', () => {
  const wanted = prefix + ', A red cup.'
  for (const caption of ['A red cup.', '@tnari_style, (masterpiece:0.50), highres, highres, A red cup.',
    '@DOROP_STYLE_MOSS, best quality, A red cup.', wanted]) {
    const output = iterateCaption('只改杯子颜色', caption)
    eq(output, wanted)
    eq(iterateCaption('保持不变', output), output)
  }
  const punctuated = prefix + '\nA red cup, on a table.'
  eq(iterateCaption('只改颜色', punctuated), punctuated)
  eq(iterateCaption('只改颜色', 'absurdres, A red cup.'), wanted)
  const source = structuredClone(tagged.base)
  source.summary.caption = 'masterpiece best quality highres @dorop_style_moss @tnari_style\nA blue cup.'
  const fix = createLayoutTags(createLayoutLock(JSON.stringify(source)), '只改颜色')
  source.summary.caption = 'A red cup.'
  eq(JSON.parse(fix(JSON.stringify(source), true)).summary.caption, 'masterpiece, best quality, highres, @dorop_style_moss, @tnari_style, A red cup.')
})

t('标签保护：原字段、重复次数及数组位置；不覆盖描述、画内文字或调色板', () => {
  const data = structuredClone(draft)
  data.summary.caption = 'A cup rendered with @ink_style.'
  data.summary.meta = ['illustration', 'score_9', '[very aesthetic:: 1.30]', 'score_9']
  data.items[0].tags = ['blue', '(absurdres:0.90)', 'highres']
  data.items[0].caption = '((ultra detailed)), A blue cup.'
  data.items[1].caption = 'A red shop sign.'
  data.items[1].text = 'masterpiece @shop'
  const lock = createLayoutLock(JSON.stringify(data))
  const edit = structuredClone(lock.base)
  edit.summary = { caption: 'A red cup, highres, on a shelf.', meta: ['photograph', 'score_9'], palette: ['red'] }
  edit.items[0].caption = 'A red cup.'
  edit.items[0].tags = ['red', 'absurdres', '@ink_style']
  edit.items[1].text = 'Grand opening!'
  const fix = createLayoutTags(lock, '改成红色，并把招牌文字改成英文')
  const out = JSON.parse(fix(JSON.stringify(edit), true))
  eq(out.summary.caption, '@ink_style, A red cup, on a shelf.')
  assert.deepStrictEqual(out.summary.meta, ['photograph', ...data.summary.meta.slice(1)])
  assert.deepStrictEqual(out.items[0].tags, ['red', ...data.items[0].tags.slice(1)])
  eq(out.items[0].caption, '((ultra detailed)), A red cup.')
  eq(out.items[1].text, 'Grand opening!')
  assert.deepStrictEqual(out.summary.palette, ['red'])
  eq(fix(JSON.stringify(out), true), JSON.stringify(out))
})

t('标签保护：不把材质描述、邮箱、画内文字、分级词误当成要恢复的标签', () => {
  const data = structuredClone(draft)
  data.summary.caption = 'A high quality fabric, high quality silk and a masterpiece in a gallery. Contact info@example.test.'
  data.items[0].tags = ['blue', 'safe']
  data.items[1].text = 'best quality, @ink_style'
  const lock = createLayoutLock(JSON.stringify(data))
  const fix = createLayoutTags(lock, '只改颜色')
  assert(fix, '画内文字需要保护时应返回保护函数')
  eq(fix.hasTags, false)
  eq(fix.hasText, true)
  const edit = structuredClone(lock.base)
  edit.items[1].text = '被模型擅自改掉的字'
  eq(JSON.parse(fix(JSON.stringify(edit), true)).items[1].text, 'best quality, @ink_style')
})

t('标签保护：非目标删除、否定、保留、普通风格变化不授权清词', () => {
  for (const feedback of ['删除背景，保留质量词', '请不要删除质量词或触发词', '不要把 highres 去掉', '别删 @tnari_style',
    '不要擅自移除 best quality', '不许删掉触发词', '不要质量词丢失', '不要质量词被移除', '换成水彩风格，触发词不动',
    'do not remove highres or @tnari_style', "don't delete the quality tags"]) {
    eq(iterateCaption(feedback), prefix + ', A red cup.', feedback)
  }
})

t('标签保护：仅对明确指定的单词、列表、类别或替换放行，支持硬约束', () => {
  const withoutHighres = prefix.replace('highres, ', '') + ', A red cup.'
  for (const feedback of ['删除 highres', '把 highres 去掉', 'remove highres', '请去掉“highres”', '移除 highres，masterpiece 保留',
    '只删除质量词中的 highres', '保留质量词，只删 highres']) eq(iterateCaption(feedback), withoutHighres, feedback)
  eq(iterateCaption('只改颜色', 'A red cup.', '移除 highres'), withoutHighres)
  for (const feedback of ['删除所有质量词', '去掉 masterpiece / best quality / highres，保留触发词', 'remove all quality tags', '不要质量词']) {
    eq(iterateCaption(feedback), '@dorop_style_moss, (@tnari_style:0.85), A red cup.', feedback)
  }
  eq(iterateCaption('清除质量词，保留 highres'), 'highres, @dorop_style_moss, (@tnari_style:0.85), A red cup.')
  eq(iterateCaption('把 highres 和 @tnari_style 都去掉'), '(Masterpiece:1.20), best_quality, @dorop_style_moss, A red cup.')
  eq(iterateCaption('将 highres 换成 absurdres', 'absurdres, A red cup.'), withoutHighres.replace('A red cup.', 'absurdres, A red cup.'))
  for (const feedback of ['保留 masterpiece，@tnari_style 替换为 @new_style', 'replace @tnari_style with @new_style']) {
    eq(iterateCaption(feedback, '@new_style, A red cup.'), '(Masterpiece:1.20), best_quality, highres, @dorop_style_moss, @new_style, A red cup.')
  }
})

t('标签保护：改权重不能删词，保留类别例外，区分不要保留和不要移除', () => {
  for (const feedback of ['把 highres 的权重改成 0.8', 'change the highres weight to 0.8']) {
    eq(iterateCaption(feedback), prefix + ', A red cup.')
    eq(iterateCaption(feedback, '(highres:0.8), A red cup.'), prefix.replace('highres', '(highres:0.8)') + ', A red cup.')
  }
  for (const feedback of ['除了 highres，其它质量词都删掉', '删除所有质量词，除了 highres', 'remove all quality tags except highres']) {
    eq(iterateCaption(feedback), 'highres, @dorop_style_moss, (@tnari_style:0.85), A red cup.', feedback)
  }
  for (const feedback of ['不要保留 highres', 'highres 不要保留', 'do not keep highres']) {
    eq(iterateCaption(feedback), prefix.replace('highres, ', '') + ', A red cup.', feedback)
  }
})

t('画内文字保护：单文字仅明确要求修改时放行，否定与颜色/位置/光线/字体描述不授权', () => {
  const data = structuredClone(draft)
  data.items[1].caption = 'A red shop sign.'
  data.items[1].text = '把日常，过成诗。'
  const lock = createLayoutLock(JSON.stringify(data))
  const edited = () => {
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'NEW TEXT'
    return edit
  }
  for (const feedback of ['把招牌文字改成英文', '把招牌改成英文', 'translate the sign',
    'change the sign text to CLOSED',
    '改招牌写成 OPEN',
    'Change the sign to OPEN and set the scene at dusk',
    'Change the shirt to blue, set the scene at dusk and translate the sign.']) {
    const fix = createLayoutTags(lock, feedback)
    eq(fix.hasTags, false, feedback)
    eq(fix.hasText, false, feedback)
    eq(JSON.parse(fix(JSON.stringify(edited()), true)).items[1].text, 'NEW TEXT', feedback)
  }
  for (const feedback of ['改招牌', '改标题', '修改招牌', '重写招牌',
    '只改颜色', '把招牌颜色改成红色', '把招牌改成红色', '把招牌移到顶部',
    '把招牌改到顶部', '让招牌发光', '把招牌改成手写体', '用打字机字体写招牌', '不要改招牌',
    "don't change the sign", '保留招牌文字', 'keep the sign text',
    'Change the shirt to blue and set the scene at dusk.',
    '把招牌改成宋体', '把招牌改成打字效果', '把招牌改成夕阳下', '把招牌改成竖排',
    'Change the sign to Arial', 'Change the sign to typewritten', '把招牌改成更好的',
    'Change the shirt to cotton while the sign says OPEN',
    'Change the shirt to cotton and the sign says OPEN']) {
    const fix = createLayoutTags(lock, feedback)
    eq(fix.hasText, true, feedback)
    eq(JSON.parse(fix(JSON.stringify(edited()), true)).items[1].text, '把日常，过成诗。', feedback)
  }
  // 硬约束可明确授权，也可显式保留并覆盖反馈中的修改授权
  const hardEdit = createLayoutTags(lock, '只改颜色', '把招牌改成英文')
  eq(JSON.parse(hardEdit(JSON.stringify(edited()), true)).items[1].text, 'NEW TEXT')
  const hardKeep = createLayoutTags(lock, '改招牌', '保留招牌文字')
  eq(JSON.parse(hardKeep(JSON.stringify(edited()), true)).items[1].text, '把日常，过成诗。')
})

t('画内文字保护：多文字按旧值、序号、标题/副标题与招牌精确定位', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const run = (feedback, hardNote) => {
    const fix = createLayoutTags(lock, feedback, hardNote)
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'T1-new'
    edit.items[2].text = 'T2-new'
    edit.items[3].text = 'T3-new'
    const out = JSON.parse(fix(JSON.stringify(edit), true))
    return { fix, texts: out.items.slice(1).map(item => item.text) }
  }
  let r = run('把‘把日常，过成诗。’改成‘NEW’')
  eq(r.texts.join('|'), 'T1-new|Good Morning|OPEN')
  eq(r.fix.hasText, true)
  r = run('把把日常，过成诗。改成 NEW')
  eq(r.texts.join('|'), 'T1-new|Good Morning|OPEN')
  r = run('把第2个文字改成英文')
  eq(r.texts.join('|'), '把日常，过成诗。|T2-new|OPEN')
  r = run('把标题改成英文')
  eq(r.texts.join('|'), 'T1-new|Good Morning|OPEN')
  r = run('把副标题改成英文')
  eq(r.texts.join('|'), '把日常，过成诗。|T2-new|OPEN')
  r = run('改招牌')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|OPEN')
  r = run('把招牌文字改成英文')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|T3-new')
  r = run('Change the shirt to blue, set the scene at dusk and translate the sign.')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|T3-new')
  r = run('把招牌文字改成英文，不要改标题')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|T3-new')
  r = run('改招牌，不要改标题')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|OPEN')
  r = run('不要改招牌')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|OPEN')
  r = run('把招牌改成红色')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|OPEN')
  r = run('translate item 2')
  eq(r.texts.join('|'), 'T1-new|Good Morning|OPEN')
  r = run('translate items[2]')
  eq(r.texts.join('|'), '把日常，过成诗。|T2-new|OPEN')
  r = run('改第2项')
  eq(r.texts.join('|'), 'T1-new|Good Morning|OPEN')
  r = run('改第3项')
  eq(r.texts.join('|'), '把日常，过成诗。|T2-new|OPEN')
  r = run('把 OPEN 改成 CLOSED')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|T3-new')
  r = run('Change the sign text and the title text to English')
  eq(r.texts.join('|'), 'T1-new|Good Morning|T3-new')
  r = run('Change the sign text to English but the title stays')
  eq(r.texts.join('|'), '把日常，过成诗。|Good Morning|T3-new')
})

t('画内文字授权：实体序号、材质描述、翻译和对象新增不得误授权', () => {
  for (const textPosition of [0, 1, 2]) {
    const items = [
      { label: 'character', caption: 'A woman.', bbox: [40, 40, 420, 900] },
      { label: 'character', caption: 'A man.', bbox: [450, 40, 900, 900] },
      { label: 'text', caption: 'A shop sign.', text: 'OPEN', bbox: [500, 100, 900, 250] },
    ]
    ;[items[2], items[textPosition]] = [items[textPosition], items[2]]
    const lock = createLayoutLock(JSON.stringify({ ...draft, items }))
    for (const feedback of ['只改第一个人物的表情', '只把第二个人的衣服改成短裙', '请把第2个角色改成微笑']) {
      const fix = createLayoutTags(lock, feedback)
      const candidate = structuredClone(lock.base)
      candidate.items[textPosition].text = 'HACKED'
      eq(JSON.parse(fix(JSON.stringify(candidate), true)).items[textPosition].text, 'OPEN', `${feedback}; textPosition=${textPosition}`)
    }
  }

  const lock = createLayoutLock(JSON.stringify({ ...draft, items: [
    { label: 'character', caption: 'A woman.', bbox: [40, 40, 420, 900] },
    { label: 'text', caption: 'A shop sign.', text: 'OPEN', bbox: [500, 100, 900, 250] },
  ] }))
  const candidate = structuredClone(lock.base)
  candidate.items[1].text = 'HACKED'
  for (const feedback of ['将招牌改成木头', '把招牌改成磨砂亚克力', '把招牌改成磨砂玻璃', 'Change the sign to frosted acrylic']) {
    const fix = createLayoutTags(lock, feedback)
    eq(JSON.parse(fix(JSON.stringify(candidate), true)).items[1].text, 'OPEN', feedback)
  }
  const translated = createLayoutTags(lock, '把招牌文字翻译成英文')
  const deleted = structuredClone(lock.base)
  deleted.items.splice(1, 1)
  assert.throws(() => translated(JSON.stringify(deleted), false), /隐式删除原文字项/)
  const duplicated = structuredClone(lock.base)
  duplicated.items.push({ label: 'text', caption: 'Another sign.', text: 'NEW', bbox: [100, 500, 300, 600] })
  assert.throws(() => translated(JSON.stringify(duplicated), false), /未获授权的画内文字/)
  const objectText = structuredClone(lock.base)
  objectText.items[0].text = 'NEW TEXT'
  assert.throws(() => createLayoutTags(lock, '改人物衣服')(JSON.stringify(objectText), true), /只有 label=text/)
  assert.throws(() => createLayoutTags(lock, '改人物衣服')(JSON.stringify(objectText), false), /只有 label=text/)
})

t('画内文字保护：解锁可调序移动，不丢不错配，无法核实时明确报错', () => {
  const data = structuredClone(draft)
  data.items[1].text = '把日常，过成诗。'
  data.items.push({ label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] })
  const lock = createLayoutLock(JSON.stringify(data))
  const fix = createLayoutTags(lock, '只改颜色')
  eq(fix.hasText, true)

  const moved = structuredClone(lock.base)
  moved.items.reverse()
  moved.items[0].bbox = [100, 500, 700, 600]
  moved.items[0].text = 'HACKED'
  moved.items[1].text = 'HACKED'
  const out = JSON.parse(fix(JSON.stringify(moved), false))
  eq(out.items[0].text, 'Good Morning')
  eq(out.items[1].text, '把日常，过成诗。')

  const swapped = structuredClone(lock.base)
  swapped.items[1].text = 'Good Morning'
  swapped.items[2].text = '把日常，过成诗。'
  assert.throws(() => fix(JSON.stringify(swapped), false), /重试/)

  const ambiguous = structuredClone(lock.base)
  ambiguous.items[1].caption = 'Changed one.'
  ambiguous.items[1].bbox = [10, 10, 200, 200]
  ambiguous.items[1].text = 'HACK1'
  ambiguous.items[2].caption = 'Changed two.'
  ambiguous.items[2].bbox = [300, 300, 600, 600]
  ambiguous.items[2].text = 'HACK2'
  assert.throws(() => fix(JSON.stringify(ambiguous), false), /重试/)

  const dropped = structuredClone(lock.base)
  dropped.items.splice(1, 1)
  const restored = JSON.parse(fix(JSON.stringify(dropped), false))
  eq(restored.items[1].text, '把日常，过成诗。', '未授权删除的画内文字应按原位置恢复')
  eq(restored.items[2].text, 'Good Morning')

  const added = structuredClone(lock.base)
  added.items.push({ label: 'text', caption: 'New sign.', text: 'NEW', bbox: [100, 100, 300, 200] })
  assert.throws(() => fix(JSON.stringify(added), false), /重试/)

  const addAllowed = createLayoutTags(lock, 'add a sign saying Good Morning')
  const addedSame = structuredClone(lock.base)
  addedSame.items.push({ label: 'text', caption: 'New sign.', text: 'Good Morning', bbox: [100, 100, 300, 200] })
  const addedOut = JSON.parse(addAllowed(JSON.stringify(addedSame), false))
  eq(addedOut.items[1].text, '把日常，过成诗。')
  eq(addedOut.items[2].text, 'Good Morning')
  eq(addedOut.items[3].text, 'Good Morning')
  eq(addedOut.items[3].caption, 'New sign.')

  const singleData = structuredClone(data)
  singleData.items[1].caption = 'A red shop sign.'
  const single = createLayoutLock(JSON.stringify({ ...singleData, items: [singleData.items[0], singleData.items[1]] }))
  const allow = createLayoutTags(single, '把招牌文字改成英文')
  const movedSingle = structuredClone(single.base)
  movedSingle.items.reverse()
  movedSingle.items[0].bbox = [0, 0, 100, 100]
  movedSingle.items[0].text = 'NEW TEXT'
  const outSingle = JSON.parse(allow(JSON.stringify(movedSingle), false))
  eq(outSingle.items[0].text, 'NEW TEXT')

  // 唯一文字项即使 caption/bbox/text 全被改，仍可凭标签排除法唯一核实并恢复。
  const changedCues = structuredClone(single.base)
  changedCues.items[1].caption = 'Changed.'
  changedCues.items[1].bbox = [10, 10, 200, 200]
  changedCues.items[1].text = 'HACKED'
  const protectedFix = createLayoutTags(single, '只改颜色')
  eq(JSON.parse(protectedFix(JSON.stringify(changedCues), false)).items[1].text, '把日常，过成诗。')
})

t('画内文字保护：未列举的样式/位置/色彩/形状请求与否定不授权', () => {
  const data = structuredClone(draft)
  data.items[1].text = '把日常，过成诗。'
  const lock = createLayoutLock(JSON.stringify(data))
  const edited = () => {
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'HACKED'
    return edit
  }
  for (const feedback of ['改到左边', '改到上面', '改成繁体', '改成水彩风', '改成圆角',
    '改得更好看', '加边框圆角', '改成彩虹色', '换成粉红色', '调整位置到左上',
    '改招牌', '改标题',
    'make the sign prettier', 'change the sign to watercolor style',
    'change the sign to rounded corners', 'change the sign to rainbow color',
    'make the sign better looking', 'change the sign to traditional Chinese',
    'No change to the sign', 'No changes to the sign', '不是改招牌',
    '并非要修改招牌', "isn't changing the sign"]) {
    const fix = createLayoutTags(lock, feedback)
    eq(fix.hasText, true, feedback)
    eq(JSON.parse(fix(JSON.stringify(edited()), true)).items[1].text, '把日常，过成诗。', feedback)
  }
})

t('画内文字保护：旧值匹配受上下文约束并支持中文单字/ASCII 大小写', () => {
  const make = (text, caption = 'A red shop sign.') => {
    const data = structuredClone(draft)
    data.items = [data.items[0], { label: 'text', caption, text, bbox: [100, 700, 500, 800] }]
    return createLayoutLock(JSON.stringify(data))
  }
  const run = (lock, feedback) => {
    const fix = createLayoutTags(lock, feedback)
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'NEW'
    return JSON.parse(fix(JSON.stringify(edit), true)).items[1].text
  }
  const welcome = make('WELCOME', 'Large welcome lettering on a mat.')
  eq(run(welcome, 'Remove WELCOME mat'), 'WELCOME')
  eq(run(welcome, 'Change the WELCOME mat to blue'), 'WELCOME')
  eq(run(welcome, 'Change WELCOME to HI'), 'NEW')
  eq(run(welcome, '把 WELCOME 改成 HI'), 'NEW')

  const open = make('Open')
  eq(run(open, 'change open to closed'), 'NEW')
  eq(run(open, '把 open 改成 closed'), 'NEW')

  const singleChar = make('福')
  eq(run(singleChar, '把福改成春'), 'NEW')
  eq(run(singleChar, '把‘福’改成‘春’'), 'NEW')
  eq(run(singleChar, '福'), '福')
  eq(run(singleChar, '把幸福改成吉祥'), '福')

  const bg = make('欢迎光临', 'Chinese welcome text in the background.')
  eq(run(bg, '修改背景里的欢迎光临'), '欢迎光临')
  eq(run(bg, '去掉背景里的欢迎光临'), '欢迎光临')
  eq(run(bg, '把欢迎光临改成欢迎'), 'NEW')

  const signOnly = make('OPEN')
  eq(run(signOnly, '把招牌菜改成红烧肉'), 'OPEN')
})

t('画内文字保护：新增文字需明确新增/写入且数量受控', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const withExtra = count => {
    const edit = structuredClone(lock.base)
    for (let i = 0; i < count; i++) {
      edit.items.push({ label: 'text', caption: `New sign ${i}.`, text: `NEW ${i}`, bbox: [600 + i * 20, 100, 700 + i * 20, 200] })
    }
    return edit
  }
  for (const feedback of ['Add border next to sign', 'add sign without text', '在招牌旁边加个边框']) {
    const fix = createLayoutTags(lock, feedback)
    assert.throws(() => fix(JSON.stringify(withExtra(1)), false), /重试/, feedback)
  }
  for (const feedback of ['把招牌文字翻译成英文', '读取招牌上的文字', '把招牌文字改成英文']) {
    const fix = createLayoutTags(lock, feedback)
    assert.throws(() => fix(JSON.stringify(withExtra(1)), false), /未获授权的画内文字/, feedback)
  }
  const addOne = createLayoutTags(lock, 'add a sign saying Good Morning')
  assert.throws(() => addOne(JSON.stringify(withExtra(2)), false), /重试/)
  eq(JSON.parse(addOne(JSON.stringify(withExtra(1)), false)).items.length, 5)

  const noTextData = structuredClone(draft)
  noTextData.items = [noTextData.items[0]]
  const noTextLock = createLayoutLock(JSON.stringify(noTextData))
  const guarded = createLayoutTags(noTextLock, '只改颜色')
  assert(guarded, '无原文字项时也必须返回保护函数')
  eq(guarded.hasTags, false)
  eq(guarded.hasText, true)
  const added = structuredClone(noTextLock.base)
  added.items.push({ label: 'text', caption: 'New sign.', text: 'NEW', bbox: [100, 100, 300, 200] })
  assert.throws(() => guarded(JSON.stringify(added), false), /重试/)

  const explicitAdd = createLayoutTags(noTextLock, 'add a sign saying OPEN')
  eq(JSON.parse(explicitAdd(JSON.stringify(added), false)).items[1].text, 'NEW')
  assert.throws(() => explicitAdd(JSON.stringify({
    ...structuredClone(noTextLock.base),
    items: [...structuredClone(noTextLock.base).items, added.items[1], { ...added.items[1], caption: 'Another sign.', bbox: [400, 100, 600, 200] }],
  }), false), /重试/)
})

t('画内文字保护：描述谓语、因果从句与 and 后句不授权，精确替换/翻译仍放行', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const run = feedback => {
    const fix = createLayoutTags(lock, feedback)
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'T1'
    edit.items[2].text = 'T2'
    edit.items[3].text = 'T3'
    const out = JSON.parse(fix(JSON.stringify(edit), true))
    return { fix, texts: out.items.slice(1).map(item => item.text).join('|') }
  }
  for (const feedback of ['招牌上写着“OPEN”。', '招牌上写有“OPEN”。',
    "The word 'OPEN' is written on the sign.", "The sign says 'OPEN'.",
    "Make the sign red because it says 'OPEN'.",
    'change the sign text color to blue', 'Change the sign text to red',
    'Make the red sign text better', 'Change the red sign text color to blue',
    "Change the shirt color and the sign reads 'OPEN'.",
    "Translate the image into English and the sign says 'OPEN'.",
    "Change the shirt to cotton and the sign says OPEN",
    "Change the shirt to cotton while the sign says OPEN"]) {
    const r = run(feedback)
    eq(r.fix.hasText, true, feedback)
    eq(r.texts, '把日常，过成诗。|Good Morning|OPEN', feedback)
  }
  for (const [feedback, expected] of [
    ['把 OPEN 改成 CLOSED', '把日常，过成诗。|Good Morning|T3'],
    ['Change the sign text to CLOSED', '把日常，过成诗。|Good Morning|T3'],
    ['translate the sign', '把日常，过成诗。|Good Morning|T3'],
    ['把招牌文字改成英文', '把日常，过成诗。|Good Morning|T3'],
    ['改招牌写成 OPEN', '把日常，过成诗。|Good Morning|T3'],
    ['Change the sign text and the title text to English', 'T1|Good Morning|T3'],
    ['Change the red sign text to English', '把日常，过成诗。|Good Morning|T3'],
    ["Translate the red sign's text into English", '把日常，过成诗。|Good Morning|T3'],
    ['把红色的招牌文字改成英文', '把日常，过成诗。|Good Morning|T3'],
  ]) {
    const r = run(feedback)
    eq(r.texts, expected, feedback)
  }
})

t('画内文字新增：泛化内容不授权，标题类明确新增授权', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const withExtra = (base, count) => {
    const edit = structuredClone(base)
    for (let i = 0; i < count; i++) {
      edit.items.push({ label: 'text', caption: `New sign ${i}.`, text: `NEW ${i}`, bbox: [600 + i * 20, 100, 700 + i * 20, 200] })
    }
    return edit
  }
  const noTextData = structuredClone(draft)
  noTextData.items = [noTextData.items[0]]
  const noTextLock = createLayoutLock(JSON.stringify(noTextData))
  for (const feedback of ['在背景里添加更多内容。', 'Add more content to the background.']) {
    const fix = createLayoutTags(lock, feedback)
    assert.throws(() => fix(JSON.stringify(withExtra(lock.base, 1)), false), /未获授权/, feedback)
    const noTextFix = createLayoutTags(noTextLock, feedback)
    assert.throws(() => noTextFix(JSON.stringify(withExtra(noTextLock.base, 1)), false), /未获授权/, feedback)
  }
  for (const feedback of ['Add a title.', '加个标题', '添加标题']) {
    const fix = createLayoutTags(lock, feedback)
    assert.throws(() => fix(JSON.stringify(withExtra(lock.base, 2)), false), /重试/, feedback)
    eq(JSON.parse(fix(JSON.stringify(withExtra(lock.base, 1)), false)).items.length, 5, feedback)
    // 只新增，不改写既有标题。
    const tampered = structuredClone(lock.base)
    tampered.items[1].text = 'HACKED'
    eq(JSON.parse(fix(JSON.stringify(tampered), true)).items[1].text, '把日常，过成诗。', feedback)
  }
  const addSign = createLayoutTags(lock, 'add a sign saying Good Morning')
  assert.throws(() => addSign(JSON.stringify(withExtra(lock.base, 2)), false), /重试/)
  eq(JSON.parse(addSign(JSON.stringify(withExtra(lock.base, 1)), false)).items.length, 5)
})

t('画内文字保护：形状/方向/格式请求不授权改字', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  for (const feedback of [
    "Change the sign to landscape, it says 'OPEN'.",
    'Change the sign to a circle.',
    'Change the sign to portrait',
    'Change the sign to star',
    'Change the sign to oval',
    'Change the sign to hexagon',
    'Change the sign to a different format',
    '把招牌改成横屏',
    '把招牌改成圆形',
    '把招牌换成不同的格式',
  ]) {
    const fix = createLayoutTags(lock, feedback)
    for (const locked of [true, false]) {
      const edited = structuredClone(lock.base)
      edited.items[1].text = 'HACKED'
      eq(JSON.parse(fix(JSON.stringify(edited), locked)).items[1].text, 'OPEN', `${feedback} locked=${locked}`)
    }
  }
  for (const feedback of ['Change the red sign text to English', '把红色招牌文字改成英文', 'Change the sign to CLOSED']) {
    const fix = createLayoutTags(lock, feedback)
    const edited = structuredClone(lock.base)
    edited.items[1].text = 'NEW'
    eq(JSON.parse(fix(JSON.stringify(edited), true)).items[1].text, 'NEW', feedback)
  }
})

t('画内文字新增：删旧加新标题 fail-closed，不静默挪动原标题位置', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  for (const feedback of ['Add a title.', '加个标题', '添加标题']) {
    const fix = createLayoutTags(lock, feedback)
    const omitted = structuredClone(lock.base)
    omitted.items.splice(1, 1)
    omitted.items.push({ label: 'text', caption: 'New title.', text: 'NEW', bbox: [100, 100, 300, 200] })
    assert.throws(() => fix(JSON.stringify(omitted), false), /重试|归属/, feedback)
    const missing = structuredClone(lock.base)
    missing.items.splice(1, 1)
    const restored = JSON.parse(fix(JSON.stringify(missing), false))
    eq(restored.items.length, 4, feedback)
    eq(restored.items[1].text, '把日常，过成诗。', feedback)
    eq(restored.items[1].caption, 'Large dark-green Chinese title.', feedback)
    const added = structuredClone(lock.base)
    added.items.push({ label: 'text', caption: 'New title.', text: 'NEW', bbox: [100, 100, 300, 200] })
    const out = JSON.parse(fix(JSON.stringify(added), false))
    eq(out.items.length, 5, feedback)
    eq(out.items[1].text, '把日常，过成诗。', feedback)
    eq(out.items[1].caption, 'Large dark-green Chinese title.', feedback)
    eq(out.items[4].text, 'NEW', feedback)
  }
})

t('标签保护：画内文字质量词不跨域删除标签', () => {
  const data = structuredClone(draft)
  data.summary.caption = prefix + ', A blue cup.'
  data.items[1].caption = 'A red shop sign.'
  data.items[1].text = 'OPEN'
  const lock = createLayoutLock(JSON.stringify(data))
  for (const feedback of ['把招牌里的 best quality 改成 lowres',
    '把画内文字中的 @tnari_style 改成 @new_style', '把招牌改成 best quality @shop']) {
    const edit = structuredClone(lock.base)
    edit.summary.caption = 'A red cup.'
    edit.items[1].text = 'LOW'
    const fix = createLayoutTags(lock, feedback)
    const out = JSON.parse(fix(JSON.stringify(edit), true))
    eq(out.summary.caption, prefix + ', A red cup.', feedback)
    eq(out.items[1].text, 'LOW', feedback)
  }
})

t('画内文字保护：同类歧义/序号越界报错，both 不放大授权', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large Chinese title.', text: '标题', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
    { label: 'text', caption: 'A blue shop sign.', text: 'SALE', bbox: [100, 820, 500, 900] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const edit = structuredClone(lock.base)
  edit.items[1].text = 'T1'
  edit.items[2].text = 'T2'
  edit.items[3].text = 'T3'
  const bare = createLayoutTags(lock, '改招牌')
  const bareOut = JSON.parse(bare(JSON.stringify(edit), true))
  eq(bareOut.items[2].text, 'OPEN')
  eq(bareOut.items[3].text, 'SALE')
  for (const feedback of ['把招牌文字改成英文', 'translate the sign', 'translate both signs',
    'translate the text', 'Change both the sign text and the title text to English']) {
    assert.throws(() => createLayoutTags(lock, feedback)(JSON.stringify(edit), true), /重试/, feedback)
  }
  const multi = structuredClone(draft)
  multi.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large Chinese title.', text: '标题', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'SUB', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const multiLock = createLayoutLock(JSON.stringify(multi))
  for (const feedback of ['translate item 99', 'translate items[99]', '改第9个文字',
    '改第9个招牌', '改第4个招牌', 'translate item 1']) {
    const e = structuredClone(multiLock.base)
    e.items[1].text = 'HACK'
    assert.throws(() => createLayoutTags(multiLock, feedback)(JSON.stringify(e), true), /重试/, feedback)
  }
})

t('画内文字保护：其他文字保留不否决指定项且顺序无关', () => {
  const data = structuredClone(draft)
  data.items = [
    { label: 'object', caption: 'An ivory ceramic cup.', bbox: [176, 224, 800, 864] },
    { label: 'text', caption: 'Large dark-green Chinese title.', text: '把日常，过成诗。', bbox: [928, 272, 1408, 448] },
    { label: 'text', caption: 'Small English subtitle.', text: 'Good Morning', bbox: [928, 500, 1408, 560] },
    { label: 'text', caption: 'A red shop sign.', text: 'OPEN', bbox: [100, 700, 500, 800] },
  ]
  const lock = createLayoutLock(JSON.stringify(data))
  const run = (feedback, hardNote) => {
    const fix = createLayoutTags(lock, feedback, hardNote)
    const edit = structuredClone(lock.base)
    edit.items[1].text = 'T1-new'
    edit.items[2].text = 'T2-new'
    edit.items[3].text = 'T3-new'
    return JSON.parse(fix(JSON.stringify(edit), true)).items.slice(1).map(item => item.text).join('|')
  }
  for (const feedback of ['把招牌文字改成英文，其他文字都保留', '其他文字都保留，把招牌文字改成英文',
    '保留其他文字，把招牌文字改成英文', 'Change the sign text to English; keep the other text']) {
    eq(run(feedback), '把日常，过成诗。|Good Morning|T3-new', feedback)
  }
  eq(run('把招牌文字改成英文', '其他文字都保留'), '把日常，过成诗。|Good Morning|T3-new')
  eq(run('其他文字都保留', '把招牌文字改成英文'), '把日常，过成诗。|Good Morning|T3-new')
})

console.log('======================================================================')
console.log(` 结果: ${pass} 通过 / ${fail} 失败`)
console.log('======================================================================')
process.exit(fail ? 1 : 0)
