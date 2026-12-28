// 只处理通过 Layout 编译器校验的提示字段，不在整段 JSON、画内原文或调色板上做替换。
import { QUALITY_WORDS } from './engine.js'

const quality = [...QUALITY_WORDS, 'ultra highres', 'incredibly absurdres', 'low quality', 'worst quality', 'normal quality']
  .filter(word => !word.endsWith(':')).map(word => word.replaceAll(' ', '[ _-]+')).join('|')
const name = `@[a-z0-9_][a-z0-9_-]*(?:\\.[a-z0-9_-]+)*|score_\\d+(?:_\\w+)?|${quality}`
const tag = String.raw`(?<![\w@.])([\[(]{0,4})(${name})(?![\w-])(?:[ \t]*:{1,2}[ \t]*[+-]?(?:\d+(?:\.\d+)?|\.\d+))?[\])]{0,4}`
const keyOf = word => word.startsWith('@') ? word.toLowerCase() : word.toLowerCase().replace(/[ _-]+/g, ' ')
const tagPattern = new RegExp(tag, 'gi')
const separator = /[,，、;；|/\n。.!?]/

// 独立质量标签与正文中的 “high quality fabric” 不同。@ 触发词也可能嵌在描述中。
function tokens(value) {
  const result = []
  const matches = [...value.matchAll(tagPattern)]
  for (const [i, m] of matches.entries()) {
    const [raw, open, word] = m
    const start = m.index, end = start + raw.length
    if (!open && !word.startsWith('@') && raw === word) {
      let left = start - 1, right = end
      while (left >= 0 && /[ \t\r]/.test(value[left])) left--
      while (right < value.length && /[ \t\r]/.test(value[right])) right++
      // 兼容用空格串联的一组标签；相邻普通单词仍是正文，不锁定它们。
      const previous = matches[i - 1], next = matches[i + 1]
      if (left >= 0 && !separator.test(value[left]) && !(previous && previous.index + previous[0].length === left + 1)) continue
      if (right < value.length && !separator.test(value[right]) && next?.index !== right) continue
    }
    result.push({ raw, start, end, word, key: keyOf(word) })
  }
  return result
}

// 只看原请求中紧邻目标的操作；不把“删除背景，保留质量词”、否定、模型备注或修复指令当授权。
const target = new RegExp(`${tag}|((?:质量|画质)(?:词|标签)|quality (?:words?|terms?|tags?))|(?:风格|画风|样式|LoRA)?触发词|(?:style )?triggers?(?: words?| tags?)?`, 'gi')
const joiner = /^\s*(?:[,，、/和及与或]|and\b|or\b)\s*$/i
const change = /(?:删除|删掉|移除|去掉|去除|清除|清空|取消|替换|换掉|删|(?:不要|别|不)保留|不要|\b(?:remove|delete|drop|strip|replace|change|(?:do not|don['’]t|never) (?:keep|preserve))\b)\s*(?:(?:全部|所有|原有|原来|已有|这些|这个|的|\ball\b|\bthe\b|\bexisting\b)\s*)*$/i
const negated = /(?:不|不要|不可|不许|不用|无需|不能|不得|禁止|别|勿|避免|拒绝|\bnot|n['’]t|\bnever|\bavoid)\s*(?:再|去|随意|擅自|自动)?\s*$/i
const keepAfter = /^\s*(?:请|要|照常|依旧|原样|继续|都)?\s*(?:保留|不动|不变|留着|(?:不要|别)(?!保留)|不删|不改)/
const afterTarget = /^\s*(?:都|全部|统统|(?:的)?权重)?\s*(?:删除|删掉|移除|去掉|去除|清除|清空|取消|换成|换为|替换为|替换成|改为|改成|调为|换掉|(?:不要|别|不)保留)/

function editTargets(request, { allowed, kept, mentioned, weights }) {
  const text = request.replace(/[「」“”"`]/g, '')
  const hits = [...text.matchAll(target)]
  for (const m of hits) if (m[2]) mentioned.add(keyOf(m[2]))
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].index
    const before = text.slice(Math.max(0, start - 80), start)
    const action = before.match(change)
    const deny = negated.test(before.slice(0, action?.index).replace(/(?:把|将)\s*$/, ''))
    const keep = deny || (!action && /(?:保留|不要动|不改|除了?|\bkeep|\bexcept|\bpreserve)\s*$/i.test(before))
    let end = start + hits[i][0].length
    // “去掉质量词中的 highres”只授权点名的词，不能放开整个类别。
    if (!hits[i][2] && hits[i + 1]?.[2] && /^\s*(?:(?:中|里)?的|[:：])?\s*$/.test(text.slice(end, hits[i + 1].index))) {
      i++
      end = hits[i].index + hits[i][0].length
    }
    const from = i
    while (hits[i + 1] && joiner.test(text.slice(end, hits[i + 1].index))) {
      const next = hits[i + 1]
      if (/[,，]/.test(text.slice(end, next.index)) && (keep || keepAfter.test(text.slice(next.index + next[0].length)))) break
      i++
      end = hits[i].index + hits[i][0].length
    }
    const after = text.slice(end, end + 32)
    if (action?.[0].trim() === '不要' && !/^\s*(?:$|[,，。;；！!?？])/.test(after)) continue
    if (!keep && !action && !afterTarget.test(after) && !keepAfter.test(after)) continue
    for (let j = from; j <= i; j++) {
      const [, , word, qualityGroup] = hits[j]
      const key = word ? keyOf(word) : qualityGroup ? 'quality' : 'trigger'
      if (keep || keepAfter.test(after)) kept.add(key)
      else if (/^\s*(?:的?权重|(?:['’]s\s*)?weight\b)/i.test(after)) weights.add(key)
      else allowed.add(key)
    }
  }
}

function withoutTags(value, found) {
  if (!found.length) return value
  let rest = '', end = 0
  for (const t of found) {
    rest += value.slice(end, t.start)
    end = t.end
    const delimiter = value.slice(end).match(/^[ \t]*[,，、;；|/\n]?[ \t]*/)[0]
    end += delimiter.length
    if (end === value.length) rest = rest.replace(/[,，、;；|/\s]+$/, '')
  }
  return (rest + value.slice(end)).trim()
}

// 原样返回时连标点都不重写；修复时先移走候选中受保护的同名词，再按字段归位。
function restore(value, wanted, managed, weights) {
  const list = typeof value !== 'string'
  const parts = list ? value || [] : [value]
  const found = parts.map(s => tokens(s).filter(managed))
  const actual = found.flat()
  // 调权重不是删除授权：仅采纳候选中同名词的新权重，整词漏掉时仍恢复原词。
  if (weights.size) {
    const changed = new Map(actual.filter(t => weights.has(t.key)).map(t => [t.word, t]))
    wanted = wanted.map(group => group.map(t => changed.get(t.word) || t))
  }
  const expected = wanted.flat()
  if (actual.length === expected.length && actual.every((t, i) => t.raw === expected[i].raw)) return value
  const body = parts.map((s, i) => withoutTags(s, found[i])).filter(Boolean)
  if (!list) return [...expected.map(t => t.raw), ...body].join(', ')
  for (const [index, group] of wanted.entries()) {
    if (group.length) body.splice(index, 0, group.map(t => t.raw).join(', '))
  }
  return body
}

export function createLayoutTags(source, feedback, hardNote) {
  const edits = { allowed: new Set(), kept: new Set(), mentioned: new Set(), weights: new Set() }
  for (const request of [feedback, hardNote]) if (typeof request === 'string') editTargets(request, edits)
  const { allowed, kept, mentioned, weights } = edits
  const originals = new Set()
  const editable = key => {
    if (kept.has(key) || weights.has(key)) return false
    if (allowed.has(key)) return true
    const category = key.startsWith('@') ? 'trigger' : 'quality'
    return allowed.has(category) && !kept.has(category)
  }
  const snapshot = value => tokens(value).filter(({ key }) => {
    originals.add(key)
    return !editable(key)
  })
  // 用户点名的新替代词由模型写入，模型自行添加的质量词不能跟着回填进入结果。
  const managed = ({ key }) => originals.has(key) ? !editable(key) : !key.startsWith('@') && !mentioned.has(key)
  const plan = (original, arrayKey) => {
    const caption = [snapshot(original.caption)]
    const tags = (original[arrayKey] || []).map(snapshot)
    return item => {
      const restored = restore(item.caption, caption, managed, weights)
      if (!restored) throw new Error('请保留各元素的实际描述，不要把其它字段的标签作为 caption')
      item.caption = restored
      const list = restore(item[arrayKey], tags, managed, weights)
      if (list) item[arrayKey] = list
    }
  }
  const summary = plan(source.base.summary, 'meta')
  const items = source.base.items.map(item => plan(item, 'tags'))
  if (!originals.size) return null
  return (positive, locked) => {
    const data = JSON.parse(positive)
    summary(data.summary)
    const sameOrder = data.items.length === items.length && data.items.every((item, i) => item.label === source.base.items[i].label)
    for (const [i, item] of data.items.entries()) {
      // 解锁后允许调序、增删和移动；优先认原描述，不能将消失元素的词补到另一个标签上。
      const index = locked ? i : source.captionIndex(item) ?? source.boxIndex(item) ?? (sameOrder ? i : null)
      if (index != null) items[index]?.(item)
    }
    return JSON.stringify(data)
  }
}
