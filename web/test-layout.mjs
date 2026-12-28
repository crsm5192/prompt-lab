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
  data.items[1].text = 'masterpiece @shop'
  const lock = createLayoutLock(JSON.stringify(data))
  const edit = structuredClone(lock.base)
  edit.summary = { caption: 'A red cup, highres, on a shelf.', meta: ['photograph', 'score_9'], palette: ['red'] }
  edit.items[0].caption = 'A red cup.'
  edit.items[0].tags = ['red', 'absurdres', '@ink_style']
  edit.items[1].text = 'Grand opening!'
  const fix = createLayoutTags(lock, '改成红色，并改招牌')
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
  eq(createLayoutTags(createLayoutLock(JSON.stringify(data)), '只改颜色'), null)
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

console.log('======================================================================')
console.log(` 结果: ${pass} 通过 / ${fail} 失败`)
console.log('======================================================================')
process.exit(fail ? 1 : 0)
