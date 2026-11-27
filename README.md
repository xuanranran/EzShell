# Shell Workbench

面向 Windows 的本地优先 SSH 工作台。Electron 主进程管理 Windows PTY、SSH 和 SFTP，React 界面通过受限的 IPC 调用本地服务，终端使用 xterm.js 和 Nerd Font 字形回退。

## 当前功能

- SSH 连接分组与搜索，多标签会话，本地 PowerShell 终端
- 密码、SSH 私钥、SSH Agent 认证，SSH 主机密钥指纹固定，一层 SSH 跳板机
- SFTP 列表、目录浏览、上传和下载、创建目录、重命名、删除及小型 UTF-8 文本编辑
- 命令输入栏、快捷命令、命令历史、终端搜索和独立配色
- 绑定到本机回环地址的 SSH 端口转发，以及按需查看 Linux 主机指标
- 本地连接目录导入和 Workbench 工作区备份

本地功能在打开应用后即可使用。Windows 凭据通过 Electron 的系统密钥库加密，备份包含主机资料和命令资料，凭据需在目标设备重新设置。命令历史记录手动从工作台命令栏发送的内容。

## 从 FinalShell 迁移

在官方 FinalShell 内登录并完成云同步。打开 Shell Workbench 后，选择「云端迁移」或连接侧栏的导入按钮，选择 FinalShell 的安装目录或其 *conn* 目录。导入读取 SSH 主机及分组，再按连接信息合并。应用内可在导入后选择私钥文件或输入 SSH 密码。

FinalShell 的服务说明见 [官方云同步说明](https://www.hostbuf.com/t/1081.html)。直接登录 FinalShell 服务的集成需要验证服务端授权及兼容性。

## 开发与构建

需要 Node.js 24 和 npm。已配置 Windows x64 的 GitHub Actions 构建，执行类型检查和测试，再上传 NSIS 安装程序和便携版到该次运行的 Artifacts。

```powershell
npm ci
npm run start
npm run typecheck
npm test
npm run package:win
```

SFTP 文本保存及覆盖上传使用 OpenSSH 的原子重命名扩展。目录跟随使用终端的 OSC 7 工作目录通知。

终端字形来自 [Nerd Fonts Symbols Only v3.5.1](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1)，授权文本随字体一起提供。
