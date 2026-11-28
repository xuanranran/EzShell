# EzShell

适用于 Windows 和 macOS 的本地优先 SSH 工作台。支持本地终端、SSH、SFTP 和路由追踪。

## 下载

在 [GitHub Releases](https://github.com/xuanranran/EzShell/releases) 下载适合电脑的版本。

| 平台 | 文件 |
| --- | --- |
| Windows x64 或 ARM64 | `setup.exe` 安装版，`portable.exe` 便携版 |
| Intel 芯片 Mac | `macos-x64.dmg` |
| Apple 芯片 Mac | `macos-arm64.dmg` |

安装版的默认数据目录是 Windows 的 `%APPDATA%\EzShell`，以及 macOS 的 `~/Library/Application Support/EzShell`。Windows 便携版把工作区及设置保存到程序旁的 `EzShell Data`。加密凭据由系统密钥保护，换电脑后需要重新录入。macOS 需要 13 或更新版本。

### macOS 安装

首次安装时，打开从 GitHub Releases 下载的 DMG，把 EzShell 拖到「应用程序」。如果 macOS 拦截了临时签名的版本，可在「系统设置 → 隐私与安全性」选择「仍要打开」。也可以在终端运行以下命令来打开这次手动安装的副本。

```bash
xattr -dr com.apple.quarantine "/Applications/EzShell.app" && open "/Applications/EzShell.app"
```

### 检查更新

Windows 安装版和 macOS 版启动时检查 GitHub Releases，发现适用于当前平台和架构的稳定新版时，顶栏会显示「有新版本」。

- macOS 需先手动安装 v0.5.3 或更新版本。以后点击「有新版本」或「工作台设置 → 检查更新」，打开 Mac 更新器即可下载、验证、安装并重启。通过更新器完成升级无需再输入 `xattr`。
- Windows 安装版可打开发布页下载安装。Windows 便携版没有更新检查入口。

## 当前功能

- SSH 连接分组与搜索，多标签会话，本地 PowerShell、Bash 或 Zsh 终端
- 密码、SSH 私钥、SSH Agent 认证，SSH 主机密钥指纹固定，一层 SSH 跳板机
- SFTP 列表、目录浏览、上传和下载、创建目录、重命名、删除及小型 UTF-8 文本编辑
- 命令输入栏、快捷命令、命令历史、终端搜索和独立配色
- 绑定到本机回环地址的 SSH 端口转发，以及按需查看 Linux 主机指标
- 本地连接目录导入和 Workbench 工作区备份

本地功能在打开应用后即可使用。凭据通过 Electron 的系统密钥库加密。备份包含主机和命令资料。命令历史记录终端及命令栏提交的指令。

## 从 FinalShell 迁移

连接侧栏的「导入连接」会在常用目录检测 FinalShell 并显示可导入的 SSH 连接。也可以浏览到安装目录、*conn* 目录，或打开 Workbench JSON 备份。导入按主机、端口、用户名、分组和名称合并。

「FinalShell 云同步」使用用户名和账号密码登录，通过独立的同步密码在本机解密备份，合并 SSH 连接及分组、快捷命令和命令历史。同步只读取云端数据，不保存账号密码或同步密码。私钥、SSH 密码和代理凭据在 Workbench 中单独配置。客户端协议已通过 FinalShell 4.6.5 合成样本验证。 [官方云同步说明](https://www.hostbuf.com/t/1081.html)

## Termius 个人 Vault

点击顶栏的「Termius」登录，登录后从同一入口打开个人 Vault。需要验证时，在邮件或官方客户端批准 EzShell 设备。服务端确认没有密钥和现有加密记录时，可点「初始化个人 Vault」。个人 Vault 中的连接、软件 SSH 密钥及主机公钥可与本地工作区双向复制。新建连接和确认后的删除提交到当前云端账号。工作台在线时每 5 秒尝试读取远端增量。

EzShell 自带 Termius 登录和个人 Vault 加解密实现，Windows 和 macOS 均无需安装 Termius。会话由系统密钥加密保存。共享 Vault、硬件密钥和连接代理链暂未覆盖。已通过兼容性验证和模拟 Vault 读写。

## 终端与连接工具

- 设置可预览 ANSI 配色，包含内置方案以及自动检测到的本机 FinalShell 模板。Termius Dark 和 Light 来自公开的 iTerm2 Color Schemes 配色。 [配色来源](https://github.com/mbadolato/iTerm2-Color-Schemes/pull/915)
- 本地终端可选择系统上找到的 Shell。SSH 连接可使用服务器默认 Shell 或指定 Bash、Zsh、Fish、sh 或 ash。
- 会话标签栏左端的文件夹打开连接管理。SSH 左栏每秒刷新，点击进程表、网卡图与响应图分别打开进程、网络和路由。
- 诊断工具提供系统信息、网络监听端口和可排序的 Linux 进程列表。打开「路由」即从本机追踪当前 SSH 主机，显示 IP、往返延迟和探测丢包率。详细结果取决于系统可用的命令与权限。
- 密钥管理可导入本机私钥、生成 Ed25519 密钥和复制公钥。SSH 首跳可使用已保存的 SOCKS5 或 HTTP CONNECT 代理。
- 远程文本编辑器使用 CodeMirror 6，支持行号、语法高亮、搜索和 Ctrl+S 保存。
- SFTP 文件区提供目录树和详细属性列。右键可打开、复制路径、下载、上传、新建、改名、删除或修改权限。打包下载需要远端提供 `tar`。外部编辑器保存后可确认写回远端。
- 设置中的「快捷键」可修改终端操作。默认 Ctrl+Shift+C/V/F 复制、粘贴和查找，Alt+Enter 全屏，Alt+A 打开连接管理。中键和右键动作可以分别配置。

## 开发与构建

需要 Node.js 24 和 npm。GitHub Actions 编译四个平台目标并校验打包结果，推送与 `package.json` 一致的 `v` 标签后发布到 Releases。

正式发布使用仓库的 `SPARKLE_PRIVATE_KEY` 为两个 Mac 更新包添加 Ed25519 签名，并将对应的更新清单上传到 Releases。可另行配置 `MACOS_CSC_LINK`（Developer ID Application 证书及私钥的 Base64 P12）、`MACOS_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID`，为 DMG 添加 Apple 公证。未配置 Apple 凭据时使用临时签名。

```powershell
npm ci
npm run start
npm run typecheck
npm run package:win -- --x64
npm run package:win -- --arm64
npm run package:mac -- --x64
npm run package:mac -- --arm64
```

SFTP 文本保存及覆盖上传使用 OpenSSH 的原子重命名扩展。目录跟随使用终端的 OSC 7 工作目录通知。

终端字形来自 [Nerd Fonts Symbols Only v3.5.1](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1)，授权文本随字体一起提供。
