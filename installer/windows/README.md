# Windows 本地网页版安装器

安装器、启动图标和托盘使用 Windows 自带的 PowerShell 5.1 / WinForms。原生 NSIS 启动器隐藏控制台，不依赖 VBScript、Electron、全局 npm 或另外安装 .NET。Windows x64 与 ARM64 的 Node 运行环境按本机架构选择；复用已有兼容 Node 时，也会实际执行 SQLite 功能探测。

## 构建接口

先准备 staging 目录：

```text
staging/
  app/                       # 根构建器提供的程序与 production dependencies
  install-manifest.json      # schemaVersion 1，runtime.platforms 与 payload.files
```

按顺序运行 NSIS（macOS 用 `-D` 参数，Windows 用 `/D` 参数）：

```text
makensis -DOUTPUT_FILE=/absolute/staging/MemoJournal.exe -DICON_FILE=/absolute/journal.ico installer/windows/launcher.nsi
makensis -DSTAGING_DIR=/absolute/staging -DOUTPUT_FILE=/absolute/MemoJournal-Windows.exe -DICON_FILE=/absolute/journal.ico installer/windows/installer.nsi
```

安装器只校验程序文件并检测/准备 Node，不检测、安装或登录 AI。新版文件先放进 staging，校验成功后退出同一用户的旧启动器（包括旧安装路径），再替换程序并保留回退副本直至替换完成。安装位置只接受空目录或本产品在 HKCU 登记的原安装目录，避免覆盖无关文件夹。

程序与数据分离：

```text
安装位置/
  MemoJournal.exe
  Uninstall.exe
  install-manifest.json
  app/
  launcher/{Launcher.ps1,LauncherCore.ps1,Runtime.ps1,Prepare.ps1,journal.ico}

%LOCALAPPDATA%/记忆手帐/
  data/       # memo.sqlite、备份、习惯素材
  config/     # 助手路径、已验证的 Node 绝对路径
  control/    # 服务身份、日志、PID
  runtime/    # 仅缺少兼容环境时下载的专用 Node
```

每次启动重新探测已缓存 Node，失效时重新寻找兼容环境。专用 Node 优先使用 manifest 中固定版本的官方地址；主源持续低速或超时后，切到 manifest 明确列出的同版本、同架构 HTTPS 备用源。所有源共用固定的官方 SHA-256，校验通过后才执行，不修改系统 Node。失败原因写入 `control/runtime-download.log`，下载失败不会替换已有程序。

关闭浏览器会保留后台；托盘提供打开手帐、打开数据目录和退出服务。按用户 SID 命名的互斥锁及事件负责重复点击和换安装目录时的唤醒/退出。每次打开浏览器都带新的 `?launch=GUID`；刷新保留同一个标记。端口优先复用身份相符的服务，被其他程序占用时选择空闲端口并持久化，绝不停止其他程序。

提醒使用 `claim/ack/release` 租约协议，一次只领取一条，领取后先持久化到 `control/notification-delivery.json`。只有 `BalloonTipShown` 事件确认 Windows 接受展示后才 ACK；这不代表用户已经看到。关闭或点击后再处理下一条，不用固定计时器覆盖前一条。没有系统显示确认或抛异常时释放并保留重试；重启可恢复未确认租约和已观察到的展示事件。菜单提供“发送测试通知”、可读提醒状态和 Windows 通知设置入口；测试走相同队列、不调用 AI。系统忙碌、全屏、演示或安静状态会暂停领取，应用通知开关和免打扰最终由 Windows 决定。

每次显示使用独立 `attemptId` 和新的 NotifyIcon 实例；取消、超时或完成时销毁旧实例并保留相同菜单和图标。事件必须同时来自当前实例、匹配当前尝试，才允许更新交付状态，避免迟到的 Shown/Closed 事件确认了下一条提醒。跨平台回归覆盖超过 12 秒的迟到 Shown、跨尝试 Closed 和实际 .NET 事件 sender 绑定；原生 Windows 消息及显示仍需真机验收。

卸载先退出后台，再删除程序、图标和安装登记；用户数据与专用运行环境保留。PS1 源文件采用 UTF-8 BOM，保证 Windows PowerShell 5.1 正确读取中文。

## Windows 验证

在 Windows PowerShell 5.1 运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\installer\windows\selftest.ps1 -PayloadDir .\output\installers\staging\app -ManifestPath .\output\installers\staging\install-manifest.json
```

可用 `-NodePath C:\path\to\node.exe` 指定已安装的兼容 Node。测试先用 PowerShell 官方 Parser 检查全部 PS1，再验证参数引用、中文路径、运行时兼容、payload 越界拒绝、无 AI 基础记录、重复启动、通知消费、退出与重新打开后的数据持久化。所有数据位于随机 TEMP 目录，AI 路径指向不存在的文件，不调用真实模型。测试成功后清理；失败保留临时证据。

测试内部支持 `MEMO_LAUNCHER_USER_DATA`（替代用户数据根）、`MEMO_LAUNCHER_PORT` 和 `MEMO_LAUNCHER_NO_BROWSER=1`，普通用户不需要设置。

macOS 构建主机能够编译 Windows PE 安装包，但不能代替 Windows 真机对向导、托盘、系统通知及安装/卸载的最终验收。

其他验证入口：

```powershell
# 官方 PowerShell 可跨平台运行：AST + 通知状态机
pwsh -NoProfile -File installer/windows/logic-selftest.ps1
# 真实本机 HTTP 协议，隔离数据与合成 OS 事件
pwsh -NoProfile -File installer/windows/protocol-selftest.ps1 -PayloadDir output/installers/staging/app -NodePath /absolute/path/to/node
# 仅干净 Windows CI / 独立测试账户：原生静默安装、图标启动、重复点击、升级和卸载
powershell.exe -NoProfile -ExecutionPolicy Bypass -File installer/windows/install-selftest.ps1 -InstallerPath C:\path\MemoJournal-Windows-1.1.2-Setup.exe
```

1.1.2 已在 macOS 上用官方 PowerShell 7.4.6 实际通过全部 PS1 的官方 AST、通知状态机及真实 HTTP 协议测试。纯逻辑测试覆盖未显示、异常、已展示但 ACK 丢失、进程重启、租约失效、免打扰和持久化失败；HTTP 测试连接隔离的真实后端，覆盖租约、身份校验、重启恢复及幂等 ACK。这些测试中的 OS 展示事件为合成事件，不能声称验证了原生 Windows 通知的实际显示。

`selftest.ps1` 内部调用 `logic-selftest.ps1`。Windows CI 另运行 `install-selftest.ps1`；该测试拒绝覆盖已有记忆手帐登记和快捷方式，验证真实 NSIS 静默安装、重装、启动、重复点击 token、退出、卸载与数据保留。当前 macOS 主机没有执行这项 Windows 原生测试。
