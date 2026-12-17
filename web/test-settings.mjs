// 运行时设置测试：覆盖优先级、密钥不回显、原子写入、模型清单解析。
import assert from 'node:assert'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSettings } from './settings.js'

let pass = 0, fail = 0
function t(label, fn) {
  try { fn(); pass++; console.log(`  ✓ ${label}`) }
  catch (e) { fail++; console.log(`  ✗ ${label}\n      ${e.message}`) }
}
const eq = (a, b, msg) => assert.strictEqual(a, b, msg || `${JSON.stringify(a)} !== ${JSON.stringify(b)}`)

console.log('='.repeat(70))
console.log(' 运行时设置')
console.log('='.repeat(70))

const defaults = {
  baseURL: 'http://default.local/v1',
  apiKeyEnv: 'TEST_LLM_KEY',
  baseURLEnv: 'TEST_LLM_BASE',
  defaultModel: 'model-a',
  models: [{ id: 'model-a' }, { id: 'model-b' }],
  timeoutSeconds: 120,
  maxTokens: 4000,
}

const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pl-settings-'))
  return { dir, s: createSettings({ dir, defaults }) }
}

// 每个用例用干净环境
delete process.env.TEST_LLM_KEY
delete process.env.TEST_LLM_BASE

console.log('\n[1] 默认值与优先级')
{
  const { dir, s } = mk()
  t('无任何设置时回落 config.json', () => {
    const r = s.resolve()
    eq(r.baseURL, 'http://default.local/v1')
    eq(r.defaultModel, 'model-a')
    eq(r.source.baseURL, 'config')
    eq(r.source.apiKey, 'none')
  })
  t('保存后覆盖 config.json', () => {
    s.save({ baseURL: 'https://saved.example/v1', defaultModel: 'model-b' })
    const r = s.resolve()
    eq(r.baseURL, 'https://saved.example/v1')
    eq(r.defaultModel, 'model-b')
    eq(r.source.baseURL, 'settings')
  })
  t('环境变量优先级最高', () => {
    process.env.TEST_LLM_BASE = 'http://env.example/v1'
    process.env.TEST_LLM_KEY = 'env-key'
    const r = s.resolve()
    eq(r.baseURL, 'http://env.example/v1')
    eq(r.apiKey, 'env-key')
    eq(r.source.baseURL, 'env')
    eq(r.source.apiKey, 'env')
    delete process.env.TEST_LLM_BASE
    delete process.env.TEST_LLM_KEY
  })
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[2] 密钥安全')
{
  const { dir, s } = mk()
  t('publicView 不含密钥明文', () => {
    s.save({ apiKey: 'super-secret-value' })
    const v = s.publicView()
    const dump = JSON.stringify(v)
    assert(!dump.includes('super-secret-value'), '密钥泄漏到 publicView！')
    eq(v.hasApiKey, true)
    assert(v.apiKeyMask.length > 0, '应有掩码')
  })
  t('密钥落单独文件，不进 settings.json', () => {
    const sj = readFileSync(join(dir, 'settings.json'), 'utf8')
    assert(!sj.includes('super-secret-value'), 'settings.json 里出现密钥！')
    assert(existsSync(join(dir, 'llm-key.txt')), '密钥文件不存在')
    eq(readFileSync(join(dir, 'llm-key.txt'), 'utf8').trim(), 'super-secret-value')
  })
  t('传掩码或空值不覆盖已有密钥', () => {
    s.save({ apiKey: '••••••••' })          // 前端把掩码原样回传
    eq(s.resolve().apiKey, 'super-secret-value')
    s.save({ apiKey: undefined })            // 不传
    eq(s.resolve().apiKey, 'super-secret-value')
  })
  t('显式空字符串 = 清除', () => {
    s.save({ apiKey: '' })
    eq(s.resolve().apiKey, '')
    eq(s.publicView().hasApiKey, false)
  })
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[3] 模型清单')
{
  const { dir, s } = mk()
  t('接受字符串数组', () => {
    s.save({ models: ['m1', 'm2'] })
    eq(s.resolve().models.map((m) => m.id).join(','), 'm1,m2')
  })
  t('接受对象数组并保留 label', () => {
    s.save({ models: [{ id: 'm3', label: '模型三' }] })
    eq(s.resolve().models[0].label, '模型三')
  })
  t('过滤无效条目', () => {
    s.save({ models: [{ id: 'm4' }, null, { label: '无 id' }, '  '] })
    eq(s.resolve().models.length, 1)
    eq(s.resolve().models[0].id, 'm4')
  })
  t('传空数组回落到 config.json 的模型', () => {
    s.save({ models: [] })
    eq(s.resolve().models.length, 2)
    eq(s.resolve().source.models, 'config')
  })
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[4] 健壮性')
{
  const { dir, s } = mk()
  t('settings.json 损坏时回落默认值', () => {
    writeFileSync(join(dir, 'settings.json'), '{坏掉的 JSON', 'utf8')
    const r = s.resolve()
    eq(r.baseURL, 'http://default.local/v1')
  })
  t('baseURL 末尾斜杠被归一化', () => {
    s.save({ baseURL: 'https://x.example/v1///' })
    eq(s.resolve().baseURL, 'https://x.example/v1')
  })
  t('写入是原子替换（不留 .tmp 残file）', () => {
    s.save({ defaultModel: 'z' })
    const junk = readdirSync(dir).filter((f) => f.includes('.tmp'))
    eq(junk.length, 0)
  })
  t('本机 Codex UA 预设可保存并解析', () => {
    for (const mode of ['codex-desktop', 'codex-cli', 'prompt-lab', 'runtime']) {
      s.save({ userAgentMode: mode })
      eq(s.resolve().userAgentMode, mode)
      eq(s.publicView().userAgentMode, mode)
    }
    assert.throws(() => s.save({ userAgentMode: 'toString' }))
  })
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[5] VLM 独立配置')
{
  const { dir, s } = mk()
  const vlmDefaults = { apiKeyEnv: 'TEST_VLM_KEY', baseURLEnv: 'TEST_VLM_BASE' }
  const vision = createSettings({ dir, defaults: vlmDefaults, profile: 'vlm' })
  t('旧安装沿用文本连接，VLM 配置独立持久化', () => {
    eq(vision.publicView().useTextService, true)
    eq(vision.publicView().reasoningEffort, 'auto')
    s.save({ apiKey: 'FAKE_TEXT_KEY', defaultModel: 'text-model' })
    vision.save({ useTextService: false, baseURL: 'https://vision.example/v1', apiKey: 'FAKE_VISION_KEY',
      defaultModel: 'vision-model', reasoningEffort: 'high', models: ['vision-model'] })
    const reloaded = createSettings({ dir, defaults: vlmDefaults, profile: 'vlm' })
    eq(reloaded.resolve().apiKey, 'FAKE_VISION_KEY')
    eq(reloaded.publicView().useTextService, false)
    eq(reloaded.publicView().reasoningEffort, 'high')
    eq(reloaded.resolve().defaultModel, 'vision-model')
    eq(s.resolve().apiKey, 'FAKE_TEXT_KEY')
    eq(s.resolve().defaultModel, 'text-model')
    assert(!JSON.stringify(reloaded.publicView()).includes('FAKE_VISION_KEY'))
    assert(!readFileSync(reloaded.paths.settingsPath, 'utf8').includes('FAKE_VISION_KEY'))
  })
  t('无效 VLM 强度在写入设置或密钥前拒绝', () => {
    const before = readFileSync(vision.paths.settingsPath, 'utf8')
    assert.throws(() => vision.save({ reasoningEffort: 'invalid', apiKey: '' }))
    eq(readFileSync(vision.paths.settingsPath, 'utf8'), before)
    eq(vision.resolve().apiKey, 'FAKE_VISION_KEY')
  })
  t('VLM 密钥绑定服务地址，文本服务密钥独立保存', () => {
    vision.save({ baseURL: 'https://other.example/v1' })
    eq(vision.resolve().apiKey, '')
    eq(s.resolve().apiKey, 'FAKE_TEXT_KEY')
    vision.save({ baseURL: 'https://next.example/v1', apiKey: 'FAKE_NEW_VISION_KEY' })
    eq(vision.resolve().apiKey, 'FAKE_NEW_VISION_KEY')
    const interrupted = JSON.parse(readFileSync(vision.paths.settingsPath, 'utf8'))
    interrupted.baseURL = 'https://previous.example/v1'
    writeFileSync(vision.paths.settingsPath, JSON.stringify(interrupted))
    eq(vision.resolve().apiKey, '')
  })
  t('VLM 环境变量使用独立命名', () => {
    process.env.TEST_VLM_KEY = 'FAKE_ENV_VISION_KEY'
    process.env.TEST_VLM_BASE = 'https://env-vision.example/v1'
    try {
      eq(vision.resolve().baseURL, 'https://env-vision.example/v1')
      eq(vision.resolve().apiKey, 'FAKE_ENV_VISION_KEY')
      eq(vision.publicView().source.apiKey, 'env')
      eq(s.resolve().apiKey, 'FAKE_TEXT_KEY')
    } finally {
      delete process.env.TEST_VLM_KEY
      delete process.env.TEST_VLM_BASE
    }
  })
  t('清空 VLM 模型和清单可以覆盖原有默认值', () => {
    const withDefaults = createSettings({ dir, profile: 'vlm', defaults: {
      ...vlmDefaults, defaultModel: 'legacy-vision', models: ['legacy-vision'],
    } })
    withDefaults.save({ defaultModel: '', models: [] })
    eq(withDefaults.resolve().defaultModel, '')
    eq(withDefaults.resolve().models.length, 0)
  })
  t('TLS 校验默认严格，只有显式保存才放宽', () => {
    const fresh = createSettings({ dir, profile: 'vlm', defaults: { ...vlmDefaults } })
    eq(fresh.resolve().tlsMode, 'verify')
    eq(fresh.publicView().tlsMode, 'verify')
    fresh.save({ tlsMode: 'allowSelfSigned' })
    eq(fresh.resolve().tlsMode, 'allowSelfSigned')
    eq(fresh.publicView().tlsMode, 'allowSelfSigned')
    // 非法值必须拒绝，且不能把已有设置写坏
    assert.throws(() => fresh.save({ tlsMode: 'off' }))
    eq(fresh.resolve().tlsMode, 'allowSelfSigned')
  })
  t('VLM 超时时间可保存、校验并在读取时净化', () => {
    const timed = createSettings({ dir, profile: 'vlm', defaults: { ...vlmDefaults, timeoutSeconds: 120 } })
    eq(timed.publicView().timeoutSeconds, 120)
    eq(timed.save({ timeoutSeconds: 300 }).timeoutSeconds, 300)
    eq(timed.resolve().timeoutSeconds, 300)
    for (const invalid of [29, 601, 0, -1, 1.5, 'abc', null, NaN]) {
      const before = readFileSync(timed.paths.settingsPath, 'utf8')
      assert.throws(() => timed.save({ timeoutSeconds: invalid }))
      eq(readFileSync(timed.paths.settingsPath, 'utf8'), before)
      eq(timed.resolve().timeoutSeconds, 300)
    }
    const stored = JSON.parse(readFileSync(timed.paths.settingsPath, 'utf8'))
    for (const broken of [5, 'x', 99999]) {
      stored.timeoutSeconds = broken
      writeFileSync(timed.paths.settingsPath, JSON.stringify(stored))
      eq(timed.resolve().timeoutSeconds, 120)
      eq(timed.publicView().timeoutSeconds, 120)
    }
    timed.save({ timeoutSeconds: 240 })
    eq(timed.save({ defaultModel: 'vision-model' }).timeoutSeconds, 240)
  })
  t('文本服务也有独立的 TLS 策略，两条链路互不影响', () => {
    const textDir = mkdtempSync(join(tmpdir(), 'pl-settings-tls-'))
    try {
      const text = createSettings({ dir: textDir, defaults })
      eq(text.resolve().tlsMode, 'verify')
      eq(text.publicView().tlsMode, 'verify')
      text.save({ tlsMode: 'allowSelfSigned' })
      eq(text.resolve().tlsMode, 'allowSelfSigned')
      assert.throws(() => text.save({ tlsMode: 'nonsense' }))
      eq(text.resolve().tlsMode, 'allowSelfSigned')
      // 同一个目录下的 VLM 配置不受文本侧影响
      const vision = createSettings({ dir: textDir, profile: 'vlm', defaults: { ...vlmDefaults } })
      eq(vision.resolve().tlsMode, 'verify')
    } finally {
      rmSync(textDir, { recursive: true, force: true })
    }
  })
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n======================================================================')
console.log(` 结果: ${pass} 通过 / ${fail} 失败`)
console.log('======================================================================')
process.exit(fail ? 1 : 0)
