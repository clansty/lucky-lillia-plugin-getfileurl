import { internalOf, type Bot, type h } from '@luckylillia-dev/plugin-sdk'

export interface NTQQFileResult {
  retCode: number
  retMsg?: string
  url?: string
}

// 用本地最小接口描述 NTQQ 内部能力，避免强依赖 @luckylillia-dev/plugin-nt-protocol，保持插件跨平台零依赖。
export interface NTQQNativeFileCapable {
  files?: {
    getFileUrl?: (fileUuid: string, isGroup: boolean, receiverUid: string) => Promise<NTQQFileResult>
  }
  users?: {
    getUidByUin?: (uin: number, groupCode?: number) => Promise<string>
  }
  getGroupFileUrl?: (params: { group_id: string; file_id: string }) => Promise<{ url?: string }>
  getPrivateFileUrl?: (params: { file_id: string }) => Promise<{ url?: string }>
}

/**
 * 为文件直链补全 fname 参数。
 * NTQQ 群文件直链默认以 `/?fname=` 结尾，私聊直链则可能已包含完整文件名；
 * 统一使用 encodeURIComponent 保证空格编码为 %20 而非 +。
 */
export function ensureFname(url: string, name?: string): string {
  if (!name) return url

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }

  if (parsed.searchParams.get('fname')) {
    return url
  }

  const encoded = encodeURIComponent(name)
  if (url.endsWith('?fname=') || url.endsWith('&fname=')) {
    return `${url}${encoded}`
  }

  if (parsed.searchParams.has('fname')) {
    return url.replace(/([?&])fname=(?=&|$)/, `$1fname=${encoded}`)
  }

  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}fname=${encoded}`
}

/**
 * 仅扫描顶层元素查找首个媒体元素（file / img / video），避免误匹配 `<quote>` 内嵌元素。
 */
export function findMediaElement(elements: readonly h[]): h | undefined {
  for (const el of elements) {
    if (el.type === 'file' || el.type === 'img' || el.type === 'video') {
      return el
    }
  }
  return undefined
}

/**
 * 解析媒体元素的直链 URL。
 */
export async function resolveMediaUrl(bot: Bot, element: h, guildId?: string): Promise<string | null> {
  if (element.type === 'img' || element.type === 'video') {
    const src = element.attrs?.src
    return typeof src === 'string' && src.length > 0 ? src : null
  }

  if (element.type !== 'file') {
    return null
  }

  // QQ 官方机器人等平台会在 file.attrs.src 直接给出签名直链，原样返回以免破坏签名查询参数。
  const directSrc = element.attrs?.src
  if (typeof directSrc === 'string' && directSrc.length > 0) {
    return directSrc
  }

  const fileId = element.attrs?.id ? String(element.attrs.id) : ''
  if (!fileId) {
    return null
  }
  const fileName = element.attrs?.title ? String(element.attrs.title) : undefined

  const internal = internalOf(bot, 'ntqq') as NTQQNativeFileCapable | undefined
  if (!internal) {
    return null
  }

  const nativeGetFileUrl = internal.files?.getFileUrl
  if (typeof nativeGetFileUrl === 'function') {
    if (guildId) {
      const res = await nativeGetFileUrl(fileId, true, guildId)
      if (res.retCode !== 0) {
        throw new Error(res.retMsg || `retCode ${res.retCode}`)
      }
      return res.url ? ensureFname(res.url, fileName) : null
    }

    const selfUid = typeof internal.users?.getUidByUin === 'function'
      ? await internal.users.getUidByUin(Number(bot.selfId))
      : ''

    if (selfUid) {
      const res = await nativeGetFileUrl(fileId, false, selfUid)
      if (res.retCode !== 0) {
        throw new Error(res.retMsg || `retCode ${res.retCode}`)
      }
      return res.url ? ensureFname(res.url, fileName) : null
    }

    // 未拿到 selfUid 时回退到旧版兼容接口，若旧版也不存在则显式报错。
    if (typeof internal.getPrivateFileUrl === 'function') {
      const legacyRes = await internal.getPrivateFileUrl({ file_id: fileId })
      return legacyRes?.url ? ensureFname(String(legacyRes.url), fileName) : null
    }

    throw new Error('无法获取当前账号 UID')
  }

  // 兼容尚未暴露原生 files 分组的旧版 NTQQ 插件。
  if (guildId) {
    if (typeof internal.getGroupFileUrl !== 'function') return null
    const res = await internal.getGroupFileUrl({ group_id: guildId, file_id: fileId })
    return res?.url ? ensureFname(String(res.url), fileName) : null
  }

  if (typeof internal.getPrivateFileUrl !== 'function') return null
  const res = await internal.getPrivateFileUrl({ file_id: fileId })
  return res?.url ? ensureFname(String(res.url), fileName) : null
}
