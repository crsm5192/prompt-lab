import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { inputError } from './output.js'

// 提示词柜的条目逻辑（NAS 文件与 DSH 本地 KV 共用）。
export function createCabinetStore({ load, save }) {
  function list() {
    let items
    try {
      items = load()
      if (!Array.isArray(items) || !items.every(entry => entry && typeof entry.id === 'string'
        && typeof entry.name === 'string' && typeof entry.text === 'string' && entry.text.trim()
        && Number.isSafeInteger(entry.version) && ['blend', 'prefix'].includes(entry.mode))) throw new Error()
    }
    catch (error) {
      if (error.code === 'ENOENT') return []
      throw new Error('无法读取提示词柜')
    }
    return items
  }

  function change(action, body = {}) {
    const items = list()
    if (action === 'reorder') {
      const ids = body.ids
      if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
        throw inputError('无效的提示词柜排序列表')
      }
      if (new Set(ids).size !== ids.length) {
        throw inputError('提示词柜排序列表包含重复条目')
      }
      const byId = new Map(items.map(entry => [entry.id, entry]))
      if (ids.length !== items.length || ids.some(id => !byId.has(id))) {
        throw Object.assign(new Error('条目已在别处修改或删除，请重新载入提示词柜。'), { status: 409 })
      }
      const reordered = ids.map(id => byId.get(id))
      const saved = save(reordered)
      if (saved && typeof saved.then === 'function') return saved.then(() => reordered)
      return reordered
    }
    const index = items.findIndex(entry => entry.id === body.id)
    if (action !== 'create' && (index < 0 || items[index].version !== body.version)) {
      throw Object.assign(new Error('条目已在别处修改或删除，请重新载入提示词柜。'), { status: 409 })
    }
    if (action === 'delete') items.splice(index, 1)
    else {
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      const mode = body.mode ?? (action === 'update' ? items[index].mode : 'blend')
      if (!name || !text || name.length > 100 || text.length > 8000) throw inputError('请填写名称（最多 100 字）和内容（最多 8000 字）')
      if (!['blend', 'prefix'].includes(mode)) throw inputError('未知的条目用法')
      const entry = { id: action === 'create' ? randomUUID() : body.id, version: action === 'create' ? 1 : body.version + 1, name, text, mode }
      if (action === 'create') items.push(entry)
      else items[index] = entry
    }
    const saved = save(items)
    // DSH 的保存是异步的；NAS 文件保存保持同步返回。
    if (saved && typeof saved.then === 'function') return saved.then(() => items)
    return items
  }

  function select(selection, mode) {
    if (selection === undefined) return []
    if (!Array.isArray(selection)) throw inputError('无效的提示词柜选项')
    if (!selection.length) return []
    if (!['gen', 'refine', 'reverse'].includes(mode)) throw inputError('提示词柜可用于生成、润色和反推')
    const entries = new Map(list().map(entry => [entry.id, entry]))
    const seen = new Set()
    return selection.map(item => {
      // Older clients send just the ID and use the entry's original mode.
      const legacy = typeof item === 'string'
      const id = legacy ? item : item?.id
      if (typeof id !== 'string' || seen.has(id)) throw inputError('无效的提示词柜选项')
      seen.add(id)
      const entry = entries.get(id)
      if (!entry) throw inputError('选中的条目已删除，请重新载入提示词柜')
      if (legacy) return entry
      if (!['blend', 'prefix'].includes(item.mode)) throw inputError('未知的条目用法')
      return { ...entry, mode: item.mode }
    })
  }
  return { list, change, select }
}

export function createCabinet(path) {
  return createCabinetStore({
    load: () => JSON.parse(readFileSync(path, 'utf8')),
    save(items) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const temp = path + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(temp, JSON.stringify(items), { flag: 'wx', mode: 0o600 })
        renameSync(temp, path)
      } finally { rmSync(temp, { force: true }) }
    },
  })
}

export function prependEntries(positive, prefixes, family) {
  function join(text) {
    // A refinement can already start with the selected literals.
    for (;;) {
      const found = prefixes.find(p => text.startsWith(p) && (!text[p.length] || /[\s,，]/.test(text[p.length])))
      if (!found) break
      text = text.slice(found.length).replace(/^[\s,，]+/, '')
    }
    return [...prefixes, text].filter(Boolean).reduce((a, b) =>
      a + (/[.,;:!?，。；：！？]$/.test(a) ? ' ' : ', ') + b)
  }
  if (family.kind === 'NL+layout' && positive.trimStart().startsWith('{')) {
    const layout = JSON.parse(positive)
    if (typeof layout.summary?.caption !== 'string') throw Object.assign(new Error('MOSS Layout 缺少全局描述'), { status: 502 })
    layout.summary.caption = join(layout.summary.caption)
    return JSON.stringify(layout)
  }
  return join(positive)
}
