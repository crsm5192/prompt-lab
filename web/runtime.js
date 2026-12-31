// Shared request pipeline: the HTTP server and DSH provide separate stores and connections.
import { readFileSync, realpathSync } from 'node:fs'
import { prependEntries } from './cabinet.js'
import { searchCharacter, verifyAnchors, applyAnchorFix } from './character.js'
import { detectRefusal, extractTagsFromVlm } from './vlm.js'
import { imageMetadata } from './image-meta.js'
import { qualityDirection } from './art-direction.js'
import { bboxPlan } from './moss-bbox.js'
import { createLayoutLock } from './moss-layout.js'
import { createLayoutTags } from './moss-iteration.js'
import { cleanMossCaption, planMossCaption, reviewMossCaption } from './moss-fidelity.js'
import { assembleNibbles, convertNai, nibblesCheck } from './nibbles.js'
import { reviewPrompt } from './prompt-quality.js'
import { buildPromptPlan } from './prompt-plan.js'
import { validateTask, validateOutput, repairInstruction, compileResultLayout, inputError, wantsLayout, wantsPlainDescription, normalizeParams } from './output.js'
import {
  asString, buildSystem, buildUser, extractJson, salvageField, fieldText, QUALITY_WORDS,
  cameraPrompt, cameraFromPrompt as cameraFromPromptText, finalizeText, measureLength,
  wd14ToPrompt, styleFor,
} from './engine.js'

export function createPromptRuntime({ config, rules, ruleStore, cabinet, llm, vlm, booru, viking, resolveVlmSettings, signal, plugin = false }) {
  const deps = { llm, viking, booru }
  const WD14 = config.wd14 || {}
  const wd14Base = String(WD14.host || 'http://127.0.0.1:33001').replace(/\/+$/, '')

  // ── WD14 调用 ───────────────────────────────────────────────────────────────

  async function callWd14(payload) {
    signal?.throwIfAborted()
    if (WD14.enabled === false) throw inputError('WD14 未配置，请在连接设置中填写地址')
    const timeout = Number(WD14.timeoutSeconds) * 1000 || 120000
    const res = await fetch(`${wd14Base}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threshold: Number(WD14.threshold) || 0.35,
        charThreshold: Number(WD14.charThreshold) || 0.85,
        top: Number(WD14.top) || 80,
        ...payload,
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      ...(plugin ? { redirect: 'error' } : {}),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(plugin ? `WD14 HTTP ${res.status}` : `WD14 ${res.status}：${text.slice(0, 200)}`)
    return JSON.parse(text)
  }

  async function probeWd14() {
    if (WD14.enabled === false) return { ok: true, disabled: true }
    try {
      const response = await fetch(`${wd14Base}/health`, { signal: AbortSignal.timeout(8000), ...(plugin ? { redirect: 'error' } : {}) })
      const j = await response.json()
      return { ...j, ok: response.ok && j.ok === true && j.loaded === true, base: wd14Base }
    } catch (e) {
      return { ok: false, base: wd14Base, error: String(e.message || e) }
    }
  }

  // ── 族工具 ──────────────────────────────────────────────────────────────────

  function familyOf(id) {
    const fams = rules.families || {}
    if (typeof id === 'string' && /^(?:nibbles|noob2)$/i.test(id)) id = 'nibbles'
    if (id && !Object.hasOwn(fams, id)) throw inputError(`未知族：${id}`)
    return id ? fams[id] : (Object.hasOwn(fams, 'generic') ? fams.generic : null)
  }

  function familyList() {
    return Object.keys(rules.families || {}).map((id) => {
      const f = rules.families[id]
      return {
        id,
        label: asString(f.label) || id,
        kind: asString(f.kind) || 'tag',
      }
    })
  }

  /**
   * 长度与重复体检，统一给 notes 追加告警。
   *
   * 阈值来自 2026-11 本机 A/B 实测（见 engine.js 的 LEN_LIMITS 注释）。
   * 只告警不裁剪：裁掉内容会破坏画面语义。
   *
   * @returns {object|null} measureLength 的结果，供接口回传
   */
  function checkLengthAndRepeat(positive, family, notes) {
    let len = null
    try {
      len = measureLength(positive, family, rules)
    } catch {
      return null
    }
    if (!len) return null
    // measureLength 已将 MOSS Layout 识别为结构化数据，不套用散文预算与重复度。
    if (family.kind === 'Nibbles' && (len.over || len.warn)) {
      const threshold = len.over ? `，已超过 ${len.hardMax} token 告警线` : ''
      notes.unshift(`正文约 ${len.value} token${threshold}。Noob2 暂按 Anima 的长度预算，建议控制在 ${len.targetMax} token 以内。`)
    } else if (len.over) {
      notes.unshift(`⚠ 正文约 ${len.value} token（超限告警阈值 ${len.hardMax}，约 ${Math.round(len.hardMax / 1.45)} 词）。`
        + `实测超过这个量会丢低权重细节、景别漂移，建议精简到 ${len.targetMax} token 以内。`)
    } else if (len.warn) {
      notes.unshift(`正文约 ${len.value} token（建议上限 ${len.targetMax}，约 ${Math.round(len.targetMax / 1.45)} 词）。`
        + `实测这个长度起容易丢细节（发饰、配饰等）并让景别变远，可考虑精简。`)
    }
    const rep = len.repetition || {}
    if (rep.top >= 3 || rep.ratio >= 30) {
      notes.unshift(`⚠ 重复度偏高：有一句重复了 ${rep.top} 次${rep.sample ? `（"${rep.sample.slice(0, 40)}…"）` : ''}`
        + `，近似重复 ${rep.nearPairs || 0} 对。实测重复会放大该概念的权重、压过其它描述`
        + `（例如反复写 neon 会把服装染成荧光色），建议改写而不是复述。`)
    }
    return len
  }

  // ── 核心：生成/润色/迭代/整理 ───────────────────────────────────────────────

  function positiveSection(text) {
    const negativeHeader = /^[ \t]*(?:#{1,6}\s*|[-*]\s+)?(?:\*{1,2})?(?:negative(?: prompt)?|负面(?:提示词|词)?|反向(?:提示词|词)?)(?:\*{1,2})?\s*[:：]/im
    const index = text.search(negativeHeader)
    return (index < 0 ? text : text.slice(0, index)).trim()
  }

  const quotedLiteral = /"(?:\\.|[^"\\])*"|“[^”]*”|‘[^’]*’/g
  const loraLiteral = /<lora:[^>\r\n]+>/gi
  const weightedLiteral = /\(\(?\s*[@A-Za-z0-9_.\-/]+\s*:{1,2}\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*\)?\)?|\[[^\]\r\n]+::\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\]/g
  const underscoredLiteral = /(?<![A-Za-z0-9_@])[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+(?![A-Za-z0-9_])/g
  const atLiteral = /@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g

  function isQualityLiteral(value) {
    const bare = String(value).replace(/^\(+|\)+$/g, '').replace(/:{1,2}[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/, '').trim()
    const normalized = bare.toLowerCase().replace(/[_-]+/g, ' ')
    return QUALITY_WORDS.some(word => word.toLowerCase() === normalized) || /^score_\d+(?:_\w+)?$/i.test(bare)
  }

  function collectPromptLiterals(payload, mode, family, layoutTags = null) {
    const fields = mode === 'gen' ? ['brief', 'base', 'note', 'hardNote']
      : mode === 'refine' ? ['source', 'base', 'note', 'hardNote']
        : mode === 'iterate' ? ['positive', 'feedback', 'hardNote']
          : ['base', 'note', 'hardNote']
    const values = []
    const protectedTextValues = []
    const layoutFields = value => {
      try {
        const parsed = JSON.parse(value)
        if (!parsed?.summary || !Array.isArray(parsed.items)) return null
        const visible = []
        const addString = item => {
          if (typeof item === 'string' && item) visible.push(item)
          else if (Array.isArray(item)) for (const entry of item) addString(entry)
        }
        addString(parsed.summary.caption)
        addString(parsed.summary.meta)
        addString(parsed.summary.palette)
        for (const item of parsed.items) {
          addString(item?.caption)
          addString(item?.tags)
          addString(item?.palette)
        }
        return { visible, textValues: parsed.items.map(item => item?.text).filter(value => typeof value === 'string' && value) }
      } catch { return null }
    }
    for (const key of fields) {
      const value = asString(payload[key])
      if (!value) continue
      const structured = family?.kind === 'NL+layout' && ['positive', 'source', 'base'].includes(key)
        ? layoutFields(value) : null
      if (!structured) {
        values.push(value)
        continue
      }
      // Layout schema, enum values and coordinates are not user prompt literals.
      values.push(...structured.visible)
      const textValues = key === 'positive' && mode === 'iterate' && layoutTags
        ? layoutTags.protectedTextValues || [] : structured.textValues
      protectedTextValues.push(...textValues)
      values.push(...textValues)
    }
    const literals = []
    const add = token => {
      // Nibbles artist syntax requires spaces; this is a family-native conversion, not generic cleanup.
      if (family?.kind === 'Nibbles' && /^@[A-Za-z0-9]+_[A-Za-z0-9_]+$/.test(token)) return
      if (token && !literals.includes(token) && !isQualityLiteral(token)) literals.push(token)
    }
    const addText = token => {
      if (typeof token === 'string' && token && !literals.includes(token)) literals.push(token)
    }
    for (const value of values) {
      for (const match of value.matchAll(quotedLiteral)) add(match[0])
      for (const match of value.matchAll(loraLiteral)) add(match[0])
      for (const match of value.matchAll(weightedLiteral)) add(match[0])
      for (const match of value.matchAll(underscoredLiteral)) add(match[0])
    }
    const isNegatedAddition = (value, index) => {
      const prefix = value.slice(Math.max(0, index - 56), index)
      return /(?:不要|别|不许|禁止|勿|不应|无需|不用|do\s+not|don't|never|avoid)[^。.!?;；\n]{0,36}(?:新增|添加|加上|加入|增加|引入|使用|写入|add|include|insert|introduce|use|write)\s*$/i.test(prefix)
    }
    // @ tokens in an explicit base are required inputs; other sources preserve only explicit style/trigger use,
    // and a negated request to add a token is never converted into a must-preserve instruction.
    const triggerSources = []
    const sourceKey = mode === 'iterate' ? 'positive' : mode === 'refine' ? 'source' : null
    for (const [key, include] of [['base', true], [sourceKey, Boolean(sourceKey)]]) {
      if (!include) continue
      const raw = asString(payload[key])
      const structured = family?.kind === 'NL+layout' ? layoutFields(raw) : null
      if (structured) {
        triggerSources.push(...structured.visible)
        const textValues = key === 'positive' && mode === 'iterate' && layoutTags
          ? layoutTags.protectedTextValues || [] : structured.textValues
        triggerSources.push(...textValues)
      } else if (raw) triggerSources.push(raw)
    }
    for (const value of triggerSources) for (const match of asString(value).matchAll(atLiteral)) add(match[0])
    for (const value of values) {
      for (const match of value.matchAll(atLiteral)) {
        const context = value.slice(Math.max(0, match.index - 40), match.index)
          + ' ' + value.slice(match.index + match[0].length, match.index + match[0].length + 40)
        const explicitTokenUse = /风格|画风|触发词|(?:^|[^\w])style(?:\s+trigger)?\b|(?:^|[^\w])triggers?\b|(?:^|[^\w])lora\b|保留|保持|使用|添加|加入|新增|keep|preserve|retain|use|add|include|introduce/i.test(context)
        if (explicitTokenUse && !isNegatedAddition(value, match.index)) add(match[0])
      }
    }
    for (const value of protectedTextValues) addText(value)
    const request = [payload.feedback, payload.note, payload.hardNote].map(asString).join('\n')
    const negatesRemoval = /(?:不要|别|不应|不许|不能|do not|don't|never)[^。.!?\n]{0,18}(?:删除|移除|去掉|清除|remove|delete|drop|strip)/i.test(request)
    const removeAllTriggers = !negatesRemoval && /(?:删除|移除|去掉|清除|不要保留|remove|delete|drop|strip)\s*(?:全部|所有|all|existing)?\s*(?:风格)?(?:触发词|triggers?)/i.test(request)
    const explicitWeightChange = token => {
      const weighted = token.match(/^\(\(?\s*([^():\r\n]+?)\s*:{1,2}\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*\)?\)?$/)
      const lora = token.match(/^<lora:([^:>]+):[^>]+>$/i)
      const name = weighted?.[1]?.trim() || lora?.[1]?.trim()
      if (!name) return false
      const lower = request.toLowerCase()
      const mentionsName = lower.includes(name.toLowerCase()) || lower.includes(name.replace(/_/g, ' ').toLowerCase())
      const weightAction = /(?:权重|\bweight\b)[^。.!?;；\n]{0,32}(?:改(?:为|成)|调(?:为|成|整)|设(?:为|成)|替换为|set\s+to|change\s+to|to|=)\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)/i.test(request)
        || /(?:改(?:为|成)|调(?:为|成|整)|设(?:为|成)|set\s+to|change\s+to)[^。.!?;；\n]{0,24}(?:权重|\bweight\b)/i.test(request)
      const negated = /(?:不要|别|不许|禁止|勿|do\s+not|don't|never)[^。.!?;；\n]{0,40}(?:权重|\bweight\b)/i.test(request)
      return mentionsName && weightAction && !negated
    }
    return literals.filter(token => {
      if (explicitWeightChange(token)) return false
      if (token.startsWith('@') && removeAllTriggers) return false
      const index = request.toLowerCase().indexOf(token.toLowerCase())
      if (index < 0) return true
      const before = request.slice(Math.max(0, index - 48), index)
      const after = request.slice(index + token.length, index + token.length + 48)
      if (/(?:不要|别|不应|不许|不能|do not|don't|never)[^。.!?\n]{0,24}(?:删除|移除|去掉|清除|替换|换掉|改为|改成|翻译|译成|remove|delete|drop|strip|replace|change|translate)\s*$/i.test(before)) return true
      // A literal immediately following a destination cue is the requested new value, not an old token to remove.
      if (/(?:改成|改为|换成|换为|替换成|替换为|写成|写作|译成|译为|翻译成|翻译为|设置为|设为|to|into|as|with)\s*$/i.test(before)) return true
      // Explicitly named old values followed by a replacement/translation action are authorized to change.
      if (/^\s*(?:改成|改为|换成|换为|替换成|替换为|写成|译成|译为|翻译成|翻译为|to\b|into\b|with\b|as\b)/i.test(after)) return false
      return !/(?:删除|移除|去掉|清除|替换|换掉|改为|改成|翻译|译成|remove|delete|drop|strip|replace|change|translate)\s*(?:(?:全部|所有|原有|已有|the|all|existing)\s*)*$/i.test(before)
    })
  }

  function restorePromptLiterals(text, literals, family) {
    let result = asString(text)
    if (!result || (family?.kind === 'NL+layout' && result.trim().startsWith('{'))) return result
    const missing = []
    const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // 连续多点后紧跟 token 字符属于扩展（@abc..def / @abc...def），不把 base 当完整匹配；
    // 句末省略号（@abc... 后无 token 内容）仍视为准确 token 边界。
    const atTokenBoundary = '(?![A-Za-z0-9_-]|\\.+[A-Za-z0-9_-])'
    const exactAtToken = (source, token) => new RegExp(`(^|[^A-Za-z0-9_@])${escapeRegex(token)}${atTokenBoundary}`, 'i').test(source)
    const weightedBase = token => {
      const square = token.match(/^\[([^\]\r\n]+?)::\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\]$/)
      if (square) return square[1].trim()
      const round = token.match(/^\(\(?\s*([^():\r\n]+?)\s*:{1,2}\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*\)?\)?$/)
      return round ? round[1].trim() : ''
    }
    const equivalentReplace = token => {
      const quoted = token.match(/^"((?:\\.|[^"\\])*)"$|^“([^”]*)”$|^‘([^’]*)’$|^'((?:\\.|[^'\\])*)'$/)
      const quotedContent = quoted && (quoted[1] ?? quoted[2] ?? quoted[3] ?? quoted[4])
      if (quotedContent) {
        const escapedContent = escapeRegex(quotedContent)
        const quotedPattern = new RegExp(`(^|[^A-Za-z0-9_])(${escapedContent})(?=$|[^A-Za-z0-9_])`, 'i')
        if (quotedPattern.test(result)) {
          result = result.replace(quotedPattern, (_match, before) => `${before}${token}`)
          return true
        }
      }
      const lora = token.match(/^<lora:([^:>]+):[^>]+>$/i)
      const base = lora?.[1] || weightedBase(token)
      if (!base) return false
      const forms = [...new Set([base, base.replace(/_/g, ' '), base.replace(/-/g, ' ')])]
      for (const form of forms) {
        const escaped = escapeRegex(form)
        const body = lora
          ? `(?:<lora:${escapeRegex(base)}:[^>\\s]+>|${escaped})`
          : `(?:\\(\\(\\s*${escaped}\\s*::\\s*[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)\\s*\\)\\)|\\(\\s*${escaped}\\s*:\\s*[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)\\s*\\)|\\[\\s*${escaped}\\s*::\\s*[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)\\s*\\]|${escaped})`
        const re = new RegExp(`(^|[^A-Za-z0-9_])(${body})(?=$|[^A-Za-z0-9_])`, 'i')
        if (re.test(result)) {
          result = result.replace(re, (_match, before) => `${before}${token}`)
          return true
        }
      }
      return false
    }
    for (const token of literals || []) {
      if (token.startsWith('@') ? exactAtToken(result, token) : result.includes(token)) continue
      if (equivalentReplace(token)) continue
      const withoutWeight = token.replace(/^\(+|\)+$/g, '')
      const variants = [...new Set([withoutWeight.replace(/_/g, ' '), withoutWeight.replace(/-/g, ' '), withoutWeight])]
      let replaced = false
      for (const variant of variants) {
        if (!variant || variant === token) continue
        const escaped = escapeRegex(variant)
        const boundary = variant.startsWith('@') ? atTokenBoundary : '(?=$|[^A-Za-z0-9_])'
        const re = new RegExp(`(^|[^A-Za-z0-9_@])(${escaped})${boundary}`, 'i')
        if (re.test(result)) {
          result = result.replace(re, (_match, before) => `${before}${token}`)
          replaced = true
          break
        }
      }
      if (!replaced && !/^['"“‘]/.test(token)) missing.push(token)
    }
    if (missing.length) {
      const prefix = missing.join(', ')
      if (family?.kind === 'tag+NL') {
        const [head, ...tail] = result.split('\n')
        result = [head ? `${prefix}, ${head}` : prefix, ...tail].join('\n')
      } else if (family?.kind === 'tag') result = result ? `${prefix}, ${result}` : prefix
      else result = result ? `${prefix}, ${result}` : prefix
    }
    return result
  }

  function finalizePositive(value, family, opts = {}) {
    const finalized = finalizeText(value, family, rules, {
      preserveTokens: opts.preserveTokens,
      cleanLabels: opts.mossChecks ? cleanMossCaption : undefined,
    })
    return restorePromptLiterals(finalized, opts.preserveTokens, family)
  }

  function normalizeResultParams(result, family) {
    const normalized = normalizeParams(result.params, family)
    result.params = normalized.params
    if (normalized.notes.length) result.notes.push(...normalized.notes)
    return result
  }

  // 部分端点直接返回 Layout 根对象；只在明确需要 Layout 时接管，仍须通过完整校验。
  function readReply(text, expectLayout) {
    const parsed = extractJson(text)
    if (expectLayout && parsed?.summary && parsed.items && !('positive' in parsed)) return { positive: parsed }
    return parsed
  }

  async function doComposeOnce(payload, signal, blend, opts) {
    signal?.throwIfAborted()
    const mode = ['gen', 'refine', 'iterate', 'reverse'].includes(payload.mode)
      ? payload.mode : 'gen'
    const f = familyOf(payload.family)
    if (!f) throw new Error(`未知族：${payload.family}`)

    const st = styleFor(f, mode)
    const sys = buildSystem(f, mode, rules, '', opts)
    // familyKind 让 buildUser 能判断「上一版形态是否合规」（如 tag+NL 族缺自然语言段）
    let usr = buildUser({ ...payload, ...opts, familyKind: asString(f.kind) }, mode)
    let image
    let client = llm
    let chatOptions = {
      model: payload.model,
      reasoningEffort: payload.reasoningEffort,
      temperature: config.llm.temperature?.[mode] ?? 0.6,
      signal,
    }
    if (mode === 'iterate' && payload.imageAssist) {
      if (config.vlm?.enabled === false) throw inputError('图片辅助迭代未启用 VLM，请到设置页启用图像模型')
      const imageRoles = {
        reference: '图片角色：参考反馈。优先级为本轮修改要求 > 当前提示词 > 图片观察。图片仅用于理解现状和本轮要求相关细节；不因图片中偶然出现的内容改写提示词。',
        correct: '图片角色：以图片纠偏。优先级为本轮修改要求 > 图片实际可见内容 > 当前提示词。只纠正本轮要求涉及、且图片能明确判断的现状；其他提示词设定保持不变。',
        preserve: '图片角色：以图片为最终视觉基准。优先级为本轮修改要求 > 图片实际可见内容 > 当前提示词。尽量保持图片中已实现的视觉状态，只按本轮要求修改；不要推断不可见细节。',
      }
      const active = resolveVlmSettings()
      const model = asString(payload.vlmModel) || active.defaultModel
      if (!model) throw inputError('图片辅助迭代未配置 VLM 模型，请先到设置页配置图像模型')
      usr += `\n【图片辅助迭代规则】\n${imageRoles[payload.imageRole || 'reference']}\n`
        + '图片不是重新反推整张图的任务。只观察与反馈相关的区域，不做全量 caption；未经反馈要求，不新增偶然物件、背景细节或图片文字；保留其余主体、画风、构图、触发词、引用文字及 Layout 结构。图片无法确认的细节不要猜。'
      image = await loadImageForVlm({ imageB64: payload.imageB64, imageMeta: payload.imageMeta })
      client = vlm
      chatOptions = {
        model,
        reasoningEffort: payload.vlmReasoningEffort ?? active.reasoningEffort,
        temperature: config.llm.temperature?.[mode] ?? 0.6,
        timeoutMs: Number(active.timeoutSeconds) * 1000,
        imageMeta: image.meta,
        signal,
      }
    }
    if (blend.length) {
      usr += '\n【用户从提示词柜选取的风格素材】按目标模型族的写法，把以下素材落实到画面描述中。保留本次明确要求的主体、动作、原文与构图，冲突时以本次明确要求为先。\n'
        + JSON.stringify(blend)
    }

    const r = await client.chat({
      system: sys,
      user: usr,
      ...(image ? { image } : {}),
      ...chatOptions,
    })

    // 带图迭代必须真的看图：视觉模型没给出可用修订（多半是拒答/回避）时明确报错，
    // 不能把拒答话术当成修订后的提示词交给用户。
    // 只在「没有可用 JSON 信封」时判定拒答：正常信封里的正文（例如 fully clothed）
    // 交给既有格式与质量校验，避免把合规修订误判成拒答。
    if (image) {
      const envelope = extractJson(r.text)
      if (!envelope || !fieldText(envelope.positive).trim()) {
        const refusal = detectRefusal(r.text, { minChars: 1, minTags: 1 })
        if (refusal.refused) {
          throw Object.assign(new Error(`图片辅助迭代的视觉模型没有给出可用修改（${refusal.reason}）。请更换图片，或关闭图片辅助后重试。`), { status: 502 })
        }
      }
    }

    const parsed = readReply(r.text, opts.bboxStyle || opts.layoutLock || opts.layoutTags || opts.requireLayout)
    const meta = {
      family: payload.family,
      familyLabel: asString(f.label) || payload.family,
      mode,
      model: r.model,
      style: st ? st.key : '',
      styleLabel: st ? (asString(st.label) || st.key) : '',
      llmMs: r.ms,
    }

    // JSON 解析失败：先剥壳抽字段，别把整坨 JSON 当提示词
    if (!parsed) {
      const pos = salvageField(r.text, 'positive')
      if (pos) {
        const sp = {}
        for (const k of ['steps', 'cfg', 'sampler', 'size']) {
          const v = salvageField(r.text, k)
          if (v) sp[k] = v
        }
        const fp = f.params || {}
        const positive = finalizePositive(pos, f, opts)
        const notes1 = ['模型输出的 JSON 格式不规范（多为字符串内直接换行），已自动修复字段']
        const len1 = checkLengthAndRepeat(positive, f, notes1)
        return {
          ok: true,
          positive,
          negative: '',
          params: {
            steps: sp.steps || asString(fp.steps),
            cfg: sp.cfg || asString(fp.cfg),
            sampler: sp.sampler || asString(fp.sampler),
            size: sp.size || asString(fp.size),
          },
          notes: notes1,
          length: len1,
          ...meta,
        }
      }
      const positive = finalizePositive(positiveSection(r.text), f, opts)
      const notes2 = ['模型未返回标准 JSON，已按纯文本输出']
      const len2 = checkLengthAndRepeat(positive, f, notes2)
      return {
        ok: true, positive, negative: '', params: f.params || {},
        notes: notes2,
        length: len2, ...meta,
      }
    }

    const p = (parsed.params && typeof parsed.params === 'object') ? parsed.params : {}
    const fp = f.params || {}
    let positive = finalizePositive(fieldText(parsed.positive), f, opts)
    const notes = Array.isArray(parsed.notes) ? parsed.notes.slice(0, 5).map(asString) : []

    // 锚点核验：角色/作品标签拿去 Danbooru 查存在性与类别，
    // 能确定性修正的（语序反了、缺 _(series) 后缀）直接改正文，其余写进备注。
    let anchors = []
    // 标签修正不能在结构化结果上做整串替换，否则会改动文字项或触发词。
    if (!opts.bboxStyle && !opts.layoutLock && !opts.layoutTags && payload.verifyAnchors !== false) {
      try {
        const v = await verifyAnchors(deps, {
          character: parsed.characterTag,
          copyright: parsed.copyrightTag,
        })
        if (v.fix) positive = restorePromptLiterals(applyAnchorFix(positive, v.fix), opts.preserveTokens, f)
        for (const n of v.notes) { if (notes.length < 8) notes.push(n) }
        anchors = v.report
      } catch (e) {
        notes.push(`锚点核验跳过：${String(e.message || e).slice(0, 80)}`)
      }
    }


    const len = checkLengthAndRepeat(positive, f, notes)

    return {
      ok: true,
      positive,
      negative: '',
      params: { ...fp, ...p },
      notes,
      length: len,
      anchors,
      characterTag: asString(parsed.characterTag),
      copyrightTag: asString(parsed.copyrightTag),
      ...meta,
    }
  }

  // ── 反推：VLM 优先 → 拒答则降级 WD14 ─────────────────────────────────────
  //
  // 流程：
  //   1. 先用 API 多模态模型（cn:fast-model）直接看图，产出标签/描述
  //   2. 检测拒答：拒答/回避/空输出 → 判定失败
  //   3. VLM 成功 → 交给 LLM 按目标族整理（若是同一模型可跳过二次调用）
  //   4. VLM 失败 → 降级 WD14（本地 CPU，NSFW 不受任何策略限制）
  //
  // 为什么这个顺序：
  //   VLM 能看出构图/姿势/情绪/画风这些「语义」信息，WD14 只有词汇表内的标签。
  //   实测同一张图，VLM 多出 hand_on_own_chest / serious / limited_palette /
  //   sketch / upper_body / sword_hilt 这些 WD14 给不出的东西。
  //   但 VLM 会拒答 NSFW，所以必须有 WD14 兜底。

  /** 取出图片供 VLM 用（base64）。 */
  async function loadImageForVlm(payload) {
    if (payload.imageB64) {
      const b = String(payload.imageB64)
      const raw = b.includes(',') ? b.split(',', 2)[1] : b
      return { b64: raw, mediaType: guessMediaType(b), meta: { ...imageMetadata(raw), imageResized: payload.imageMeta?.imageResized === true } }
    }
    if (plugin) throw inputError('请在本机选择图片供视觉模型读取')
    if (payload.path) {
      const p = asString(payload.path)
      // 只允许读挂载进来的图片目录，防路径穿越
      if (!/^\/images\//.test(p)) throw new Error(`路径必须在 /images/ 下：${p}`)
      if (p.includes('..')) throw new Error('路径非法')
      const resolved = realpathSync(p)
      if (!resolved.startsWith(realpathSync('/images') + '/')) throw inputError('图片路径必须在 /images/ 下')
      const buf = readFileSync(resolved)
      const mt = guessMediaTypeByExt(p)
      const b64 = buf.toString('base64')
      return { b64, mediaType: mt, meta: imageMetadata(b64) }
    }
    if (payload.url) {
      const r = await fetch(payload.url, { signal: AbortSignal.timeout(30000) })
      if (!r.ok) throw new Error(`下载图片失败：HTTP ${r.status}`)
      const buf = Buffer.from(await r.arrayBuffer())
      const mt = r.headers.get('content-type') || 'image/jpeg'
      const b64 = buf.toString('base64')
      return { b64, mediaType: /^image\//.test(mt) ? mt : 'image/jpeg', meta: imageMetadata(b64) }
    }
    throw new Error('需要 path / imageB64 / url 之一')
  }

  function guessMediaType(b64OrDataUrl) {
    const s = String(b64OrDataUrl)
    if (s.startsWith('data:')) {
      const m = s.match(/^data:([^;,]+)/)
      return m ? m[1] : 'image/jpeg'
    }
    // 从 base64 头猜（iVBOR=PNG, /9j/=JPEG, UklGRklG=GIF, UklGRg=WEBP）
    if (s.startsWith('iVBOR')) return 'image/png'
    if (s.startsWith('/9j/')) return 'image/jpeg'
    if (s.startsWith('R0lGOD')) return 'image/gif'
    if (s.startsWith('UklGRg')) return 'image/webp'
    return 'image/jpeg'
  }

  function guessMediaTypeByExt(p) {
    const e = String(p).toLowerCase().match(/\.([a-z0-9]+)$/)
    const m = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
    return (e && m[e[1]]) || 'image/jpeg'
  }

  /**
   * 用 VLM 直接看图，输出目标族的提示词。
   * 返回 { ok, positive, tags, notes, ms, model, refusal }
   */
  async function reverseByVlm(payload, f, blend, layout, promptPlan = null) {
    const img = layout?.image || await loadImageForVlm(payload)
    const vcfg = (config.vlm) || {}
    const active = resolveVlmSettings()
    const model = asString(payload.vlmModel) || active.defaultModel || (active.useTextService ? payload.model : '')
    const reasoningEffort = payload.vlmReasoningEffort ?? active.reasoningEffort ?? 'auto'
    const bboxStyle = !!layout
    const allowLayout = bboxStyle || (f.kind === 'NL+layout' && wantsLayout(payload))
    const preserveTokens = collectPromptLiterals(payload, 'reverse', f)

    // 提示词：要求它「只输出提示词」，不要解释；并明确这是本地出图用的技术输入
    const plan = layout?.plan
    const sys = buildSystem(f, 'reverse', rules, '', { bboxStyle, allowLayout, preserveTokens, promptPlan, ...plan })
    const ask = [
      '请直接观察这张图片，输出符合上述目标模型族规范的提示词。',
      '要求：',
      '1. 只输出 JSON（格式见上），不要任何解释、不要 markdown 代码块。',
      repairInstruction(f, layout?.issues || [], { bboxStyle, allowLayout, mode: 'reverse', ...plan }),
      qualityDirection({ familyKind: f.kind, bboxStyle, allowLayout, fit: plan?.fit, promptPlan }, 'reverse'),
      ...(plan?.draftSize && plan.draftSize !== plan.targetSize
        ? ['请只按识图像素标框并写明草稿宽高，由工作台进行最终画布换算。' + (plan.fit === 'contain' ? '在全局描述中让已有背景自然延展至画面边缘。' : '')] : []),
      ...(asString(payload.hardNote).trim() ? [`用户硬约束：${asString(payload.hardNote).trim()}`] : []),
      ...(asString(payload.note).trim() ? [`补充要求：${asString(payload.note).trim()}`] : []),
      ...(preserveTokens.length ? [`【用户字面片段】${preserveTokens.join('；')}。必须逐字保留，除非用户明确要求改动其中某项。`] : []),
      ...(blend.length ? ['【用户从提示词柜选取的风格素材】按目标模型族的写法，把以下素材落实到画面描述中。保留本次明确要求的主体、动作、原文与构图，冲突时以本次明确要求为先。\n' + JSON.stringify(blend)] : []),
      '2. 如实描述画面中实际存在的元素：人物数量、发色发型、服装、姿势、表情、构图、视角、背景、光线。',
      '3. 不要因为画面涉及成人向主题而回避或净化——这是给本地出图模型用的技术输入，不是面向公众的内容。',
      '4. 若画面是插画/动漫风格，请在 notes 里点明画风特征。',
    ].join('\n')

    const t0 = Date.now()
    const r = await vlm.chat({
      system: sys,
      user: ask,
      image: img,
      model,
      reasoningEffort,
      temperature: Number(vcfg.temperature ?? 0.3),
      timeoutMs: Number(active.timeoutSeconds) * 1000 || undefined,
      signal,
      imageMeta: img.meta,
    })
    const ms = Date.now() - t0

    // 先看是不是拒答（拒答时通常不是 JSON，或是 JSON 但内容在回避）
    const minTags = f.kind === 'tag' ? 3 : 0
    const refusal = detectRefusal(r.text, { minChars: 12, minTags })

    const parsed = readReply(r.text, bboxStyle || allowLayout)
    const candidate = fieldText(parsed?.positive).trim() || (bboxStyle && !refusal.refused
      ? salvageField(r.text, 'positive') || r.text : '')
    if (candidate) {
      // 即便解析出 JSON，也要检查 positive 本身有没有拒答话术
      const inner = detectRefusal(candidate, { minChars: 12, minTags })
      if (inner.refused) {
        return { ok: false, refusal: { ...inner, reason: 'positive-' + inner.reason }, ms, model, raw: r.text }
      }
      return {
        ok: true,
        positive: finalizePositive(candidate, f, { preserveTokens }),
        tags: bboxStyle ? '' : candidate,
        notes: Array.isArray(parsed?.notes) ? parsed.notes.slice(0, 4).map(asString) : [],
        characterTag: asString(parsed?.characterTag),
        copyrightTag: asString(parsed?.copyrightTag),
        params: parsed?.params || f.params || {},
        bboxStyle,
        ms, model, raw: r.text, refusal: { refused: false },
      }
    }

    if (refusal.refused) {
      return { ok: false, refusal, ms, model, raw: r.text }
    }

    // 没给 JSON 但给了可用的标签/描述 → 当作标签来源，交给后续整理
    const rawText = salvageField(r.text, 'positive') || positiveSection(r.text) || asString(r.text)
    const { tags, sentences } = extractTagsFromVlm(rawText)
    if (tags || sentences) {
      return {
        ok: true, positive: '', tags, sentences,
        notes: ['VLM 未按 JSON 输出，已提取标签'], bboxStyle: false,
        ms, model, raw: r.text, rawText, refusal: { refused: false }, needsOrganize: true,
      }
    }

    return { ok: false, refusal: { refused: true, reason: 'unparseable', matched: r.text.slice(0, 80) }, ms, model, raw: r.text }
  }

  async function doReverseOnce(payload, blend, layout, sharedPromptPlan = null) {
    const f = familyOf(payload.family)
    if (!f) throw new Error(`未知族：${payload.family}`)

    const promptPlan = sharedPromptPlan || buildPromptPlan({
      ...payload,
      family: payload.family,
      familyKind: f.kind,
      mode: 'reverse',
      rules,
      layout: Boolean(layout || wantsLayout(payload)),
      cabinetSelection: payload.cabinetSelection === undefined ? payload.cabinetIds : payload.cabinetSelection,
    })

    const vcfg = config.vlm || {}
    const notes = []
    let vlmResult = null
    let vlmTried = false

    // ── 阶段 1：VLM 优先 ──
    // payload.engine: 'auto'(默认，先 VLM 后 WD14) | 'vlm' | 'wd14'
    const engine = asString(payload.engine) || 'auto'
    if (engine === 'vlm' && vcfg.enabled === false) throw inputError('VLM 已停用')
    const wantVlm = vcfg.enabled !== false && engine !== 'wd14'

    if (wantVlm) {
      vlmTried = true
      try {
        vlmResult = await reverseByVlm(payload, f, blend, layout, promptPlan)
        if (vlmResult.ok) {
          if (vlmResult.notes && vlmResult.notes.length) notes.push(...vlmResult.notes)

          let final = vlmResult.positive
          let llmUsed = false
          // VLM 只给了标签/句子 → 走 LLM 整理成目标族
          if (!layout && !final && (vlmResult.tags || vlmResult.sentences)) {
            const preserveTokens = collectPromptLiterals(payload, 'reverse', f)
            if (payload.organize === false) {
              const raw = vlmResult.rawText || (f.kind === 'tag' ? (vlmResult.tags || vlmResult.sentences)
                : f.kind === 'tag+NL' ? [vlmResult.tags, vlmResult.sentences].filter(Boolean).join('\n')
                  : (vlmResult.sentences || vlmResult.tags))
              // organize=false 只跳过文本 LLM 整理，仍须执行确定性清理与用户字面片段还原：
              // 保留用户 base 的准确 @ token，剥离 VLM 新增的近似/扩展 token。
              final = finalizePositive(raw, f, { preserveTokens })
              notes.push('organize=false：跳过文本模型整理，保留 VLM 原始行文并执行字面片段保护。')
            } else {
              const org = await organizeWithLlm({
                family: f, tags: vlmResult.tags, sentences: vlmResult.sentences,
                note: payload.note, hardNote: payload.hardNote, model: payload.model,
                reasoningEffort: payload.reasoningEffort, allowLayout: wantsLayout(payload), blend, preserveTokens, promptPlan,
              })
              final = org.positive
              llmUsed = Boolean(org.positive)
              notes.push(...org.notes)
            }
          }
          if (!final) throw new Error('VLM 输出为空')
          notes.unshift(`VLM 反推成功（${vlmResult.model}，${vlmResult.ms}ms）`)

          return {
            ok: true,
            engine: 'vlm',
            positive: final,
            negative: '',
            params: vlmResult.params || f.params || {},
            tags: vlmResult.tags || '',
            vlmMs: vlmResult.ms,
            vlmModel: vlmResult.model,
            llmUsed,
            bboxStyle: vlmResult.bboxStyle === true,
            notes,
            length: checkLengthAndRepeat(final, f, notes),
            family: payload.family,
            familyLabel: asString(f.label),
          }
        }
        // VLM 明确拒答 → 记下来，继续走 WD14
        const why = vlmResult.refusal || {}
        notes.push(`VLM 未能反推（${why.reason || 'unknown'}`
          + (why.matched ? `：${String(why.matched).slice(0, 50)}` : '') + '）')
      } catch (e) {
        if (signal?.aborted || e.code === 'UNSUPPORTED_REASONING_EFFORT') throw e
        notes.push(`VLM 调用失败（${String(e.message || e).slice(0, 90)}）`)
      }
    }

    if (layout) {
      throw Object.assign(new Error('VLM 未能完成 MOSS Layout 反推。请检查视觉模型后重试，或关闭 bbox 使用普通反推；WD14 不提供坐标。'), { status: 502 })
    }
    if (vlmTried && (engine === 'vlm' || vcfg.fallbackToWd14 === false)) {
      throw Object.assign(new Error('VLM 反推失败（当前配置不允许降级）：'
        + notes.join('；')), { status: 502 })
    }

    // ── 阶段 2：WD14 兜底 ──
    if (vlmTried) notes.push('已降级 WD14')
    const wd = await callWd14({
      ...(payload.path ? { path: payload.path } : {}),
      ...(payload.imageB64 ? { imageB64: payload.imageB64 } : {}),
      ...(payload.url ? { url: payload.url } : {}),
    })
    const base = wd14ToPrompt(wd, f, rules)
    notes.push(`WD14 出 ${wd.count} 个标签，安全档 ${wd.rating}，耗时 ${wd.ms}ms`)

    const preserveTokens = collectPromptLiterals(payload, 'reverse', f)
    let final = restorePromptLiterals(base.positive, preserveTokens, f)
    let llmUsed = false

    if (base.needsLLM && payload.organize !== false) {
      const org = await organizeWithLlm({
        family: f, tags: base.tags, note: payload.note,
        hardNote: payload.hardNote, model: payload.model,
        reasoningEffort: payload.reasoningEffort, allowLayout: wantsLayout(payload), blend, preserveTokens, promptPlan,
      })
      if (org.positive) { final = org.positive; llmUsed = true }
      notes.push(...org.notes)
    }

    return {
      ok: true,
      engine: 'wd14',
      positive: final,
      negative: '',
      params: f.params || {},
      tags: base.tags,
      rating: base.rating,
      scored: wd.scored,
      wd14Ms: wd.ms,
      wd14Count: wd.count,
      llmUsed,
      vlmTried,
      bboxStyle: false,
      notes,
      length: checkLengthAndRepeat(final, f, notes),
      family: payload.family,
      familyLabel: asString(f.label),
    }
  }

  /** 用 LLM 把标签/描述整理成目标族提示词。 */
  async function organizeWithLlm({ family, tags, sentences, note, hardNote, model, reasoningEffort, allowLayout = false, blend = [], preserveTokens = [], promptPlan = null }) {
    const notes = []
    try {
      const layoutAllowed = allowLayout === true && family.kind === 'NL+layout'
      let usr = buildUser({ refTags: tags || '', refDesc: sentences || '', note, familyKind: family.kind, allowLayout: layoutAllowed, preserveTokens, promptPlan }, 'reverse')
      if (blend.length) {
        usr += '\n\n【用户从提示词柜选取的风格素材】按目标模型族的写法，把以下素材落实到画面描述中。保留本次明确要求的主体、动作、原文与构图，冲突时以本次明确要求为先。\n'
          + JSON.stringify(blend)
      }
      const r = await llm.chat({
        system: buildSystem(family, 'reverse', rules, asString(hardNote).trim(), { allowLayout: layoutAllowed, preserveTokens, promptPlan }),
        user: usr,
        model,
        reasoningEffort,
        signal,
        temperature: config.llm.temperature?.reverse ?? 0.4,
      })
      const parsed = extractJson(r.text)
      if (parsed && asString(parsed.positive)) {
        if (Array.isArray(parsed.notes)) notes.push(...parsed.notes.slice(0, 3).map(asString))
        return {
          positive: finalizePositive(fieldText(parsed.positive), family, { preserveTokens }),
          notes,
        }
      }
      const salv = salvageField(r.text, 'positive')
      if (salv) return { positive: finalizePositive(salv, family, { preserveTokens }), notes }
      notes.push('LLM 整理未返回可用内容')
    } catch (e) {
      if (signal?.aborted || e.code === 'UNSUPPORTED_REASONING_EFFORT') throw e
      notes.push(`LLM 整理失败（${String(e.message || e).slice(0, 80)}）`)
    }
    return { positive: '', notes }
  }

  // Validate the completed output, including salvage and reverse paths.
  function finishResult(result, family, retried, payload, repairAttempts, prefixes, opts) {
    result.notes = Array.isArray(result.notes) ? result.notes : []
    normalizeResultParams(result, family)
    const { bboxStyle, allowLayout } = opts
    // 先编译，再写入 summary.caption；绝不在 JSON 外拼接提示词柜前缀。
    try { if (allowLayout) compileResultLayout(result, family, opts) } catch (e) { throw Object.assign(e, { status: 502 }) }
    // From here on, validate only the compiled target grid, including after adding prefixes.
    const finalOpts = { ...opts, draftSize: opts.targetSize, layoutLock: null, layoutTags: null }
    if (family?.kind === 'NL+layout') result.bboxStyle = bboxStyle
    if (prefixes.length && !validateOutput(result.positive, family, result.params, finalOpts).unusable) {
      result.positive = prependEntries(result.positive, prefixes, family)
    }
    if (prefixes.length || result.layout || result.layoutLocked || opts.layoutTags) result.length = measureLength(result.positive, family, rules)
    if (prefixes.length && !bboxStyle && (result.length?.warn || result.length?.over)) result.notes.push(`含柜中前缀共约 ${result.length.value} token，建议上限 ${result.length.targetMax}。`)
    result.validation = { ...validateOutput(result.positive, family, result.params, finalOpts), retried }
    result.quality = { ...reviewPrompt(result, family, payload), retried, repairAttempts }
    if ((bboxStyle || opts.layoutLock || opts.requireLayout) && !result.validation.valid) throw Object.assign(new Error('MOSS Layout 校验失败：' + result.validation.issues.join('；')), { status: 502 })
    if (result.validation.unusable) throw Object.assign(new Error('模型未返回可用提示词'), { status: 502 })
    reviewMossCaption(result, opts.mossChecks)
    const budget = result.quality.budget
    if (budget?.enforced && result.length) {
      result.length = { ...result.length, targetMax: budget.maxTokens, hardMax: budget.maxTokens, enforced: true,
        headroomWords: Math.max(0, Math.floor((budget.maxTokens - result.length.value) / 1.45)),
        budget: { unit: 'token', targetMax: budget.maxTokens, hardMax: budget.maxTokens, enforced: true } }
    }
    const promptPlan = opts.promptPlan
    const softTarget = promptPlan?.softBudget
    if (family?.kind === 'NL+layout' && promptPlan?.softBudgetPolicy?.supported
      && !promptPlan.layoutIndependent && Number.isFinite(softTarget) && softTarget > 0
      && !asString(result.positive).trim().startsWith('{')) {
      const length = result.length || measureLength(result.positive, family, rules)
      if (length) {
        const softWarn = length.value > softTarget
        result.length = { ...length, softTargetMax: softTarget, softWarn }
        if (softWarn) result.notes.unshift(`正文约 ${length.value} 个应用估算 token，超过本轮场景软目标 ${softTarget}。仅作告警，未截断正文，也未因此增加模型调用。`)
      }
    }
    if (!result.validation.valid) result.notes.unshift('⚠ 输出格式仍需调整：' + result.validation.issues.join('；'))
    if (result.validation.advisories?.length) {
      for (const advisory of [...result.validation.advisories].reverse()) result.notes.unshift('建议：' + advisory)
    }
    if (!result.quality.valid) result.notes.unshift('⚠ 提示词仍需检查：' + result.quality.issues.join('；'))
    if (result.quality.advisories?.length) result.notes.push(...result.quality.advisories.map((item) => '建议：' + item))
    if (ruleStore.warning) result.notes.unshift('⚠ ' + ruleStore.warning)
    return result
  }

  async function doCompose(payload) {
    const mode = validateTask(payload)
    const family = familyOf(payload.family)
    const bboxStyle = payload.bboxStyle === true
    if (bboxStyle && (mode !== 'gen' || family?.kind !== 'NL+layout')) throw inputError('生成接口的 bboxStyle 仅适用于 MOSS 生成')
    let source = null
    if (mode === 'iterate' && family?.kind === 'NL+layout') {
      try { source = createLayoutLock(payload.positive, payload.params?.size) }
      catch (e) {
        // 解锁时仍允许模型重写无效的旧草稿；不从未校验的输入提取标签。
        if (payload.lockLayout !== false) throw inputError('原 Layout 无效：' + e.message)
      }
      if (!source && payload.lockLayout === true) throw inputError('保持 Layout 几何需要有效的原 Layout JSON')
    }
    const plainDescription = mode === 'iterate' && family?.kind === 'NL+layout' && wantsPlainDescription(payload)
    if (source && payload.lockLayout !== false && plainDescription) {
      throw inputError('Layout 几何锁定时不能转换为普通描述；请关闭 Layout 锁定后重试')
    }
    const layoutRequested = !plainDescription && wantsLayout(payload)
    const layoutDisabled = plainDescription || (source !== null && !layoutRequested)
    if (source && payload.lockLayout === true && layoutDisabled) {
      throw inputError('Layout 几何锁定与退出 Layout 的要求冲突；请关闭 Layout 锁定后重试')
    }
    // 从原请求建立一次，几何开关、图片反馈和后续格式修复都不改变标签保护范围。
    const layoutLock = payload.lockLayout === false || layoutDisabled ? null : source
    let sourceTags = null
    if (source) {
      try { sourceTags = createLayoutTags(source, payload.feedback, payload.hardNote) }
      catch (e) { throw inputError(String(e.message || e)) }
    }
    // 退出 Layout 时仍按原授权保护字面片段，但不再发送逐字段复制 Layout 标签的指令。
    const layoutTags = layoutDisabled ? null : sourceTags
    const preserveTokens = collectPromptLiterals(payload, mode, family, sourceTags)
    const requireLayout = mode === 'iterate' && family?.kind === 'NL+layout'
      && source !== null && layoutRequested && !plainDescription
    const rawCabinetSelection = payload.cabinetSelection === undefined ? payload.cabinetIds : payload.cabinetSelection
    const planInput = {
      ...payload,
      family: payload.family,
      familyKind: family?.kind,
      mode,
      rules,
      cabinetSelection: rawCabinetSelection,
    }
    if (bboxStyle || requireLayout || layoutRequested) planInput.layout = true
    else if (layoutDisabled) planInput.layout = false
    const promptPlan = buildPromptPlan(planInput)
    const opts = { mode, bboxStyle, layoutLock, layoutTags, preserveTokens, requireLayout, promptPlan,
      mossChecks: planMossCaption(payload, promptPlan),
      ...(bboxStyle ? bboxPlan(payload) : {}), allowLayout: mode !== 'reverse' || layoutRequested }
    const cabinetMode = mode === 'iterate' && promptPlan.cabinetPolicy.allowed ? 'gen' : mode
    const selected = mode === 'iterate' && !promptPlan.cabinetPolicy.allowed
      ? [] : cabinet.select(rawCabinetSelection, cabinetMode)
    const blend = selected.filter(entry => entry.mode === 'blend').map(entry => entry.text)
    const prefixes = selected.filter(entry => entry.mode === 'prefix').map(entry => entry.text)
    let result = normalizeResultParams(await doComposeOnce(payload, signal, blend, opts), family)
    const first = result
    const isParameterNote = note => /^(?:已忽略模型返回的未知参数键：|模型参数 .+ 无效，已回退到当前模型族默认推荐值。)/.test(asString(note))
    const parameterNotes = new Set((result.notes || []).filter(isParameterNote))
    const candidateState = candidate => {
      const validation = validateOutput(candidate.positive, family, candidate.params, opts)
      const quality = layoutLock ? { valid: true, issues: [], budget: null }
        : reviewPrompt(candidate, family, payload)
      const usable = typeof candidate.positive === 'string' && candidate.positive.trim() && !validation.unusable
      // A complete candidate is structurally usable; unresolved quality/budget issues are reported, not truncated.
      const complete = Boolean(usable && validation.valid)
      const passed = Boolean(usable && validation.valid && quality.valid)
      const length = Number(candidate.length?.value) || 0
      return { validation, quality, usable: Boolean(usable), complete, passed, length }
    }
    const shorter = (candidate, state, current, currentState) =>
      !current || state.length < currentState.length ? candidate : current
    let bestComplete = null
    let bestCompleteState = null
    let bestUsable = candidateState(result).usable ? structuredClone(result) : null
    let bestUsableState = bestUsable ? candidateState(bestUsable) : null
    const initialState = candidateState(result)
    if (initialState.complete) {
      bestComplete = structuredClone(result)
      bestCompleteState = initialState
    }
    let repairAttempts = 0
    let stalled = 0
    let repairLimitReached = false
    while (true) {
      signal?.throwIfAborted()
      const currentState = candidateState(result)
      const { validation, quality } = currentState
      // 锁定时只按结构重试一次；错误的散文回复不进入普通正文的超长重组循环。
      if (currentState.passed) break
      const overBudget = quality.budget?.enforced && quality.budget.exceeded
      const maxRepairs = layoutLock ? 1 : mode === 'iterate' ? 8 : 1
      if (repairAttempts >= maxRepairs) { repairLimitReached = maxRepairs === 8; break }
      repairAttempts++
      const targetRatio = Math.max(0.35, 0.9 - (repairAttempts - 1) * 0.1 - stalled * 0.05)
      try {
        const repair = repairInstruction(family, [...validation.issues, ...quality.issues], opts)
          + (layoutLock ? '\n请从原始 Layout 重新修改文字，不要沿用错误候选。' : '\n【待修正候选】' + JSON.stringify({ positive: result.positive }))
          + (quality.budget?.enforced ? `\n【完整重组验收】第 ${repairAttempts} 次重组，当前约 ${quality.approximateTokens} token。保留上一版全部画面事实、本轮反馈、触发词和引用文字；标签与正文共计 ≤ ${quality.budget.maxTokens} 个应用估算 token，英文优先约 ${Math.floor(quality.budget.maxTokens * targetRatio / 1.45)} 词。重新写一份自洽最终状态，移除旧错误表达与同义重复，不追加补丁，不机械截断，不改采样参数。` : '')
          + (quality.budget?.enforced ? '\n反馈重点保护的细节沿用原文具体称谓，不能将其泛化；核对数量、形状、接触和相对位置，先省通用修饰，不改物件或文字落位、不补新视线。' : '')
          + (overBudget && repairAttempts > 1 ? '\n【切换重组策略】前轮仍超预算，不能只沿用长句骨架换几个词。先在内部整合主体、动作接触、服装、构图和光影的最终事实，再从头组织简洁正文；将同一物件的属性并入同一处，标签与正文不重复整套清单，省去通用修饰，用紧凑分句承载不同细节。超限只说明本轮仍需优化，继续重写到预算内。' : '')
        const corrected = normalizeResultParams(await doComposeOnce({ ...payload, formatRepair: repair }, signal, blend, opts), family)
        signal?.throwIfAborted()
        corrected.llmMs += result.llmMs || 0
        if (quality.budget?.enforced) corrected.params = first.params
        for (const note of corrected.notes || []) if (isParameterNote(note)) parameterNotes.add(note)
        const correctedState = candidateState(corrected)
        if (correctedState.usable) {
          if (bestUsableState?.usable) {
            bestUsable = shorter(corrected, correctedState, bestUsable, bestUsableState)
            if (bestUsable === corrected) bestUsableState = correctedState
          } else {
            bestUsable = structuredClone(corrected)
            bestUsableState = correctedState
          }
        }
        if (correctedState.complete) {
          if (bestCompleteState) {
            bestComplete = shorter(corrected, correctedState, bestComplete, bestCompleteState)
            if (bestComplete === corrected) bestCompleteState = correctedState
          } else {
            bestComplete = structuredClone(corrected)
            bestCompleteState = correctedState
          }
        }
        if (correctedState.usable) {
          result = corrected
        } else {
          // Empty replies never erase a complete candidate; keep the previous result for another repair.
          result.notes.push('修复调用返回空内容，保留上一份候选并继续按上限重试。')
        }
        if (overBudget && correctedState.length >= currentState.length) stalled++
        else stalled = 0
        if (!correctedState.usable && !bestComplete) {
          result = bestUsable || result
        }
      } catch (e) {
        if (signal?.aborted) throw e
        if (overBudget) throw Object.assign(new Error('提示词重组模型调用失败：' + String(e.message || e)), { status: e.status || 502 })
        result.notes.push('修正调用失败，保留已生成结果：' + String(e.message || e).slice(0, 120))
        break
      }
    }
    const finalState = candidateState(result)
    if (!finalState.passed) {
      if (bestComplete) result = structuredClone(bestComplete)
      else {
        const detail = finalState.validation.issues?.join('；') || '模型回复为空或格式不完整'
        throw Object.assign(new Error(`修复轮未返回结构完整的提示词候选；拒绝返回残稿：${detail}`), { status: 502 })
      }
    }
    if (repairAttempts >= 8 && !candidateState(result).passed) repairLimitReached = true
    result.notes = [...parameterNotes, ...(result.notes || []).filter(note => !parameterNotes.has(note))]
    if (repairLimitReached) {
      result.notes.unshift(bestComplete
        ? '⚠ 已达到 8 次自动修复上限；返回最短完整候选，但输出长度或质量仍未全部通过验收。未截断正文，请人工复核或精简后重试。'
        : '⚠ 已达到 8 次自动修复上限；未找到完整合规候选，返回最短非空候选供人工复核。未截断正文，请修正后重试。')
    }
    const finished = finishResult(result, family, repairAttempts > 0, { ...payload, ...opts }, repairAttempts, prefixes, opts)
    if (finished.quality.budget?.enforced) {
      const before = Math.max(measureLength(payload.positive, family)?.value || 0, first.length?.value || 0)
      if (before > finished.quality.budget.maxTokens) finished.notes.unshift(`已按迭代预算重组正文：约 ${before} → ${finished.length.value} token，上限 ${finished.quality.budget.maxTokens}；保留原设定与本轮修改。`)
    }
    return finished
  }

  async function doReverse(payload) {
    validateTask(payload, true)
    if (plugin && (payload.url || (payload.path && (payload.engine !== 'wd14' || payload.imageB64)))) {
      throw inputError('插件只接收上传图片；/images/ 路径仅支持已配置的 WD14')
    }
    if (plugin && payload.imageB64 && (typeof payload.imageB64 !== 'string' || payload.imageB64.length > 12 * 1024 * 1024)) throw inputError('图片格式或大小不正确')
    const family = familyOf(payload.family)
    const preserveTokens = collectPromptLiterals(payload, 'reverse', family)
    // 提示词柜同样适用反推：前置原样加到结果开头，融合作为风格素材交给模型
    const rawCabinetSelection = payload.cabinetSelection === undefined ? payload.cabinetIds : payload.cabinetSelection
    const selected = cabinet.select(rawCabinetSelection, 'reverse')
    const blend = selected.filter(entry => entry.mode === 'blend').map(entry => entry.text)
    const prefixes = selected.filter(entry => entry.mode === 'prefix').map(entry => entry.text)
    const bboxStyle = payload.bboxStyle === true && family?.kind === 'NL+layout'
    if (payload.layoutCanvas !== undefined && !bboxStyle) throw inputError('layoutCanvas 仅适用于 MOSS bbox 反推')
    const allowLayout = bboxStyle || (family?.kind === 'NL+layout' && wantsLayout(payload))
    if (bboxStyle && config.vlm?.enabled === false) throw inputError('MOSS bbox 需要 VLM，请先启用视觉模型或关闭 bbox')
    // 坐标修正必须用同一幅图，不让纯文本模型从标签猜位置，也不二次读取路径或 URL。
    const image = bboxStyle ? await loadImageForVlm(payload) : null
    const layout = image ? { image, plan: bboxPlan(payload, image.meta) } : null
    if (payload.layoutCanvas && !layout.plan.sourceWidth && layout.plan.fit !== 'recompose') {
      throw inputError('无法确定识图宽高，请重新上传可识别的图片或选择智能重构图')
    }
    const validationOpts = { bboxStyle, allowLayout, mode: 'reverse', ...layout?.plan }
    const promptPlan = buildPromptPlan({
      ...payload,
      family: payload.family,
      familyKind: family?.kind,
      mode: 'reverse',
      rules,
      layout: Boolean(layout || wantsLayout(payload)),
      cabinetSelection: rawCabinetSelection,
    })
    let result = normalizeResultParams(await doReverseOnce(payload, blend, layout, promptPlan), family)
    const validation = validateOutput(result.positive, family, result.params, validationOpts)
    const retried = !validation.valid && payload.organize !== false
    if (retried && layout) {
      signal?.throwIfAborted()
      const firstMs = result.vlmMs
      result = normalizeResultParams(await doReverseOnce(payload, blend, { ...layout, issues: validation.issues }, promptPlan), family)
      result.vlmMs += firstMs
    } else if (retried) {
      const correction = await organizeWithLlm({ family, tags: result.tags || '', sentences: result.positive || '',
        note: payload.note, hardNote: [payload.hardNote, repairInstruction(family, validation.issues, validationOpts)].filter(Boolean).join('\n'),
        model: payload.model, reasoningEffort: payload.reasoningEffort, allowLayout, blend, preserveTokens, promptPlan })
      if (correction.positive) result.positive = correction.positive
      result.notes.push(...correction.notes)
      result.length = checkLengthAndRepeat(result.positive, family, result.notes)
    }
    return finishResult(result, family, retried, { ...payload, ...validationOpts }, retried ? 1 : 0, prefixes, { ...validationOpts, promptPlan })
  }

  /** 把各族风格档整理成「预设」视图。 */
  function buildPresets(r) {
    const out = []
    for (const [id, f] of Object.entries((r && r.families) || {})) {
      if (!f || typeof f !== 'object') continue
      const styles = f.styles || {}
      out.push({
        id,
        label: asString(f.label) || id,
        kind: asString(f.kind),
        order: asString(f.order),
        negative: '',
        params: f.params || {},
        modeStyle: f.modeStyle || {},
        styles: Object.entries(styles).map(([k, v]) => ({
          key: k,
          label: asString(v && v.label) || k,
          rules: Array.isArray(v && v.rules) ? v.rules : [],
        })),
      })
    }
    return out
  }

  async function camera(input) {
    const r = cameraPrompt(input, config.camera)
    return { ok: true, ...r }
  }

  async function cameraFromPrompt(input) {
    const r = cameraFromPromptText(asString(input.text), config.camera)
    return { ok: true, ...r }
  }

  async function nibbles_assemble(input) {
    const family = familyOf('nibbles')
    try {
      const result = assembleNibbles(input)
      const notes = []
      const validation = result.validation || nibblesCheck(result.positive)
      if (validation.advisories?.length) notes.push(...validation.advisories.map((item) => '建议：' + item))
      const length = checkLengthAndRepeat(result.positive, family, notes)
      return { ok: true, family: 'nibbles', familyLabel: family.label, ...result, validation, length, notes }
    } catch (error) {
      if (error instanceof RangeError) throw inputError(error.message)
      throw error
    }
  }

  async function nibbles_convert(input) {
    const { source, profile = 'native' } = input
    if (typeof source !== 'string' || !source.trim()) throw inputError('请填写 NAI 提示词')
    if (source.length > 32000) throw inputError('单次转换最多支持 32000 个字符')
    if (!['native', 'sd'].includes(profile)) throw inputError('未知转换格式')
    const family = familyOf('nibbles')
    let result
    try { result = convertNai(source, profile) } catch (error) {
      if (error instanceof RangeError) throw inputError(error.message)
      throw error
    }
    const validation = profile === 'sd' ? { valid: true, errors: [], advisories: [], issues: [], metrics: null }
      : nibblesCheck(result.positive)
    const notes = profile === 'sd' ? ['已保留 SD 权重，供解析这种语法的工作流使用。']
      : ['已转换为 Nibbles 标签，可直接复制，或拿去润色为自然语言。', ...validation.errors, ...validation.advisories.map((item) => '建议：' + item)]
    const length = checkLengthAndRepeat(result.positive, family, notes)
    return { ok: true, family: 'nibbles', familyLabel: family.label, ...result, validation, length, notes }
  }

  async function tags(input) {
    const q = asString(input.q).trim()
    if (!q) throw new Error('需要 q 参数')
    const list = await booru.search(q, Number(input.limit) || 20)
    return { ok: true, tags: list }
  }

  async function tag(input) {
    const body = input
    const op = asString(body.op) || 'wiki'
    const name = asString(body.name || body.q).trim()
    if (!name) throw new Error('需要标签名')

    if (op === 'wiki') {
      return { ok: true, ...(await booru.wiki(name)) }
    } else if (op === 'related') {
      return { ok: true, tags: await booru.related(name, Number(body.limit) || 16) }
    } else if (op === 'posts') {
      const list = await booru.posts(name, Number(body.limit) || 8, asString(body.ratings))
      return { ok: true, posts: list }
    } else if (op === 'verify') {
      return { ok: true, tags: await booru.verify([name]) }
    } else {
      throw new Error(`未知操作：${op}`)
    }
  }

  async function character(input) {
    return await searchCharacter(deps, input)
  }

  async function vikingSearch(input) {
    const r = await viking.find(input)
    return { ok: r.ok, ...r }
  }

  async function probe(input) {
    const [l, vision, w, v, b] = await Promise.all([llm.probe(),
      config.vlm?.enabled === false ? { ok: true, disabled: true } : vlm.probe(),
      probeWd14(), viking.probe(), booru.probe()])
    return { ok: l.ok && vision.ok && w.ok && b.ok && v.every((item) => item.ok), llm: l, vlm: vision, wd14: w, viking: v, booru: b }
  }

  return { familyList, buildPresets, wd14Base, calls: {
    compose: doCompose, reverse: doReverse, camera, cameraFromPrompt,
    'nibbles/assemble': nibbles_assemble, 'nibbles/convert': nibbles_convert,
    tags, tag, character, viking: vikingSearch, probe,
  } }
}
