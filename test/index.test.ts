import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from '@luckylillia-dev/plugin-sdk/testing'
import * as plugin from '../src/index.js'
import { ensureFname } from '../src/resolver.js'

let app: TestApp | undefined

afterEach(async () => {
  await app?.dispose()
  app = undefined
})

async function setup(config: Partial<plugin.Config> = {}) {
  app = await createTestApp()
  await app.ctx.use(plugin, {
    autoReplyPrivateFile: true,
    ...config,
  })
  return app
}

function createNativeInternal(overrides: Record<string, any> = {}) {
  return {
    files: {
      getFileUrl: vi.fn(async (fileUuid: string, isGroup: boolean, receiverUid: string) => ({
        retCode: 0,
        retMsg: '',
        url: isGroup
          ? `https://group.example/ftn_handler/${receiverUid}-${fileUuid}/?fname=`
          : `https://private.example/ftn_handler/${receiverUid}-${fileUuid}/?fname=already.bin`,
      })),
    },
    users: {
      getUidByUin: vi.fn(async (uin: number) => `u_self_${uin}`),
    },
    ...overrides,
  }
}

describe('ensureFname', () => {
  it('补全尾部空 fname 参数并将空格编码为 %20', () => {
    expect(ensureFname('https://example.com/ftn_handler/abc/?fname=', 'my report.pdf'))
      .toBe('https://example.com/ftn_handler/abc/?fname=my%20report.pdf')
    expect(ensureFname('https://example.com/dl?a=1&fname=', '中文 文件.zip'))
      .toBe('https://example.com/dl?a=1&fname=%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6.zip')
  })

  it('保留已有的非空 fname 参数，不重复拼接', () => {
    const url = 'https://example.com/ftn_handler/abc/?fname=existing.zip'
    expect(ensureFname(url, 'other.zip')).toBe(url)
  })

  it('URL 无 fname 参数时正确追加', () => {
    expect(ensureFname('https://example.com/file', 'a.txt'))
      .toBe('https://example.com/file?fname=a.txt')
    expect(ensureFname('https://example.com/file?token=xyz', 'a.txt'))
      .toBe('https://example.com/file?token=xyz&fname=a.txt')
  })

  it('URL 中间存在空 fname 参数时就地填充', () => {
    expect(ensureFname('https://example.com/file?fname=&token=xyz', 'a b.txt'))
      .toBe('https://example.com/file?fname=a%20b.txt&token=xyz')
  })

  it('未提供文件名时原样返回', () => {
    const url = 'https://example.com/file?fname='
    expect(ensureFname(url)).toBe(url)
    expect(ensureFname(url, '')).toBe(url)
  })
})

describe('私聊文件自动回复', () => {
  it('使用 NTQQ 原生接口解析私聊文件直链并回复', async () => {
    const testApp = await setup()
    const internal = createNativeInternal({
      files: {
        getFileUrl: vi.fn(async () => ({
          retCode: 0,
          retMsg: '',
          url: 'https://private.example/ftn_handler/abc/?fname=',
        })),
      },
    })
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })

    const sent = await bot.receive('<file id="f1" title="demo file.zip" size="123"/>', {
      userId: '20002',
    })

    expect(internal.users.getUidByUin).toHaveBeenCalledWith(10001)
    expect(internal.files.getFileUrl).toHaveBeenCalledWith('f1', false, 'u_self_10001')
    expect(sent).toEqual(['https://private.example/ftn_handler/abc/?fname=demo%20file.zip'])
  })

  it('兼容旧版 getPrivateFileUrl 接口', async () => {
    const testApp = await setup()
    const getPrivateFileUrl = vi.fn(async () => ({
      url: 'https://legacy.example/ftn_handler/abc/?fname=',
    }))
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: { getPrivateFileUrl },
    })

    const sent = await bot.receive('<file id="f2" title="legacy.txt"/>', { userId: '20002' })

    expect(getPrivateFileUrl).toHaveBeenCalledWith({ file_id: 'f2' })
    expect(sent).toEqual(['https://legacy.example/ftn_handler/abc/?fname=legacy.txt'])
  })

  it('平台直接提供 file.attrs.src 时原样返回不改写', async () => {
    const testApp = await setup()
    const bot = testApp.bot({ platform: 'qq', selfId: '999' })
    const directUrl = 'https://cdn.example.com/file.bin?sign=abcdef'

    const sent = await bot.receive(`<file src="${directUrl}" title="file.bin"/>`, { userId: 'u1' })
    expect(sent).toEqual([directUrl])
  })

  it('autoReplyPrivateFile 为 false 时不自动回复', async () => {
    const testApp = await setup({ autoReplyPrivateFile: false })
    const internal = createNativeInternal()
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })

    const sent = await bot.receive('<file id="f1" title="demo.zip"/>', { userId: '20002' })
    expect(sent).toEqual([])
    expect(internal.files.getFileUrl).not.toHaveBeenCalled()
  })

  it('私聊自动解析返回空或抛错时静默不回复错误消息', async () => {
    const testApp = await setup()
    const getFileUrl = vi.fn()
      .mockResolvedValueOnce({ retCode: 0, url: '' })
      .mockRejectedValueOnce(new Error('network down'))
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: createNativeInternal({ files: { getFileUrl } }) as any,
    })

    expect(await bot.receive('<file id="f-empty" title="a.txt"/>', { userId: '20002' })).toEqual([])
    expect(await bot.receive('<file id="f-err" title="b.txt"/>', { userId: '20002' })).toEqual([])
  })
})

describe('/geturl 指令', () => {
  it('群聊回复文件时使用内联 quote 元素并调用原生群文件接口', async () => {
    const testApp = await setup()
    const internal = createNativeInternal()
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })

    const sent = await bot.receive(
      '<quote id="m1"><file id="gf1" title="群 文件.7z"/></quote>/geturl',
      { guildId: '88888', userId: '20002' },
    )

    expect(internal.files.getFileUrl).toHaveBeenCalledWith('gf1', true, '88888')
    expect(sent).toEqual([
      'https://group.example/ftn_handler/88888-gf1/?fname=%E7%BE%A4%20%E6%96%87%E4%BB%B6.7z',
    ])
  })

  it('私聊回复文件时调用原生私聊文件接口且不重复拼接已有 fname', async () => {
    const testApp = await setup()
    const internal = createNativeInternal()
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })

    const sent = await bot.receive(
      '<quote id="m1"><file id="pf1" title="other.bin"/></quote>/geturl',
      { userId: '20002' },
    )

    expect(internal.files.getFileUrl).toHaveBeenCalledWith('pf1', false, 'u_self_10001')
    expect(sent).toEqual(['https://private.example/ftn_handler/u_self_10001-pf1/?fname=already.bin'])
  })

  it('回复图片和视频时直接返回 src', async () => {
    const testApp = await setup()
    const bot = testApp.bot({ platform: 'ntqq', selfId: '10001' })

    expect(await bot.receive('<quote id="m1"><img src="https://img.example/1.png"/></quote>/geturl'))
      .toEqual(['https://img.example/1.png'])
    expect(await bot.receive('<quote id="m2"><video src="https://vid.example/1.mp4"/></quote>/geturl'))
      .toEqual(['https://vid.example/1.mp4'])
  })

  it('quote 无内联子元素时调用 bot.getMessage 回查被回复消息', async () => {
    const testApp = await setup()
    const internal = createNativeInternal()
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })
    const getMessage = vi.fn(async () => ({
      id: 'm42',
      content: '<file id="remote-file" title="remote.pdf"/>',
    }))
    bot.getMessage = getMessage

    const sent = await bot.receive('<quote id="m42"/> /geturl', {
      guildId: '77777',
      userId: '20002',
    })

    expect(getMessage).toHaveBeenCalledWith('77777', 'm42')
    expect(internal.files.getFileUrl).toHaveBeenCalledWith('remote-file', true, '77777')
    expect(sent).toEqual(['https://group.example/ftn_handler/77777-remote-file/?fname=remote.pdf'])
  })

  it('兜底处理 QQ 群聊回复他人消息时自动插入的 @ 并遵守权限覆盖和自定义别名', async () => {
    const testApp = await setup()
    const internal = createNativeInternal()
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: internal as any,
    })

    testApp.commands.aliases = [{ owner: '', command: 'geturl', aliases: ['取直链'] }]

    const ok = await bot.receive(
      '<quote id="m1"><file id="f9" title="a.zip"/></quote><at id="30003"/> /geturl',
      { guildId: '88888', userId: '20002' },
    )
    expect(ok).toEqual(['https://group.example/ftn_handler/88888-f9/?fname=a.zip'])

    const aliasOk = await bot.receive(
      '<quote id="m1"><file id="f9" title="a.zip"/></quote><at id="30003"/> 取直链',
      { guildId: '88888', userId: '20002' },
    )
    expect(aliasOk).toEqual(['https://group.example/ftn_handler/88888-f9/?fname=a.zip'])

    testApp.commands.permissions = [{ owner: '', command: 'geturl', authority: 'owner' }]
    testApp.commands.owners = ['ntqq:99999']

    const denied = await bot.receive(
      '<quote id="m1"><file id="f9" title="a.zip"/></quote><at id="30003"/> /geturl',
      { guildId: '88888', userId: '20002' },
    )
    expect(denied).toEqual(['你没有权限使用这个指令。'])

    const ownerOk = await bot.receive(
      '<quote id="m1"><file id="f9" title="a.zip"/></quote><at id="30003"/> /geturl',
      { guildId: '88888', userId: '99999' },
    )
    expect(ownerOk).toEqual(['https://group.example/ftn_handler/88888-f9/?fname=a.zip'])
  })

  it('严格匹配命令名，带多余参数时不触发', async () => {
    const testApp = await setup()
    const bot = testApp.bot({ platform: 'ntqq', selfId: '10001' })

    expect(await bot.receive('/geturl extra')).toEqual([])
    expect(await bot.receive('geturl 怎么用')).toEqual([])
    expect(await bot.receive('/geturl geturl')).toEqual([])
  })

  it('覆盖未回复、无媒体、回查失败、retCode 异常与空结果等错误提示', async () => {
    const testApp = await setup()
    const getFileUrl = vi.fn()
      .mockResolvedValueOnce({ retCode: 1001, retMsg: 'file expired', url: '' })
      .mockResolvedValueOnce({ retCode: 0, retMsg: '', url: '' })
    const bot = testApp.bot({
      platform: 'ntqq',
      selfId: '10001',
      internal: createNativeInternal({ files: { getFileUrl } }) as any,
    })

    expect(await bot.receive('/geturl')).toEqual(['请回复一个文件/图片/视频消息再发送 /geturl'])
    expect(await bot.receive('<quote id="m1">纯文本</quote>/geturl'))
      .toEqual(['被回复的消息里没有文件/图片/视频'])

    bot.getMessage = vi.fn(async () => {
      throw new Error('msg not found')
    })
    expect(await bot.receive('<quote id="m2"/>/geturl'))
      .toEqual(['获取被回复消息失败：msg not found'])

    expect(await bot.receive('<quote id="m3"><file id="f-bad"/></quote>/geturl', { guildId: '123' }))
      .toEqual(['获取直链失败：file expired'])
    expect(await bot.receive('<quote id="m4"><file id="f-empty"/></quote>/geturl', { guildId: '123' }))
      .toEqual(['没能取到直链 URL'])
  })
})
