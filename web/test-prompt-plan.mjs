import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildSystem } from './engine.js'
import {
  ART_INTENSITIES,
  MOSS_SOFT_BUDGETS,
  SCENES,
  buildPromptPlan,
  classifyScene,
  detectLayoutIntent,
  resolveArtIntensity,
} from './prompt-plan.js'

let count = 0
const eq = (actual, expected, message) => {
  assert.equal(actual, expected, message)
  count++
}
const deepEq = (actual, expected, message) => {
  assert.deepEqual(actual, expected, message)
  count++
}
const ok = (value, message) => {
  assert.ok(value, message)
  count++
}
const includes = (list, value, message) => {
  assert.ok(list.includes(value), message)
  count++
}
const excludes = (list, value, message) => {
  assert.ok(!list.includes(value), message)
  count++
}

// API 与常量
eq(typeof classifyScene, 'function', 'classifyScene 应导出为函数')
eq(typeof resolveArtIntensity, 'function', 'resolveArtIntensity 应导出为函数')
eq(typeof buildPromptPlan, 'function', 'buildPromptPlan 应导出为函数')
deepEq(SCENES, ['no-person', 'still-life', 'portrait', 'full-body', 'multi-person', 'layout', 'unknown'])
deepEq(ART_INTENSITIES, ['base', 'balanced', 'emphasis'])
deepEq(MOSS_SOFT_BUDGETS, { simple: 450, complex: 900 })

// 场景分类与优先级
eq(classifyScene({ brief: '两个女孩在海边', layout: true }), 'layout', 'Layout 标志优先于多人文本')
eq(classifyScene({ brief: '两个女孩，使用 Layout JSON' }), 'layout', '显式 Layout 请求分类为 layout')
eq(classifyScene({ brief: '两个女孩，不要用 Layout' }), 'multi-person', '否定 Layout 请求不应误判 layout')
eq(classifyScene({ positive: JSON.stringify({ summary: { caption: 'scene' }, items: [] }) }), 'layout', '已有 Layout JSON 应分类为 layout')
eq(classifyScene({ positive: JSON.stringify({ summary: { caption: 'scene' }, items: [] }), layout: false }), 'unknown', '显式 layout=false 优先于旧 Layout JSON')
eq(classifyScene({ brief: 'a woman standing in a garden with layout of flowers' }), 'unknown', '普通英文 with layout of 不应误判为 Layout')
ok(classifyScene({ brief: 'a garden in layout of flowers' }) !== 'layout', 'in layout of 普通短语不应误判为 Layout')
ok(classifyScene({ brief: 'a garden as layout inspiration' }) !== 'layout', 'as layout inspiration 普通短语不应误判为 Layout')
eq(classifyScene({ brief: 'avoid using layout' }), 'unknown', 'avoid using layout 应识别为否定意图')
eq(classifyScene({ brief: "don't use layout" }), 'unknown', "don't use layout 应识别为否定意图")
const oldLayoutForNegation = JSON.stringify({ summary: { caption: 'A woman reads by a window.' }, items: [] })
eq(detectLayoutIntent({ positive: oldLayoutForNegation, feedback: '不要使用 Layout' }), false, '旧 Layout JSON 不覆盖明确否定')
eq(classifyScene({ positive: oldLayoutForNegation, feedback: '不要使用 Layout' }), 'unknown', '旧 Layout JSON 与明确否定时按普通描述分类')
const disabledOldLayoutPlan = buildPromptPlan({ family: 'moss', familyKind: 'NL+layout', mode: 'iterate', positive: oldLayoutForNegation, feedback: '不要使用 Layout' })
eq(disabledOldLayoutPlan.scene, 'unknown', 'iterate 旧 JSON 加否定不再进入 Layout 计划')
eq(disabledOldLayoutPlan.softBudget, 450, 'iterate 旧 JSON 加否定恢复普通正文软预算')
eq(detectLayoutIntent({ positive: oldLayoutForNegation, lockLayout: false, feedback: 'Move the character to the right.' }), true, '仅解锁几何仍延续旧 Layout 形态')
eq(detectLayoutIntent({ positive: oldLayoutForNegation, lockLayout: true, feedback: '不要使用 Layout' }), false, '几何锁不能静默覆盖退出 Layout 的文字意图')
eq(detectLayoutIntent({ positive: oldLayoutForNegation, lockLayout: true, layoutCanvas: { width: 1024, height: 1024 }, feedback: '不要使用 Layout' }), false, '已有画布也不能覆盖明确退出意图')
eq(detectLayoutIntent({ positive: oldLayoutForNegation, layout: false, lockLayout: true }), false, '显式形态关闭独立于几何锁')
eq(detectLayoutIntent({ brief: 'A quiet portrait.', lockLayout: true }), false, '几何锁本身不把普通描述变成 Layout')
const unlockedLayoutPlan = buildPromptPlan({ family: 'moss', familyKind: 'NL+layout', mode: 'iterate', positive: oldLayoutForNegation, lockLayout: false, feedback: 'Move the character to the right.' })
eq(unlockedLayoutPlan.scene, 'layout', '解锁几何仍规划 Layout')
eq(unlockedLayoutPlan.softBudget, null, '解锁几何的 Layout 不套普通正文预算')
eq(unlockedLayoutPlan.layoutIndependent, true, '解锁几何仍为独立 Layout 路径')
for (const feedback of ['不要按 Layout 排版', '请不要按 Layout 输出', '不要按照 Layout 输出', '无需按 JSON Layout 排版']) {
  eq(detectLayoutIntent({ positive: oldLayoutForNegation, feedback }), false, `识别按/按照否定：${feedback}`)
  eq(detectLayoutIntent({ positive: oldLayoutForNegation, feedback, lockLayout: true }), false, '几何锁不覆盖按式否定')
  eq(classifyScene({ positive: oldLayoutForNegation, feedback }), 'unknown', '旧 JSON 不覆盖按式否定')
  const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief: feedback })
  eq(plan.formContract.shape, 'natural-language', '生成计划不因按式否定进入 Layout')
  eq(plan.softBudget, 450, '按式否定沿用普通文本软目标')
}
eq(detectLayoutIntent({ brief: '按 Layout 输出' }), true, '正向按式请求不退化')
eq(detectLayoutIntent({ brief: '不要按 Layout' }), false, '裸按式否定仍可明确退出')
for (const feedback of [
  '按 Layout 输出，不要按 Layout 的默认风格',
  '使用 Layout 输出，但不要按 Layout 默认的字号层级',
  '按 Layout 输出海报，不要按 Layout 默认模板的标题',
  '不要按 Layout 的默认风格，按 Layout 输出',
]) {
  eq(detectLayoutIntent({ positive: oldLayoutForNegation, feedback }), true, '属性修饰否定不退出 Layout')
  const plan = buildPromptPlan({ family: 'moss', mode: 'iterate', positive: oldLayoutForNegation, feedback })
  eq(plan.formContract.shape, 'layout-json', '属性修饰否定仍保持 Layout 输出契约')
  eq(plan.softBudget, null, '属性修饰否定仍使用独立 Layout 预算')
}
eq(classifyScene({ brief: 'two people, use Layout JSON' }), 'layout', '明确 use Layout JSON 请求优先于多人分类')
eq(detectLayoutIntent({ brief: 'a garden as layout inspiration' }), false, '共享 detector 不把普通介词短语判为 Layout')
eq(detectLayoutIntent({ brief: 'avoid using layout' }), false, '共享 detector 识别 avoid using 否定')
eq(detectLayoutIntent({ brief: 'two people, use Layout JSON' }), true, '共享 detector 识别明确 Layout 请求')
eq(classifyScene({ brief: '双人全身头像，双脚入镜' }), 'multi-person', '明确多人优先于全身与头像')
eq(classifyScene({ brief: '全身头像，双脚入镜' }), 'full-body', '明确全身/双脚优先于头像')
eq(classifyScene({ brief: '女孩头肩头像' }), 'portrait', '头肩/头像分类为 portrait')
eq(classifyScene({ brief: '静物水果和花瓶' }), 'still-life', '静物分类为 still-life')
eq(classifyScene({ brief: '空房间，无人物' }), 'no-person', '无人物场景分类为 no-person')
eq(classifyScene({ brief: '一个女孩在海边' }), 'unknown', '未明确景别时保守返回 unknown')
eq(classifyScene({ positive: 'full-body shot', feedback: 'show both feet' }), 'full-body', '已有 positive/feedback 也参与分类')
eq(classifyScene({ brief: '女孩', positive: '头肩头像' }), 'portrait', '已有 positive 的头肩信号生效')
eq(classifyScene({ brief: '一个人站在窗边' }), 'unknown', '单人但未说明景别保持 unknown')
eq(classifyScene({ brief: '不要用 Layout，画面是一个女孩' }), 'unknown', '否定 Layout 后仍按保守场景分类')

// 艺术强度
eq(resolveArtIntensity(), 'balanced', '强度缺省为 balanced')
eq(resolveArtIntensity('invalid-value', 'NL+layout'), 'balanced', '非法强度回退 balanced')
eq(resolveArtIntensity('base', 'NL+layout'), 'base', 'MOSS 支持 base')
eq(resolveArtIntensity('balanced', 'NL+layout'), 'balanced', 'MOSS 支持 balanced')
eq(resolveArtIntensity('emphasis', 'NL+layout'), 'emphasis', 'MOSS 支持 emphasis')
eq(resolveArtIntensity('emphasis', 'moss'), 'emphasis', 'familyKind=moss 等价于 MOSS')
eq(resolveArtIntensity('emphasis', 'tag+NL'), 'balanced', '非 MOSS 显式族不启用增强')
eq(resolveArtIntensity('base', 'krea2'), 'balanced', '非 MOSS 保留既有 balanced 行为')

// 预算：MOSS NL 450/900，Layout 独立，非 MOSS 不变
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果和花瓶' }).softBudget, 450, 'MOSS 普通简单场景 450')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '两个女孩在海边' }).softBudget, 900, 'MOSS 多人场景 900')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '全身像，双脚入镜' }).softBudget, 900, 'MOSS 全身场景 900')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '女孩手持一只杯子' }).softBudget, 900, '关系信号触发复杂档 900')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: 'a quiet still life on a table '.repeat(120) }).softBudget, 900, '长文本触发复杂档 900')
const layoutPlan = buildPromptPlan({ familyKind: 'NL+layout', brief: '两个女孩使用 Layout JSON', artIntensity: 'emphasis' })
eq(layoutPlan.scene, 'layout', 'Layout 计划场景为 layout')
eq(layoutPlan.softBudget, null, 'Layout softBudget 必须为 null')
eq(layoutPlan.layoutIndependent, true, 'Layout 独立标识为 true')
eq(layoutPlan.softBudgetPolicy.layoutIndependent, true, 'Layout 预算策略带独立标识')
eq(buildPromptPlan({ familyKind: 'NL', brief: '两个女孩在海边' }).softBudget, null, '非 MOSS NL 不改预算')
eq(buildPromptPlan({ familyKind: 'tag', brief: '两个女孩在海边' }).softBudget, null, '非 MOSS tag 不改预算')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '两个女孩在海边', complexity: 'simple' }).softBudget, 450, '显式 simple 覆盖自动复杂度')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', complexity: 'complex' }).softBudget, 900, '显式 complex 覆盖自动复杂度')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '两个女孩', artIntensity: 'emphasis' }).intensity, 'emphasis', 'MOSS emphasis 进入计划')
eq(buildPromptPlan({ familyKind: 'NL+layout', brief: '两个女孩', artIntensity: 'emphasis' }).intensityPolicy.applied, true, 'MOSS emphasis 标记实际增强')
const nonMossPlan = buildPromptPlan({ familyKind: 'tag+NL', brief: '两个女孩', artIntensity: 'emphasis' })
eq(nonMossPlan.intensity, 'balanced', '非 MOSS 计划强度回落 balanced')
eq(nonMossPlan.intensityPolicy.applied, false, '非 MOSS 不标记实际增强')
eq(nonMossPlan.requestedIntensity, 'emphasis', '保留非 MOSS 请求强度用于审计')
eq(nonMossPlan.trimCandidates.length, 0, '非 MOSS 计划不产生规则裁剪候选')
eq(buildPromptPlan({ brief: '静物水果' }).intensity, 'balanced', '计划强度默认 balanced')

// 提示词柜策略
const iterateDefault = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', mode: 'iterate' })
eq(iterateDefault.cabinetPolicy.inherit, false, 'iterate 默认 inherit=false')
eq(iterateDefault.cabinetPolicy.allowed, false, 'iterate 默认不允许选择柜素材')
eq(iterateDefault.cabinetPolicy.selection, false, 'iterate 默认选择开关关闭')
for (const mode of ['gen', 'refine', 'reverse']) {
  const plan = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', mode })
  eq(plan.cabinetPolicy.allowed, true, `${mode} 保留当前允许`)
  eq(plan.cabinetPolicy.selection, true, `${mode} 选择开关开启`)
  eq(plan.cabinetPolicy.inherit, false, `${mode} 默认不自动继承`)
}
const iterateInherit = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', mode: 'iterate', inheritCabinet: true })
eq(iterateInherit.cabinetPolicy.inherit, true, 'iterate 显式 inherit 可开启')
eq(iterateInherit.cabinetPolicy.allowed, true, 'iterate 显式 inherit 后允许柜素材')
const iterateSelected = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', mode: 'iterate', cabinetSelection: ['entry-1'] })
eq(iterateSelected.cabinetPolicy.allowed, true, 'iterate 显式选择柜素材可开启')
eq(iterateSelected.cabinetPolicy.inherit, false, 'iterate 显式选择不等于默认继承')
eq(iterateSelected.cabinetPolicy.explicit, true, 'iterate 显式选择开关标记为 explicit')
eq(buildPromptPlan({ mode: 'gen', allowCabinet: false }).cabinetPolicy.allowed, false, '显式拒绝可关闭 gen 柜素材')

// 规则裁剪：硬约束永不进入裁剪候选
const customRules = [
  { id: 'hard-user', text: '用户硬约束、主体数量与服装不得改写。' },
  { id: 'hard-trigger', text: '触发词、LoRA 与权重原样保留。' },
  { id: 'hard-text', text: '画内文字逐字保留。' },
  { id: 'hard-form', text: '遵守 MOSS Layout 的 JSON 形态契约。' },
  { id: 'opt-anatomy', text: '可选：补充人体肢体与接触细节。', optional: true, group: 'anatomy' },
  { id: 'opt-still', text: '可选：静物受光与器物轮廓。', optional: true, group: 'object' },
  { id: 'opt-art', text: '可选：按艺术强度组织构图与光色。', optional: true, group: 'art' },
]
const noPersonPlan = buildPromptPlan({
  familyKind: 'NL+layout',
  brief: '空房间，无人物。保留 <lora:room_style:0.8> 与 (soft light:1.2)，画内文字写着 "OPEN"',
  hardNote: '保持画内文字 OPEN 与触发词 room_style 不变',
  rules: customRules,
  artIntensity: 'balanced',
})
eq(noPersonPlan.scene, 'no-person', '规则计划场景为 no-person')
includes(noPersonPlan.keepRules, customRules[0].text, '用户硬约束进入 keepRules')
includes(noPersonPlan.keepRules, customRules[1].text, '触发词/LoRA/权重规则进入 keepRules')
includes(noPersonPlan.keepRules, customRules[2].text, '画内文字规则进入 keepRules')
includes(noPersonPlan.keepRules, customRules[3].text, '形态契约规则进入 keepRules')
includes(noPersonPlan.trimCandidates, customRules[4].text, '无人场景可裁剪可选人体规则')
excludes(noPersonPlan.trimCandidates, customRules[0].text, '硬约束不得进入裁剪候选')
excludes(noPersonPlan.trimCandidates, customRules[1].text, '触发词/LoRA/权重不得进入裁剪候选')
excludes(noPersonPlan.trimCandidates, customRules[2].text, '画内文字不得进入裁剪候选')
excludes(noPersonPlan.trimCandidates, customRules[3].text, '形态契约不得进入裁剪候选')
excludes(noPersonPlan.trimCandidates, noPersonPlan.hardConstraints[0], '用户硬约束文本不得进入裁剪候选')
includes(noPersonPlan.hardConstraints, '<lora:room_style:0.8>', '提取 LoRA 硬约束')
includes(noPersonPlan.hardConstraints, '(soft light:1.2)', '提取权重硬约束')
includes(noPersonPlan.hardConstraints, 'OPEN', '提取画内文字硬约束')
includes(noPersonPlan.hardConstraints, '保持画内文字 OPEN 与触发词 room_style 不变', 'hardNote 原样保留')
eq(noPersonPlan.preservation.userText, true, '用户正文标记为不裁剪')
eq(noPersonPlan.preservation.formContract, true, '形态契约标记为不裁剪')
eq(noPersonPlan.preservation.inImageText, true, '画内文字标记为不裁剪')

const baseArtPlan = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', rules: customRules, artIntensity: 'base' })
includes(baseArtPlan.trimCandidates, customRules[6].text, 'base 档裁剪可选艺术规则')
const balancedArtPlan = buildPromptPlan({ familyKind: 'NL+layout', brief: '静物水果', rules: customRules, artIntensity: 'balanced' })
includes(balancedArtPlan.optionalRules, customRules[6].text, 'balanced 档保留可选艺术规则')
const unknownPlan = buildPromptPlan({ familyKind: 'NL+layout', brief: '一个女孩在海边', rules: customRules, artIntensity: 'balanced' })
eq(unknownPlan.scene, 'unknown', '未明确场景保持 unknown')
includes(unknownPlan.optionalRules, customRules[4].text, 'unknown 保守保留可选人体规则')
const defaultNoPerson = buildPromptPlan({ familyKind: 'NL+layout', brief: '空房间，无人物' })
ok(defaultNoPerson.keepRules.length >= 2, '默认规则包含硬约束与形态契约')
ok(defaultNoPerson.trimCandidates.length > 0, '默认规则在 no-person 场景产生可裁剪项')
ok(defaultNoPerson.trimCandidates.every((rule) => !/硬约束|触发词|LoRA|画内文字|形态契约/.test(rule)), '默认裁剪项不含硬约束关键词')

// 真实 rules.json 只读集成：硬契约不会被裁掉
const realRules = JSON.parse(readFileSync(new URL('./rules.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))
const realPlan = buildPromptPlan({
  family: 'moss',
  familyKind: 'NL+layout',
  mode: 'iterate',
  brief: '空房间，无人物',
  rules: realRules,
  artIntensity: 'base',
})
ok(realPlan.keepRules.some((rule) => rule.startsWith('【画面内文字】')), '真实规则中的画内文字硬规则保留')
ok(realPlan.keepRules.some((rule) => rule.startsWith('【Layout 结构】')), '真实规则中的 Layout 结构契约保留')
ok(realPlan.trimCandidates.every((rule) => !rule.startsWith('【画面内文字】') && !rule.startsWith('【Layout 结构】')), '真实硬规则不在裁剪候选')

const realBasePlan = buildPromptPlan({
  family: 'moss', familyKind: 'NL+layout', mode: 'gen',
  brief: 'a portrait of a woman, soft window light',
  rules: realRules, artIntensity: 'base',
})
ok(realBasePlan.keepRules.some((rule) => rule.startsWith('【克制且有意图】')), 'base 保留忠实反推与局部迭代边界')
excludes(realBasePlan.trimCandidates, realRules.sharedBlocks.artCompositionDiscipline.rules.at(-1), '保真规则不进入 base 裁剪候选')
const placeholderRule = realRules.families.moss.rules.find((rule) => rule.startsWith('【写真实文案，不写占位符】'))
ok(realBasePlan.trimCandidates.includes(placeholderRule), '未要求画内文字时 base 可裁剪占位符提醒')
ok(realBasePlan.keepRules.some((rule) => rule.includes('用户指定的主体位置')), '用户指定的主体位置保持硬约束')
ok(realBasePlan.trimCandidates.some((rule) => rule.includes('为视线、伸手和运动方向留出必要空间')), 'base 可裁剪通用动作观看空间建议')
ok(realBasePlan.keepRules.some((rule) => rule.includes('用户提供的触发词原样保留')), '触发词保留子句仍是硬约束')
ok(realBasePlan.trimCandidates.some((rule) => rule.includes('用户要求水彩时写洗色')), '媒介表现建议按艺术强度裁剪')
const realMinimalPosterPlan = buildPromptPlan({
  family: 'moss', familyKind: 'NL+layout', mode: 'gen',
  brief: 'a minimalist poster with generous negative space and no people',
  rules: realRules, artIntensity: 'balanced',
})
excludes(realMinimalPosterPlan.trimCandidates, realRules.families.moss.rules.find((rule) => rule.startsWith('【极简就保持极简】')), 'footer 子串不再把留白海报规则误判为人体规则')
eq(realMinimalPosterPlan.rulePlan.find((entry) => entry.text.startsWith('【极简就保持极简】')).group, 'general', 'title/hero/footer 规则不再归到 anatomy')
const basePosterTextPlan = buildPromptPlan({
  family: 'moss', familyKind: 'NL+layout', mode: 'gen',
  brief: 'A minimal poster; the sign reads "HELLO".',
  rules: realRules, artIntensity: 'base',
})
ok(basePosterTextPlan.keepRules.includes(placeholderRule), 'base 档明确画内文字时保留禁止占位符规则')
excludes(basePosterTextPlan.trimCandidates, placeholderRule, 'base 档不得裁掉用户要求画内文字时的文案约束')

for (const [brief, literal] of [
  ['a poster that says "OPEN NOW"', 'OPEN NOW'],
  ['a poster with the words "HELLO WORLD"', 'HELLO WORLD'],
  ['a poster with text "SALE"', 'SALE'],
  ['a chalkboard with writing "MENU"', 'MENU'],
  ['a bottle with a label "COLA"', 'COLA'],
  ["a bottle with a label 'COLA'", 'COLA'],
  ['A woman\'s sign reads "OPEN" beside another woman\'s desk.', 'OPEN'],
  ['A poster with text "She\'s here".', "She's here"],
  ['海报上写着「限时优惠」', '限时优惠'],
  ['a sign reads “MAIN ST”', 'MAIN ST'],
  ['a poster that says "HELLO, WORLD!"', 'HELLO, WORLD!'],
  ['a poster with text "no text"', 'no text'],
]) {
  const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief, rules: realRules, artIntensity: 'base' })
  includes(plan.keepRules, placeholderRule, `明确出字保留文案约束：${brief}`)
  excludes(plan.trimCandidates, placeholderRule, '明确出字的文案约束不裁剪')
  includes(plan.hardConstraints, literal, '仅提取明确要渲染的准确字面内容')
  ok(buildSystem(realRules.families.moss, 'gen', realRules, '', { promptPlan: plan }).includes(placeholderRule), '实际 system 保留明确出字的文案约束')
}
// 恢复此次识别补丁前已有效的表达，三档都检查最终 system 而不只检查计划字段。
for (const [brief, literal] of [
  ['a sign saying "OPEN"', 'OPEN'],
  ['a neon sign with "OPEN"', 'OPEN'],
  ['the sign shows "OPEN"', 'OPEN'],
  ['a sign displaying "OPEN"', 'OPEN'],
  ['a neon sign that spells "OPEN"', 'OPEN'],
  ['a poster titled "HELLO"', 'HELLO'],
  ['a poster captioned "HELLO"', 'HELLO'],
  ['a painting titled "Sunrise"', 'Sunrise'],
]) {
  for (const artIntensity of ART_INTENSITIES) {
    const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief, rules: realRules, artIntensity })
    includes(plan.keepRules, placeholderRule, `${artIntensity} 保留原有明确出字表达：${brief}`)
    excludes(plan.trimCandidates, placeholderRule, '原有效文案约束不因识别补修而被裁剪')
    deepEq(plan.hardConstraints, [literal], '文案值不因扩展谓词或标题变体而丢失')
    ok(buildSystem(realRules.families.moss, 'gen', realRules, '', { promptPlan: plan }).includes(placeholderRule), '最终 system 保留原有效文案约束')
  }
}
for (const brief of [
  'a poster design with no text', 'a book cover with no lettering', 'a girl at a signing desk',
  'a sign with no text', '无文字的海报', '空白海报',
  'a portrait in "watercolor" style', 'Follow the instruction "turn the figure left".',
  'a woman reads a letter', 'a man says hello to a friend',
  'a man says "HELLO" to a friend', 'an instruction that says "turn left"',
]) {
  const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief, rules: realRules, artIntensity: 'base' })
  includes(plan.trimCandidates, placeholderRule, `无文字或无关单词不误保留文案提醒：${brief}`)
  eq(plan.hardConstraints.length, 0, '普通引用不误当画内文字')
}
for (const [brief, literal] of [
  ['a poster with no text; a bottle with a label "COLA"', 'COLA'],
  ['a poster design with no text, and a sign that reads "OPEN"', 'OPEN'],
  ['a poster with no text and a bottle with a label "COLA"', 'COLA'],
  ['a sign reads "OPEN", no other text', 'OPEN'],
  ['a girl in "watercolor" style; a sign reads "OPEN"', 'OPEN'],
]) {
  const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief, rules: realRules, artIntensity: 'base' })
  includes(plan.keepRules, placeholderRule, '局部否定不抹掉别处明确出字')
  deepEq(plan.hardConstraints, [literal], '出字作用域不扩到其他引用')
}
for (const separator of ['—', '/']) {
  const brief = `a poster with no text ${separator} a sign reads "OPEN"`
  for (const artIntensity of ART_INTENSITIES) {
    const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief, rules: realRules, artIntensity })
    includes(plan.keepRules, placeholderRule, `${artIntensity} 保留另一对象的文案规则：${separator}`)
    excludes(plan.trimCandidates, placeholderRule, '另一对象的明确文案不得裁剪')
    deepEq(plan.hardConstraints, ['OPEN'], '分隔符后的文案准确保留且不带入无字对象')
    ok(buildSystem(realRules.families.moss, 'gen', realRules, '', { promptPlan: plan }).includes(placeholderRule), '最终 system 保留另一对象的文案规则')
  }
  for (const [source, expected] of [
    [`a poster with text "no text ${separator} a sign reads OPEN"`, [`no text ${separator} a sign reads OPEN`]],
    [`a poster with no text ${separator} no lettering`, []],
    [`an instruction with no text ${separator} a woman says "HELLO"`, []],
  ]) {
    const plan = buildPromptPlan({ family: 'moss', mode: 'gen', brief: source, rules: realRules, artIntensity: 'base' })
    deepEq(plan.hardConstraints, expected, '引号内分隔符、同对象否定和普通对白保持原作用域')
    eq(plan.keepRules.includes(placeholderRule), expected.length > 0, '只有明确画内文案保留占位符提醒')
  }
}
const layoutTextEvidence = buildPromptPlan({ family: 'moss', artIntensity: 'base', rules: realRules,
  positive: JSON.stringify({ summary: { caption: 'A quiet room.' }, items: [{ label: 'text', text: 'OPEN' }] }) })
deepEq(layoutTextEvidence.hardConstraints, ['OPEN'], '已有 Layout 只读取 text 元素，不把 schema 键名当文案')

const genericRulePlan = buildPromptPlan({
  familyKind: 'NL+layout', brief: '静物水果', artIntensity: 'base',
  rules: [
    { id: 'plain-format', text: '格式清晰即可。', group: 'art' },
    { id: 'plain-structure', text: '不得破坏画面结构。', group: 'art' },
    { id: 'optional-format', text: '格式清晰即可，允许按需调整。', category: 'format', optional: true },
    { id: 'output-contract', text: '输出格式必须包含 positive 字段。', category: 'format' },
  ],
})
eq(genericRulePlan.rulePlan.find((entry) => entry.id === 'plain-format').hard, false, '泛化格式建议不自动变成硬规则')
eq(genericRulePlan.rulePlan.find((entry) => entry.id === 'plain-structure').hard, false, '泛化画面结构建议不自动变成硬规则')
eq(genericRulePlan.rulePlan.find((entry) => entry.id === 'optional-format').hard, false, 'optional=true 优先于 format 类别推断')
eq(genericRulePlan.rulePlan.find((entry) => entry.id === 'output-contract').hard, true, '真实输出字段契约仍然是硬规则')

const realStillLifePlan = buildPromptPlan({
  family: 'moss', familyKind: 'NL+layout', mode: 'gen',
  brief: 'still life', positive: 'A hand holding a red apple.',
  rules: realRules, artIntensity: 'balanced',
})
eq(realStillLifePlan.scene, 'still-life', '含手部关系的静物仍按静物分类')
ok(realStillLifePlan.trimCandidates.some((rule) => rule.startsWith('【肢体链条完整】')), '静物裁剪只适用于完整人体链条')
excludes(realStillLifePlan.trimCandidates, realRules.sharedBlocks.anatomySpatialDiscipline.rules[1], '静物保留手物接触规则')
excludes(realStillLifePlan.trimCandidates, realRules.sharedBlocks.anatomySpatialDiscipline.rules[6], '静物保留物体拓扑规则')
ok(realStillLifePlan.retainedRules.some((rule) => rule.includes('画面只描述画内可见') || rule.includes('只描述画内可见且有意义的部位')), '静物保留通用遮挡与可见性规则')
ok(realStillLifePlan.trimCandidates.some((rule) => rule.includes('不通过藏手、裁脚')), '静物裁剪专属人体取景规避建议')

// 检查最终 system，而不只检查计划器数组，避免拆分子句未接入实际装配。
for (const plan of [realBasePlan, realStillLifePlan, basePosterTextPlan]) {
  const system = buildSystem(realRules.families.moss, 'gen', realRules, '', { promptPlan: plan })
  const splitEntries = plan.rulePlan.filter((entry) => /:(?:common|specific)$/.test(entry.id))
  ok(splitEntries.length > 0, '真实规则存在被拆分的复合规则')
  for (const entry of splitEntries) {
    ok(entry.originalText.includes(entry.text), '拆分子句携带可追溯原句')
    eq(system.includes(entry.text), entry.decision !== 'trim', `实际 system 与子句决定一致：${entry.id}`)
  }
}

// 去重键
const keyInput = { familyKind: 'NL+layout', brief: '静物水果和花瓶', artIntensity: 'balanced' }
const keyA = buildPromptPlan(keyInput)
const keyB = buildPromptPlan({ ...keyInput })
eq(keyA.dedupeKey, keyB.dedupeKey, '相同输入 dedupeKey 稳定')
const keyC = buildPromptPlan({ ...keyInput, artIntensity: 'emphasis' })
ok(keyA.dedupeKey !== keyC.dedupeKey, '强度变化 dedupeKey 变化')
const keyD = buildPromptPlan({ ...keyInput, brief: '两个女孩在海边' })
ok(keyA.dedupeKey !== keyD.dedupeKey, '场景/文本变化 dedupeKey 变化')
ok(keyA.dedupeKey.startsWith('prompt-plan:v1:'), 'dedupeKey 带版本前缀')

console.log(`prompt-plan tests: ${count} assertions passed`)
