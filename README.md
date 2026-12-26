# EzShell

EzShell 是适用于 Windows 和 macOS 的 SSH 客户端。它把连接管理、多标签终端、SFTP 文件传输和 Linux 主机监控放在同一个窗口，连接和设置保存在本机。可通过 GitHub 私密同步跨设备同步，也可使用 FinalShell 云同步或 Termius 个人 Vault。

## 下载

从 [最新版本](https://github.com/xuanranran/EzShell/releases/latest) 下载对应平台的安装包。

| 平台 | 安装包 |
| --- | --- |
| Windows x64 | `windows-x64-setup.exe` 安装版 · `windows-x64-portable.exe` 便携版 |
| Windows ARM64 | `windows-arm64-setup.exe` 安装版 · `windows-arm64-portable.exe` 便携版 |
| Intel 芯片 Mac | `macos-x64.dmg` |
| Apple 芯片 Mac | `macos-arm64.dmg` |

Windows 安装版运行 `setup.exe`，便携版直接运行 `portable.exe`。macOS 需要 13 或更新版本。打开 DMG 后，把 EzShell 拖到「应用程序」。

如果 macOS 首次打开时拦截了临时签名的版本，可在「系统设置 → 隐私与安全性」选择「仍要打开」，或在终端运行以下命令。

```bash
xattr -dr com.apple.quarantine "/Applications/EzShell.app" && open "/Applications/EzShell.app"
```

## 应用内更新

从 v0.5.5 起，Windows 安装版和 macOS 版启动时会检查正式版本。发现新版后会弹窗显示版本号和更新内容。点击「立即更新」即可下载、校验、安装并重启。也可以在「工作台设置 → 检查更新」手动检查。

- Windows v0.5.4 及更早的安装版需先从 Releases 手动安装一次新版本。Windows 便携版也从 Releases 下载新版。
- Windows 安装版在更新后重启时自动清理应用下载的安装包和安装程序缓存的副本。文件被占用时会短暂重试，仍无法删除的文件会在下次启动时再次清理。手动下载到其他目录的安装包会保留。
- Mac 通过 Sparkle 完成应用内更新。已安装 v0.5.3 或 v0.5.4 的用户可以用原来的「打开 Mac 更新器」升级。用 Sparkle 完成的更新无需重复输入 `xattr` 命令。

## 主要功能

- **连接管理与终端** · 连接分组、搜索、快速连接、多标签会话、命令输入栏、快捷命令和命令历史。本地终端可以选择系统上已有的 Shell。
- **SSH 与转发** · 支持密码、SSH 私钥、SSH Agent、主机公钥校验、单跳跳板机、SOCKS5 和 HTTP CONNECT 代理，以及绑定到本机回环地址的 SSH 端口转发。
- **SFTP 文件管理** · 目录树、上传下载、复制路径、创建、重命名、删除和权限编辑。可使用内置文本编辑器，也可以交给外部编辑器，保存后确认写回远端。打包下载需要远端安装 `tar`。
- **Linux 主机监控** · 查看 CPU、内存、磁盘、进程和网络连接。路由追踪显示每一跳的 IP、往返延迟和探测丢包率。
- **终端设置** · 支持 ANSI 配色、按键和鼠标动作配置。服务器 Shell 可以使用系统默认值，也可指定 Bash、Zsh、Fish、sh 或 ash。
- **外观与语言** · 工作台设置分为外观与语言、终端、交互操作、连接与安全、维护与备份五页。外观支持自动、浅色、深色，默认自动跟随系统；语言默认简体中文，可选择繁体中文、繁体中文（粤）、英语、日语、韩语、法语、德语、西班牙语和俄语。设置即时生效并在本机保存，主窗口、远程编辑器与原生菜单随设置更新；服务器输出和部分服务错误保留原文。

Windows 和 macOS 可直接把远程文件或文件夹拖到资源管理器或 Finder 的目标文件夹，一次最多选择 50 项。文件夹保留多层目录和空文件夹，符号链接按目标内容下载。放下后才开始下载文件内容，单击、选中和拖动悬停不会预先缓存；文件夹拖动时只枚举目录信息，超过 10000 项或 32 层时需分批下载。按住 Shift 拖动可在远程目录之间移动项目。

## 导入、同步与备份

顶栏「云同步」将 GitHub 总同步、Termius 和 FinalShell 放在同一个窗口，分别显示登入状态。

**GitHub 总同步** · 在「云同步」顶部点击 GitHub「登入」，授权码会自动复制，然后打开浏览器供粘贴授权，不需要手工创建个人 Token。登入前可勾选「登入后准备私有仓库」：仅检查并尝试创建专用仓库及处理授权，不上传或下载配置。缺少安装授权时打开 GitHub 安装页，返回 EzShell 后自动重新检查。安装时只选择 `ezshell-private-sync`。数据使用 AES-256-GCM 加密后保存到本人拥有的该私有仓库，公开仓库及他人的仓库不能用于同步。首次设置至少 12 个字符的同步密码，其他设备输入同一密码即可接入；可以由各设备的系统钥匙串记住解锁状态。

同步包含连接及原始 ID、目录、已保存的密码与 SSH 私钥、代理配置、Termius 登录会话、FinalShell 账号密码与同步密码及登入状态、快速连接、命令历史和受支持的界面设置。Windows 的本机凭据会在同步时转换为保险库密文，Mac 接收后使用自己的系统钥匙串重新保存；下载目录、本地 Shell 和外部编辑器路径各设备独立。Termius 服务若已撤销或过期该会话，仍需重新登录 Termius。

**默认使用手动同步。** 每次启动、登入和重新解锁后，自动同步均关闭；解锁只验证密码，不上传、下载或合并配置。先手动执行一次「立即同步」、上传覆盖或下载覆盖，确认本机数据后，才可主动开启当前会话的自动同步。启用后，本机修改延迟数秒上传，并每分钟检查其他设备更新。独立记录自动合并，删除记录保留版本标记；同一记录发生并发修改时需选择保留本机或云端版本。提交前使用 GitHub 文件 SHA 检查并发，冲突后重新读取合并。接收配置前保留本机的 `workspace.json.before-github-sync`，历史密文版本也保存在私有仓库的提交历史中。网络错误、同步冲突、云端版本回退、同步文件消失或大量配置删除时，后台同步暂停，保留本机数据并等待手动处理。同步密码不能通过 GitHub 登入找回。

工作区、Termius 会话和 FinalShell 账号通过同一个写入队列及恢复记录提交。账号文件写入失败时回滚；应用在写入中途退出时，下次启动会恢复未完成的提交，或确认已完整落盘的提交。恢复副本与恢复记录中的账号信息均保留系统密钥库加密形式。

需要以单端为准时，可展开「手动覆盖」，使用「上传覆盖」或「下载覆盖」；两项操作各自要求先勾选覆盖确认，未确认时按钮不可用。上传覆盖仍检查云端文件 SHA，若其他设备刚刚修改文件则停止并要求重新确认。下载覆盖前再次核对云端版本；若下载期间已发生更新，则停止覆盖并要求重新确认。覆盖前保留本机配置及受系统密钥库保护的账号恢复副本。

另外保留最近 5 份本机恢复快照，重复应用相同配置不会挤掉已有快照，可在「云同步 → 查看本机备份」打开目录。快照包含工作区和受系统密钥库保护的账号数据，用于当前设备恢复；跨设备迁移请使用 GitHub 加密同步。同步会校验记录 ID、密钥格式和可验证的公私钥匹配，并清理已删除设备遗留的快速连接引用。

同步保护按以下情况处理：

| 情况 | 处理方式 |
| --- | --- |
| 多设备修改不同记录 | 按记录版本合并，上传前检查云端文件 SHA |
| 同一记录同时修改 | 暂停同步，选择保留本机或云端版本 |
| 网络中断、上传结果未确认 | 保留本机配置，暂停后台操作，手动重试时先重新读取云端 |
| 云端文件消失或版本回退 | 停止同步，等待恢复文件或明确选择覆盖方向 |
| 设备列表清空，或至少 10 项且不少于一半的配置被删除，或整批历史记录被清空 | 停止普通合并，需要勾选确认后执行上传覆盖或下载覆盖 |
| 工作区或账号写入中断 | 回滚未完成的写入，下次启动依据恢复记录检查并恢复 |

**FinalShell** · 在连接管理器中选择导入，可检测本机配置，也可选择 FinalShell 的安装目录或 `conn` 目录。「云同步」中的 FinalShell 使用用户名、账号密码和同步密码登入，读取云端 SSH 连接、分组、快捷命令和命令历史。云端连接保存在与默认文件夹并列的独立「FinalShell」文件夹；显式从本机 FinalShell 导入的连接仍进入默认文件夹。账号信息由本机系统密钥库加密保存，支持退出登入，并包含在 GitHub 加密同步中。[FinalShell 云同步说明](https://www.hostbuf.com/t/1081.html)

**Termius** · 在「云同步」中点击 Termius「登入」。EzShell 可独立访问个人 Vault，按需在本地与云端之间复制连接和受支持的 SSH 密钥。需要设备验证时，按登录提示在邮件或官方客户端批准设备。登录会话由系统密钥加密保存。

**本地备份** · 在设置中选择「导出备份」可以把连接和命令资料保存为 JSON，也可在连接管理器中导入备份。已保存的 SSH 登录密码由操作系统的密钥库保护，换电脑后需要重新录入。

| 版本 | 默认数据目录 |
| --- | --- |
| Windows 安装版 | `%APPDATA%\EzShell` |
| Windows 便携版 | 可执行文件旁的 `EzShell Data` |
| macOS | `~/Library/Application Support/EzShell` |

## 开发

需要 Node.js 24 和 npm。

GitHub 一键登录需要维护者为项目注册一次专用 GitHub App：

```bash
npm run github:register
```

工具打开本机注册页，点击后到 GitHub 创建应用，回调时仅将公开 Client ID 和应用标识写入 `src/shared/github-app.ts`。生成的 Client Secret、Webhook Secret 和应用私钥不会保存到项目或客户端。模板在 `build/github-app-manifest.json`，`Contents: write` 用于同步，`Administration: write` 用于创建专用私有仓库；安装时只选择同步仓库，不授权其他项目。若仓库创建或安装权限不足，应用提供创建私有仓库和安装应用的入口，完成后重试。

注册完成后，在 GitHub 应用设置中启用 **Device Flow**。无自建授权服务器的桌面客户端不内置 Client Secret，不能用它刷新到期 Token；如需持久授权，可由维护者取消 **Expire user authorization tokens**。若保持 Token 到期设置，客户端会在 GitHub 授权过期后要求重新登录，本机配置与同步保险库均保留。之后将公开标识随源码构建，Windows 和 Mac 共用该专用应用。开发时也可在同步面板中填写自己的公开 Client ID 和应用标识。

打包 Windows 版还需要 .NET 8 SDK，用于构建原生文件拖放组件。安装包会携带该组件的运行环境。

```bash
npm ci
npm run start
npm run typecheck
```

在对应平台打包时使用 `npm run package:win` 或 `npm run package:mac`，可加 `-- --x64` 或 `-- --arm64` 指定架构。GitHub Actions 负责四种平台架构的构建和校验，版本标签与 `package.json` 一致时发布到 Releases。

发布流程使用 `SPARKLE_PRIVATE_KEY` 生成 Ed25519 签名，为 macOS 生成 Sparkle 更新清单，并为 Windows 安装包生成签名校验清单。可通过 `MACOS_CSC_LINK`、`MACOS_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID` 配置 macOS 签名和 Apple 公证。

终端图标字形使用 Nerd Fonts Symbols Only，字体授权随应用提供。[Nerd Fonts](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1)

终端的 Termius Dark 和 Termius Light 配色来自公开的 iTerm2 Color Schemes。[配色来源](https://github.com/mbadolato/iTerm2-Color-Schemes/pull/915)
