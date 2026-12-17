/**
 * 运行时设置 —— 把 LLM 的 baseURL / apiKey / 模型 从「启动时固定」变成「可配置」。
 *
 * 三层优先级（高 → 低）：
 *   1. 环境变量（LLM_BASE_URL / WORKBUDDY_API_KEY）—— 容器化部署时由编排注入
 *   2. 运行时设置文件（data/settings.json）—— 界面上改的
 *   3. config.json 里的 llm 段 —— 出厂默认
 *
 * 为什么密钥不写进 settings.json：
 *   settings.json 可能被挂载、被备份、被误提交。密钥单独放 secrets 目录，
 *   权限 600，且**永不回传前端**——前端只知道「有没有配」，不知道值是什么。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeBaseURL, resolveUserAgentMode, validateUserAgentMode, validateReasoningEffort,
  resolveTlsMode, validateTlsMode } from './llm.js'

const MASK = '••••••••'

function validateTimeoutSeconds(value) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 30 || n > 600) {
    throw Object.assign(new Error('VLM 超时时间必须是 30–600 秒的整数。'), { status: 400 })
  }
  return n
}

/** 读已落盘的值时只做净化：损坏的旧配置不能把整个设置页拖成 500。 */
function sanitizeTimeoutSeconds(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 30 && n <= 600 ? n : fallback
}

/**
 * @param {object} opts { dir, defaults, profile }  profile 可选 llm 或 vlm
 */
export function createSettings({ dir, defaults, profile = 'llm' }) {
  if (!['llm', 'vlm'].includes(profile)) throw new Error('未知模型服务配置')
  const settingsPath = join(dir, profile === 'vlm' ? 'vlm-settings.json' : 'settings.json')
  const secretPath = join(dir, profile === 'vlm' ? 'vlm-key.json' : 'llm-key.txt')   // 单独存密钥，权限 600

  const ensureDir = () => {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }

  /** 读设置文件（不存在则空对象）。 */
  function readSettings() {
    if (!existsSync(settingsPath)) return {}
    try {
      return JSON.parse(readFileSync(settingsPath, 'utf8'))
    } catch {
      return {}
    }
  }

  /** 原子写（先写临时文件再改名，避免写一半断电留下坏 JSON）。 */
  function writeAtomic(path, text, mode) {
    ensureDir()
    const tmp = `${path}.tmp${process.pid}`
    writeFileSync(tmp, text, 'utf8')
    if (mode) { try { chmodSync(tmp, mode) } catch { /* Windows 上可能不支持 */ } }
    renameSync(tmp, path)
  }

  function readSecret(baseURL) {
    if (!existsSync(secretPath)) return ''
    try {
      const text = readFileSync(secretPath, 'utf8').trim()
      if (profile === 'llm') return text
      const secret = JSON.parse(text)
      return secret.baseURL === normalizeBaseURL(baseURL) ? String(secret.apiKey || '') : ''
    } catch {
      return ''
    }
  }

  /**
   * 解析出生效的配置。
   * 注意 apiKey 的优先级：环境变量 > secret 文件，避免容器注入被界面误覆盖。
   */
  function resolve() {
    const s = readSettings()
    const d = defaults || {}
    const baseURLEnv = d.baseURLEnv || (profile === 'vlm' ? 'VLM_BASE_URL' : 'LLM_BASE_URL')
    const apiKeyEnv = d.apiKeyEnv || (profile === 'vlm' ? 'VLM_API_KEY' : 'WORKBUDDY_API_KEY')
    const envBase = process.env[baseURLEnv] || ''
    const envKey = process.env[apiKeyEnv] || ''

    const baseURL = String(envBase || s.baseURL || d.baseURL || '').replace(/\/+$/, '')
    const storedKey = readSecret(baseURL)
    const apiKey = envKey || storedKey
    const defaultModel = String(profile === 'vlm' ? (s.defaultModel ?? d.defaultModel ?? '') : (s.defaultModel || d.defaultModel || ''))
    // 模型清单：界面里存过就用存的，否则用 config.json 的
    const models = Array.isArray(s.models) && (profile === 'vlm' || s.models.length)
      ? s.models
      : (Array.isArray(d.models) ? d.models : [])

    return {
      baseURL,
      apiKey,
      apiKeyEnv,
      defaultModel,
      userAgentMode: resolveUserAgentMode(s.userAgentMode),
      models,
      timeoutSeconds: profile === 'vlm'
        ? sanitizeTimeoutSeconds(s.timeoutSeconds, Number(d.timeoutSeconds) || 180)
        : (Number(d.timeoutSeconds) || 180),
      temperature: d.temperature || {},
      // 内网网关常用自签证书；文本与图像两条链路各自持有该策略，默认都是严格校验。
      tlsMode: resolveTlsMode(s.tlsMode ?? d.tlsMode),
      ...(profile === 'vlm' ? {
        useTextService: s.useTextService ?? d.useTextService ?? !baseURL,
        reasoningEffort: s.reasoningEffort ?? d.reasoningEffort,
      } : {}),
      // 来源标记，便于界面提示「当前生效的是哪一层」
      source: {
        baseURL: envBase ? 'env' : (s.baseURL ? 'settings' : 'config'),
        apiKey: envKey ? 'env' : (storedKey ? 'settings' : 'none'),
        models: (Array.isArray(s.models) && (profile === 'vlm' || s.models.length)) ? 'settings' : 'config',
      },
    }
  }

  /**
   * 保存设置。只接受白名单字段，且密钥为空时表示「不修改」。
   *
   * @param {object} patch { baseURL, apiKey, defaultModel, models, userAgentMode }
   */
  function save(patch = {}) {
    const cur = readSettings()
    const next = { ...cur }

    if (profile === 'vlm') {
      if (patch.timeoutSeconds !== undefined) next.timeoutSeconds = validateTimeoutSeconds(patch.timeoutSeconds)
      if (patch.useTextService !== undefined) {
        if (typeof patch.useTextService !== 'boolean') throw Object.assign(new Error('请选择 VLM 服务连接方式'), { status: 400 })
        next.useTextService = patch.useTextService
      }
      if (patch.reasoningEffort !== undefined) next.reasoningEffort = validateReasoningEffort(patch.reasoningEffort)
    }
    if (patch.tlsMode !== undefined) next.tlsMode = validateTlsMode(patch.tlsMode)
    if (patch.userAgentMode !== undefined) next.userAgentMode = validateUserAgentMode(patch.userAgentMode)
    if (patch.baseURL !== undefined) {
      const v = normalizeBaseURL(patch.baseURL)
      if (v) next.baseURL = v
      else delete next.baseURL
    }
    if (patch.defaultModel !== undefined) {
      const v = String(patch.defaultModel || '').trim()
      if (v || profile === 'vlm') next.defaultModel = v
      else delete next.defaultModel
    }
    if (patch.models !== undefined) {
      const list = Array.isArray(patch.models) ? patch.models : []
      const clean = list
        .map((m) => {
          if (typeof m === 'string') return { id: m.trim() }
          if (m && typeof m === 'object' && m.id) {
            const out = { id: String(m.id).trim() }
            if (m.label) out.label = String(m.label)
            if (m.contextWindow) out.contextWindow = Number(m.contextWindow)
            if (m.maxTokens) out.maxTokens = Number(m.maxTokens)
            return out
          }
          return null
        })
        .filter((m) => m && m.id)
      if (clean.length || profile === 'vlm') next.models = clean
      else delete next.models
    }

    // 密钥：只有非空且不是掩码时才写
    if (patch.apiKey !== undefined) {
      const k = String(patch.apiKey || '').trim()
      if (k && k !== MASK) {
        // VLM 密钥与地址一起原子保存，配置写入失败时也不会把新密钥发给旧服务。
        const baseURL = profile === 'vlm'
          ? normalizeBaseURL(process.env[defaults?.baseURLEnv || 'VLM_BASE_URL'] || next.baseURL || defaults?.baseURL) : ''
        const secret = profile === 'vlm' ? JSON.stringify({ baseURL, apiKey: k }) : k
        writeAtomic(secretPath, secret, 0o600)
      } else if (k === '') {
        // 显式传空字符串 = 清除
        if (existsSync(secretPath)) writeAtomic(secretPath, '', 0o600)
      }
      // k === MASK 表示前端把掩码原样回传，忽略
    }

    writeAtomic(settingsPath, JSON.stringify(next, null, 2))
    return resolve()
  }

  /** 给前端的视图：密钥只给布尔与掩码，绝不给值。 */
  function publicView() {
    const r = resolve()
    return {
      baseURL: r.baseURL,
      defaultModel: r.defaultModel,
      userAgentMode: r.userAgentMode,
      models: r.models,
      tlsMode: r.tlsMode,
      ...(profile === 'vlm' ? { useTextService: r.useTextService, reasoningEffort: r.reasoningEffort || 'auto', timeoutSeconds: r.timeoutSeconds } : {}),
      hasApiKey: !!r.apiKey,
      apiKeyMask: r.apiKey ? MASK : '',
      source: r.source,
      // 提示优先级，避免用户以为界面改了却没生效
      note: '环境变量优先级高于界面设置；若 apiKey 来源为 env，界面里填的值不会覆盖它。',
    }
  }

  return { resolve, save, publicView, paths: { settingsPath, secretPath }, MASK }
}
