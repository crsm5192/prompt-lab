/**
 * DSH 本地 KV 存储适配：提示词柜、规则持久化与上一份有效规则备份。
 *
 * 与 web/cabinet.js、web/rule-store.js 的 NAS 文件版共用同一套校验/选择/规范化逻辑，
 * 只把读写介质换成 DSH storageDomain.table('state')：
 *   - table.get(key) 同步返回已存 JSON 值，缺失为 undefined
 *   - await table.put(key, JSON 值)
 *   - 只使用 'cabinet'、'rules' 两个键（KV 的值形状）：
 *       cabinet: 条目数组（与 prompt-cabinet.json 相同）
 *       rules:   { rules: 最近一次保存的规范化规则, backup: 上一份有效规则（原始解析结果） }
 *
 * 返回 { cabinet, ruleStore }，调用接口与 Web 版一致：
 *   - cabinet.list() / cabinet.select(selection, mode) 同步
 *   - cabinet.change(action, body) 返回 Promise（KV 的 put 是异步的），调用方须 await
 *   - ruleStore.refresh() / ruleStore.warning 同步
 *   - ruleStore.save(rules) 返回 Promise<{ rules, backup }>，调用方须 await
 *
 * 写入串行由调用方负责：本模块不在模块级保存任何状态，也不对并发 save/change 加锁。
 * 每次 refresh() 都重新读表（表未变时直接用上次解析结果）；save() 落盘前先对齐存储，
 * 保证 backup 记的是存储里最近一份有效规则。
 */
import { createCabinetStore } from '../web/cabinet.js'
import { positiveOnlyRules, validateRules } from '../web/rule-store.js'

const CABINET_KEY = 'cabinet'
const RULES_KEY = 'rules'

/** save() 返回值里的 backup 文案（Web 版是备份文件路径，DSH 版备份在本地 KV 内）。 */
const BACKUP_LABEL = 'DSH 本地存储（rules.backup）'

const clone = (value) => structuredClone(value)
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const recordText = (raw) => (raw === undefined ? '' : JSON.stringify(raw))

function readRuleValue(value) {
  if (!isObject(value)) throw new Error('规则存储值格式无效')
  return validateRules(clone(value))
}

function createRuleStore(table, fallbackRules) {
  let previousRules // 最近一份有效规则（原始解析结果）；save 时作为 backup 写入
  let current // positiveOnlyRules 规范化后对外提供的规则
  let lastSeen // 上次读取到的 rules 记录文本；undefined 表示还没成功读过
  let warning = ''

  // 与 Web 版同样的回退顺序：当前规则 → 上一份有效备份。
  function adopt(raw) {
    try {
      if (!isObject(raw)) throw new Error('规则存储值格式无效')
      return { rules: readRuleValue(raw.rules), warning: '' }
    } catch (error) {
      if (isObject(raw) && raw.backup !== undefined) {
        try { return { rules: readRuleValue(raw.backup), warning: '规则数据损坏，已使用上一份有效备份；请重新保存规则' } }
        catch { /* 备份也不可用，交给调用方回落 */ }
      }
      return { error }
    }
  }

  let initial
  try { initial = { raw: table.get(RULES_KEY) } }
  catch (error) { initial = { error } }

  if (initial.error) {
    previousRules = clone(fallbackRules)
    warning = `规则存储读取失败，已使用默认规则：${initial.error.message}`
  } else if (initial.raw === undefined) {
    previousRules = clone(fallbackRules)
  } else {
    const adopted = adopt(initial.raw)
    if (adopted.rules) { previousRules = adopted.rules; warning = adopted.warning }
    else { previousRules = clone(fallbackRules); warning = `规则存储无效，已使用默认规则：${adopted.error.message}` }
  }
  if (!initial.error) lastSeen = recordText(initial.raw)
  current = positiveOnlyRules(previousRules)

  // 同步对齐存储：外部改过才重新解析；损坏时保留上次有效规则并记 warning。
  function pull() {
    let raw
    try { raw = table.get(RULES_KEY) }
    catch (error) { warning = `规则存储读取失败，继续使用上次有效规则：${error.message}`; return }
    const text = recordText(raw)
    if (lastSeen !== undefined && text === lastSeen) return
    lastSeen = text
    if (raw === undefined) { warning = '规则存储为空，继续使用上次有效规则'; return }
    const adopted = adopt(raw)
    if (adopted.rules) { previousRules = adopted.rules; current = positiveOnlyRules(adopted.rules); warning = adopted.warning }
    else warning = `规则存储无效，继续使用上次有效规则：${adopted.error.message}`
  }

  function refresh() {
    pull()
    return clone(current)
  }

  async function save(next) {
    // 先整份校验并规范化；无效输入在这里抛 400，不碰存储也不动内存状态。
    const normalized = positiveOnlyRules(validateRules(next))
    pull()
    const record = { rules: normalized, backup: clone(previousRules) }
    await table.put(RULES_KEY, clone(record))
    previousRules = normalized
    current = normalized
    lastSeen = recordText(record)
    warning = ''
    return { rules: clone(current), backup: BACKUP_LABEL }
  }

  return { refresh, save, get warning() { return warning } }
}

export function createStores(table, defaults) {
  if (!table || typeof table.get !== 'function' || typeof table.put !== 'function') {
    throw new TypeError('createStores 需要 storageDomain.table("state")（同步 get、异步 put）')
  }
  if (!isObject(defaults)) throw new TypeError('createStores 需要解析好的 web/rules.json 作为 defaults')
  const fallbackRules = validateRules(clone(defaults))

  const cabinet = createCabinetStore({
    load() {
      const raw = table.get(CABINET_KEY)
      return raw === undefined ? [] : clone(raw)
    },
    // createCabinetStore.change 检测到 Promise 会等它完成后再返回条目；Web 文件版仍是同步的。
    save(items) { return table.put(CABINET_KEY, clone(items)) },
  })

  return { cabinet, ruleStore: createRuleStore(table, fallbackRules) }
}
