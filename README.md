# @clansty/lucky-lillia-plugin-getfileurl

获取 QQ 文件、图片、视频直链的 LuckyLilliaBot 插件。

## 功能

- **指令 `/geturl`**：回复一条包含文件、图片或视频的消息并发送 `/geturl`（默认也可不带 `/` 前缀），机器人会引用回复对应的直链 URL。
  - 仅在消息严格匹配命令本身时触发，带多余文字不会误触发。
  - 群聊回复他人消息时客户端自动插入的 `@` 不会影响命令触发。
- **私聊文件自动回复**：私聊收到文件时自动回复该文件的直链 URL（可通过配置关闭）。
- **平台兼容**：
  - NTQQ 下优先调用原生 `files.getFileUrl` 接口，并兼容旧版 `getGroupFileUrl` / `getPrivateFileUrl`。
  - 其他直接提供 `src` 的平台原样返回直链。

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `autoReplyPrivateFile` | `boolean` | `true` | 私聊收到文件时自动回复直链 |

## 本地开发与验证

需要 Node.js 22.15 或以上。

```sh
npm install
npm test
npm run build
```

启动 LuckyLilliaBot 时通过 `--plugin-dir` 指向本项目的上一级目录，再在 WebUI「插件 -> 本地安装」中扫描并启用即可：

```sh
npm run dev -- --plugin-dir /path/to/plugins --plugin-hmr
```
