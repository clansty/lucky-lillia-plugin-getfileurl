import { Context, h, Schema, type Session } from '@luckylillia-dev/plugin-sdk'
import { findMediaElement, resolveMediaUrl } from './resolver.js'

export const name = 'getfileurl'
export const inject = ['bots', 'commands']

export interface Config {
  autoReplyPrivateFile: boolean
}

export const Config: Schema<Config> = Schema.object({
  autoReplyPrivateFile: Schema.boolean()
    .default(true)
    .description('私聊收到文件时自动回复直链'),
})

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isBlankText(el: h): boolean {
  return el.type === 'text' && !String(el.attrs?.content ?? '').trim()
}

function getCommandNames(ctx: Context): string[] {
  const info = ctx.commands.list().find(item => item.name === 'geturl')
  return info ? [info.name, ...info.aliases] : ['geturl']
}

/**
 * 严格校验 stripped.content 仅包含命令本身，避免 `bare: true` 时如 "geturl 怎么用" 或 "/geturl foo" 误触发。
 */
function hasTrailingContent(strippedContent: string, names: readonly string[]): boolean {
  const elements = h.parse(strippedContent)
  while (elements.length > 0 && isBlankText(elements[elements.length - 1])) {
    elements.pop()
  }
  if (elements.length !== 1 || elements[0].type !== 'text') {
    return true
  }
  const text = String(elements[0].attrs?.content ?? '').trim()
  return !names.some(cmdName => new RegExp(`^[^\\s]*${escapeRegExp(cmdName)}$`, 'i').test(text))
}

/**
 * QQ 群内回复他人消息时客户端会在 `<quote>` 后自动插入 `<at id="对方"/>`，
 * 宿主 Session.stripped 只剥离 `@机器人`，导致 CommandService.match() 看到首元素是 `at` 而跳过。
 * 仅在确实存在 `<quote>` 且随后紧跟 `<at>` 时兜底匹配，避免绕过宿主对普通消息的前缀配置。
 */
function matchesQuotedAtCommand(elements: readonly h[], names: readonly string[]): boolean {
  let i = 0
  while (i < elements.length && isBlankText(elements[i])) i++

  let sawQuote = false
  while (i < elements.length && elements[i].type === 'quote') {
    sawQuote = true
    i++
    while (i < elements.length && isBlankText(elements[i])) i++
  }
  if (!sawQuote) return false

  let sawAt = false
  while (i < elements.length && (elements[i].type === 'at' || isBlankText(elements[i]))) {
    if (elements[i].type === 'at') sawAt = true
    i++
  }
  if (!sawAt) return false

  const rest = elements.slice(i)
  while (rest.length > 0 && isBlankText(rest[rest.length - 1])) {
    rest.pop()
  }
  if (rest.length !== 1 || rest[0].type !== 'text') {
    return false
  }

  const text = String(rest[0].attrs?.content ?? '').trim().toLowerCase()
  return names.some(cmdName => {
    const lower = cmdName.toLowerCase()
    return text === lower || text === `/${lower}`
  })
}

async function checkCommandPermission(ctx: Context, session: Session): Promise<boolean> {
  const info = ctx.commands.list().find(item => item.name === 'geturl')
  const authority = info?.authority ?? 'everyone'
  if (authority === 'everyone' || ctx.commands.isOwner(session)) {
    return true
  }
  if (authority === 'owner' || !session.guildId || !session.userId) {
    return false
  }

  type Role = { id?: string; name?: string }
  const known: Role[] | undefined = session.event.member?.roles
  const roles: Role[] | undefined = known?.length
    ? known
    : await session.bot.getGuildMember?.(session.guildId, session.userId).then(
        member => member?.roles,
        () => undefined,
      )
  return !!roles?.some(role => ['owner', 'admin'].includes(role.name ?? role.id ?? ''))
}

async function extractQuotedElements(
  session: Session,
): Promise<{ ok: true; elements: h[] } | { ok: false; reason: string; error?: unknown }> {
  const quoteEl = session.elements.find(el => el.type === 'quote')
  const eventQuote = session.event.message?.quote

  // NTQQ 解码引用消息时已内联子元素，优先使用可避免一次额外 getMessage 请求。
  if (quoteEl?.children && quoteEl.children.length > 0) {
    return { ok: true, elements: quoteEl.children }
  }

  if (typeof eventQuote?.content === 'string' && eventQuote.content.length > 0) {
    return { ok: true, elements: h.parse(eventQuote.content) }
  }

  const quoteId = quoteEl?.attrs?.id ?? eventQuote?.id
  if (quoteId === undefined || quoteId === null || quoteId === '') {
    return { ok: false, reason: '请回复一个文件/图片/视频消息再发送 /geturl' }
  }

  if (!session.channelId || !session.bot.getMessage) {
    return { ok: false, reason: '当前平台不支持获取被回复消息' }
  }

  try {
    const replied = await session.bot.getMessage(session.channelId, String(quoteId))
    return { ok: true, elements: h.parse(typeof replied?.content === 'string' ? replied.content : '') }
  } catch (err) {
    return { ok: false, reason: `获取被回复消息失败：${errorMessage(err)}`, error: err }
  }
}

async function handleGetUrl(ctx: Context, session: Session): Promise<void> {
  const logger = ctx.logger('getfileurl')
  const quoted = await extractQuotedElements(session)
  if (!quoted.ok) {
    if (quoted.error !== undefined) {
      logger.error('获取被回复消息失败:', quoted.error)
    }
    await session.reply(h.text(quoted.reason))
    return
  }

  const media = findMediaElement(quoted.elements)
  if (!media) {
    await session.reply(h.text('被回复的消息里没有文件/图片/视频'))
    return
  }

  try {
    const url = await resolveMediaUrl(session.bot, media, session.guildId)
    if (!url) {
      await session.reply(h.text('没能取到直链 URL'))
      return
    }
    await session.reply(h.text(url))
  } catch (err) {
    logger.error('解析媒体直链失败:', err)
    await session.reply(h.text(`获取直链失败：${errorMessage(err)}`))
  }
}

async function handlePrivateFile(ctx: Context, session: Session, fileEl: h): Promise<void> {
  const logger = ctx.logger('getfileurl')
  try {
    const url = await resolveMediaUrl(session.bot, fileEl, undefined)
    if (!url) {
      logger.warn('私聊文件直链解析结果为空 (user=%s)', session.userId)
      return
    }
    await session.reply(h.text(url))
  } catch (err) {
    // 保持与原版一致：自动触发失败时仅记日志，避免向私聊刷报错消息。
    logger.error('处理私聊文件失败 (user=%s):', session.userId, err)
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.command('geturl', '获取被回复消息中文件/图片/视频的直链')
    .action(async ({ session, next }) => {
      if (hasTrailingContent(session.stripped.content, getCommandNames(ctx))) {
        return next()
      }
      // 自行调用 session.reply 而非返回文本，避免 CommandService 用普通 send 覆盖引用回复。
      await handleGetUrl(ctx, session)
    })

  ctx.on('bot/message', async (session, next) => {
    if (session.isDirect && config.autoReplyPrivateFile) {
      const fileEl = session.elements.find(el => el.type === 'file')
      if (fileEl) {
        await handlePrivateFile(ctx, session, fileEl)
        return
      }
    }

    if (matchesQuotedAtCommand(session.elements, getCommandNames(ctx))) {
      if (!await checkCommandPermission(ctx, session)) {
        await session.send(h.text('你没有权限使用这个指令。'))
        return
      }
      await handleGetUrl(ctx, session)
      return
    }

    return next()
  })
}
