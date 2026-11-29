# EzShell

EzShell 是适用于 Windows 和 macOS 的 SSH 客户端。它把连接管理、多标签终端、SFTP 文件传输和 Linux 主机监控放在同一个窗口，连接和设置保存在本机。需要跨设备访问连接时，也可以使用 FinalShell 云同步或 Termius 个人 Vault。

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
- Mac 通过 Sparkle 完成应用内更新。已安装 v0.5.3 或 v0.5.4 的用户可以用原来的「打开 Mac 更新器」升级。用 Sparkle 完成的更新无需重复输入 `xattr` 命令。

## 主要功能

- **连接管理与终端** · 连接分组、搜索、快速连接、多标签会话、命令输入栏、快捷命令和命令历史。本地终端可以选择系统上已有的 Shell。
- **SSH 与转发** · 支持密码、SSH 私钥、SSH Agent、主机公钥校验、单跳跳板机、SOCKS5 和 HTTP CONNECT 代理，以及绑定到本机回环地址的 SSH 端口转发。
- **SFTP 文件管理** · 目录树、上传下载、复制路径、创建、重命名、删除和权限编辑。可使用内置文本编辑器，也可以交给外部编辑器，保存后确认写回远端。打包下载需要远端安装 `tar`。
- **Linux 主机监控** · 查看 CPU、内存、磁盘、进程和网络连接。路由追踪显示每一跳的 IP、往返延迟和探测丢包率。
- **终端设置** · 支持 ANSI 配色、按键和鼠标动作配置。服务器 Shell 可以使用系统默认值，也可指定 Bash、Zsh、Fish、sh 或 ash。

Windows 和 macOS 可直接把远程文件或文件夹拖到资源管理器或 Finder 的目标文件夹，一次最多选择 50 项。文件夹保留多层目录和空文件夹，符号链接按目标内容下载。放下后才开始下载文件内容，单击、选中和拖动悬停不会预先缓存；文件夹拖动时只枚举目录信息，超过 10000 项或 32 层时需分批下载。按住 Shift 拖动可在远程目录之间移动项目。

## 导入、同步与备份

**FinalShell** · 在连接管理器中选择导入，可检测本机配置，也可选择 FinalShell 的安装目录或 `conn` 目录。顶栏的「FinalShell 云同步」使用用户名和密码登录，通过同步密码在本机解密云端备份，读取 SSH 连接、分组、快捷命令和命令历史。[FinalShell 云同步说明](https://www.hostbuf.com/t/1081.html)

**Termius** · 点击顶栏「Termius」登录。EzShell 可独立访问个人 Vault，按需在本地与云端之间复制连接和受支持的 SSH 密钥。需要设备验证时，按登录提示在邮件或官方客户端批准设备。登录会话由系统密钥加密保存。

**本地备份** · 在设置中选择「导出备份」可以把连接和命令资料保存为 JSON，也可在连接管理器中导入备份。已保存的 SSH 登录密码由操作系统的密钥库保护，换电脑后需要重新录入。

| 版本 | 默认数据目录 |
| --- | --- |
| Windows 安装版 | `%APPDATA%\EzShell` |
| Windows 便携版 | 可执行文件旁的 `EzShell Data` |
| macOS | `~/Library/Application Support/EzShell` |

## 开发

需要 Node.js 24 和 npm。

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
