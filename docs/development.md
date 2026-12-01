# 开发与验证

用户使用说明见 [README](../README.md)。本页保留模型适配、数据分析口径、界面约定和验收入口。

## 暂缓处理的问题

- 2026-11-30：用户反馈定时提醒弹窗仍有问题，状态为**未修复、暂缓处理**。1.1.2 的现有测试通过记录不作为此问题已经解决的验收结论。具体复现条件和实际弹窗表现待后续确认；按用户要求，当前只记录，不继续排查或修改功能。

## 本地开发

需要 Node.js 22.16+，并通过 `node storage/runtime.js` 的 SQLite 功能检查。

```bash
npm install
npm start
```

`npm start` 在前台运行服务；`start.sh` / `start.bat` 则通过 `service-control.js` 管理后台服务。`npm run electron` 用于已有 Electron 桌面壳的开发和回归，不代表当前推荐分发一个独立窗口版本。

## Windows / Mac 安装器构建

新版安装器复用兼容的本机 Node；缺少时下载官方固定版本并核对 SHA-256。程序包包含前端、后端和匹配的生产依赖，不包含 Electron、用户记录、AI 登录配置或部署凭据。安装时不检查或安装 AI 助手，助手检测留在进入手帐之后。

当前正式发布为 [v2.0.1](https://github.com/AnselKocen/pls_collect_my_task/releases/tag/v2.0.1)，公开提供 Mac [ZIP](https://github.com/AnselKocen/pls_collect_my_task/releases/download/v2.0.1/MemoJournal-macOS-2.0.1-Installer.zip) 和 [DMG](https://github.com/AnselKocen/pls_collect_my_task/releases/download/v2.0.1/MemoJournal-macOS-2.0.1-Installer.dmg)。下述 1.1.x 为本地构建与内部验收记录；此前的公开版本为 v1.0.0。Windows 构建支持保留，仍待原生真机验收，本次 Release 未上传 Windows 安装器。提醒弹窗问题仍按上方记录暂缓处理。

2.0.1 修复下载后通过 Gatekeeper 允许打开，点击图标仍无响应的问题：macOS App Translocation 会改变运行路径，启动器现比较二进制与载荷清单的完整 SHA-256；同一构建继续启动，不再因临时路径不同而重新打开自身。旧构建仍跟随当前安装记录，跳转失败显示错误。隔离自测覆盖同构建转置、不同二进制/清单、无效目标；不移除下载隔离标记，也不修改系统安全设置。ZIP 与 DMG 共享此修复。

1.1.1 修复了 Finder 启动时漏检已安装应用内独立 Node 的问题；候选程序仍需通过版本、SQLite 功能探测，启动时也会重新检查。运行环境下载在官方连接超时或过慢时切换到 npmmirror 的同版本备用文件，所有来源共用官方固定 SHA-256，校验不通过不会执行。Mac 下载以应用层重试保留分段，避免 curl 内建重试截断进度；遇到不支持续传或 HTTP 416 时清理当前分段并从头尝试一次，完整校验缓存与用户记录不受影响。

1.1.2 将安装版检测改为每次点击图标打开时弹出，检测过程中也能点 ×，刷新同一页面不会重复弹出。Mac 安装器完成后解除关闭和退出限制；自动打开失败会保留安装成功状态，仍可完成退出。

1.1.4 修复“实际任务可用，但连接测试失败”的误报：Codex 的 MCP 禁用配置改用根表 inline TOML 与结构化线程配置，正确保留含连字符、点或引号的服务器名称；CodeBuddy 同时支持单对象和历史事件数组，从最后的 `result` 事件判断成功。错误文案只分析真实终态错误，不再把 UUID、用量或历史中的 401／429 当成认证或额度错误。测试仍只发送固定短消息，不附带便签、不改登录配置、不写入全局 Codex 设置。

安装版系统提醒通过领取、确认和释放接口交付，旧的读取接口不能取走队列。Mac 等待系统通知提交回调，Windows 等待托盘通知显示事件后才确认；失败保留并重试。一次性提醒会在重新运行后补发，每日提醒只补最近一次到期记录，避免唤醒后连续补发多天。Mac 菜单和 Windows 托盘都提供“发送测试通知”，通过相同的交付流程，不调用 AI。系统接收通知不等于用户已经看到，横幅和声音仍受系统通知权限与免打扰设置影响。

Mac 首次安装如果默认本机端口已被源码版或其他程序占用，会选用独立的空闲端口并保存到启动记录；后续启动、升级沿用已保存的端口。不会停止其他程序或复用它的数据目录。

运行环境下载错误记录在安装版用户目录的 `control/runtime-download.log`，包含公开下载地址、错误码与失败原因，不记录 AI 认证配置。Mac 原生自测覆盖失败续传、切源、33/416 恢复、坏分段、完整文件晚连接错误和失败日志；`python3 installer/macos/test_install.py INSTALLER.app --fresh-download --report REPORT.json` 使用全新临时目录验收真实下载、官方校验、解包和服务启动。

```bash
npm run prepare:installer-tools  # macOS 上准备 Windows 包所需的 NSIS 构建工具
npm run prepare:installers
npm run check:installers
npm run build:installer:mac
npm run build:installer:win
```

也可用 `npm run build:installers` 构建两个平台。macOS 产物需要在 Mac 上使用 Swift / Xcode Command Line Tools 构建；Windows 产物使用 NSIS，构建工具位置可通过 `MEMO_MAKENSIS` 指定。构建结果位于被 Git 忽略的 `output/installers/`，当前版本的文件名为：

- `MemoJournal-Windows-2.0.1-Setup.exe`：Windows 自行构建时的产物；同一个安装包支持 Windows x64 / ARM64，按主机架构选择运行环境，尚未公开发布。
- `MemoJournal-macOS-2.0.1-Installer.app` 与对应 `.zip` / `.dmg`：Intel / Apple Silicon 通用安装器。ZIP 与 DMG 包含同一个已校验的安装器；DMG 中双击安装器后选择安装位置。
- `SHA256SUMS.txt`：对应分发文件的校验值；公开 Release 的清单仅列出实际上传的 Mac ZIP / DMG。

2026-11-30：Mac v1.1.2 ZIP 安装器已获用户本机安装与打开验证通过。此记录仅确认安装和启动，不作为定时提醒弹窗问题已修复的结论。v1.1.3 在内部构建中增加与 ZIP 相同安装器的 DMG 分发格式；这些改动随 v2.0.0 正式发布。GitHub 已公开的 v1.0.0 DMG 属于历史 Electron 桌面版，需分别说明。

Mac 构建先在输出目录的隔离临时目录生成 `.app`、ZIP 和 DMG，完成签名、自测、载荷校验与 `hdiutil verify` 后才替换同版本产物，失败恢复旧产物。打包只包含明确的程序清单，DMG 源目录只含安装器。`SHA256SUMS.txt` 仅列出当前版本产物，避免混入旧版本。

安装版网页的界面冒烟测试使用准备好的真实 `staging/app/`、隔离临时数据库和显式缺失的 AI CLI，不读取真实记录、不调用模型：

```bash
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron test/browser-launcher-ui.js
```

截图与报告输出到 `output/installers/ui-evidence/`，覆盖 Mac / Windows 启动 token 自动弹出检测、检测未完成时可点 ×、无 AI 保存便签、问号手动打开检测，以及刷新不重复弹窗。可通过 `MEMO_INSTALLER_STAGE` 指定准备目录、`MEMO_INSTALLER_UI_EVIDENCE` 指定报告目录。

`installer/runtime-manifest.json` 固定官方下载地址与校验值。安装清单记录程序文件哈希；打包使用明确的文件清单，禁止对整个工作目录直接归档。安装器应在隔离目录验收环境复用、缺失时补下载、图标启动、重复打开、更新保留数据、失败回退及退出后台服务。生成安装包不等于已经签名、公证或发布；对外下载入口需在相应验证完成后更新。

Windows 上可运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File installer/windows/selftest.ps1 -PayloadDir output/installers/staging/app -ManifestPath output/installers/staging/install-manifest.json`，通过系统 PowerShell 的官方语法解析器检查脚本，并在临时目录检查运行环境、中文路径、基础记录、提醒和重启保留数据。仓库的 `Build and verify installers` 工作流会分别在 Windows、Mac 主机执行构建与隔离验收，不会自动发布。

`installer/windows/logic-selftest.ps1` 另外覆盖启动 URL、端口与身份、通知显示确认、超时释放、串行交付、丢失确认和进程退出后的恢复。`installer/windows/install-selftest.ps1 -InstallerPath SETUP.exe -EvidencePath REPORT.json` 仅供没有安装过手帐的 Windows 测试账户使用，实际执行静默安装、重复图标启动、重装及卸载，检查保留记录；CI 已配置此步骤。macOS 上运行官方 PowerShell 的协议与状态机检查，不能替代 Windows 原生界面和系统通知展示验收。

Mac 可用 `MEMO_MAC_SIGN_IDENTITY` 指定已配置的 Developer ID 签名身份；未设置时生成 ad-hoc 签名包。v2.0.1 发布包尚未完成 Apple Developer ID 签名与公证，首次打开可能需要在系统设置中允许运行，不能将代码签名完整性检查等同于 Gatekeeper 信任。安装器与启动器共用 `installer/icons/journal.icns` 和 `installer/windows/journal.ico`；图标来自现有 `public/favicon.svg`，可用 `scripts/render-installer-icon.js` 渲染后运行 `python3 scripts/build-installer-icons.py` 重新生成。

## 在线 Demo

在线体验：[记忆手帐 Demo](https://47.103.200.189/cat-sanctuary/demo/)。2026-11-30 已发布到既有项目的 `demo/` 子目录，沿用原服务器、项目密钥与 Nginx 配置；原猫咪小屋入口保留。部署与回退记录保存在已排除 Git 和发布包的 `.deploy/cat-sanctuary.json`。

Demo 复用正式主页的布局、交互和小猫状态控制。AI 回答使用模拟数据，不调用模型；欢迎页跳过 CLI 检测和连接测试，以 Demo 体验说明框替代，不生成伪造的本机检测结果。素材上传不执行正式版的文件解析。便签、标签、主题和打卡保存在浏览器独立演示数据中，不读取正式版记录。演示备份是 JSON，不能用于正式 SQLite 数据恢复。

Demo 说明绝对定位在摘要卡片四个配色圆圈右侧，与圆圈同一行，不占据布局空间；说明与链接沿用当前主题字体和配色。窄屏截断长说明，保留下载链接，底栏左侧标记「Demo 试用版」。正式版不显示 Demo 专属内容，保留本机检测；两版的问号及外圈均缩小到原尺寸的 81%。

```bash
npm run build:demo
npm run check:demo
npm run preview:demo
```

生成文件位于 `docs/demo/`；`docs/index.html` 是介绍入口。预览命令仅启动静态文件服务。修改 `public/` 后重新构建 Demo，并核对部署使用完整 `docs/` 还是仅 `docs/demo/`，保持入口相对路径正确。

## AI 适配与界面约定

Trae 的选择和运行入口已暂时关闭，底层适配代码保留。国内 Trae CLI 2.0 仅向企业旗舰版套餐客户开放，当前个人账号没有 CLI 使用权限；见[官方使用限制](https://docs.trae.cn/cli_about-trae-code-cli-2)和[企业套餐对照](https://docs.trae.cn/trae-enterprise_billing-overview-for-trae-enterprise?lang=zh)。关闭前的 19 个源文件与测试另存为 [Trae 适配备份](../backups/trae-cli-adapter-2026-11-23.zip)，不含凭证或日记数据。

旧设置若选中了 Trae，运行时优先回退到已安装的 Codex，其次 CodeBuddy，最后 Claude Code；原本选择这三种助手的设置保持不变。

选择自动保存，重启后继续使用；正在生成内容时暂时不能切换，成功或失败后恢复。手动生成、定时摘要和书籍习惯卡池都使用所选助手。

执行期间只显示当前步骤和等待时长，不显示「前往查看」。本周总结、标签建议、图谱、卡池及计划问答完成后，只在小猫的完成气泡中显示「前往查看」，定位本次结果；各功能弹窗不再重复提供这个按钮。每日摘要和查找便签的结果就在首页，不提供跳转按钮。查看卡池不会关闭小猫的完成气泡，气泡由用户点击 × 关闭；刷新或重新进入页面时，已完成任务的气泡仍不会自动恢复。定位只展开并滚动到结果，不添加整块高亮或程序焦点框。任务进行中仍可关闭页面内的弹窗继续做别的事，后台生成不受影响。统一的原始回答过程弹窗已移除；计划对话继续流式显示问题和选项。页面每两秒核对任务快照，切回页面时立即同步；流式连接中断、漏收或旧事件不会覆盖更新的状态。

Codex 整理调用使用单次 `medium` 推理强度，模型沿用用户的 Codex 配置；此参数只作用于手帐任务，不写入全局配置。Codex 通过 App Server 的文本增量事件接入。默认 OpenAI 配置下，手帐任务先只读检查有效配置和托管约束，再为单次进程选择 HTTP/SSE 传输，避开当前环境中默认连接反复超时的等待；模型和登录沿用 Codex 配置，不写入全局设置。自定义提供商、自定义 OpenAI 端点及被托管固定的提供商保持原配置。CC 和 CodeBuddy 使用 stream-json 部分消息；保留的 Trae 底层适配使用 ACP 回答增量事件，当前没有开放入口。后台仅记录助手实际返回的公开回答，不记录私有推理或工具载荷。完整结果通过校验后才保存，失败时保留已收到的回答及错误，便于排查。网络重试和长内容仍可能增加等待时间。最近一次 AI 任务记录保存在数据目录的 `latest-ai-task.json`，下一次任务覆盖，回答最多32段、512K字符，超限会标记截断；服务重启后仍可读取，未正常结束的旧任务会标记为中断。正式摘要、图谱和卡池按原规则保存，不受这份诊断记录覆盖影响。

助手适配器自动查找对应 CLI；历史 Electron 桌面壳还保留手动选择可执行文件的配置入口。已有 `claude-config.json` 路径配置仍可使用。登录完成后直接重试，无需重启。没有 CLI 也能启动并使用便签、搜索、抽卡和提醒等基础功能。

安装版每次通过启动器打开页面时携带新的 `?launch=` token，立即显示欢迎与 AI 助手检测弹窗，随时可以关闭。sessionStorage 记录本标签页已经显示过的 token，因此刷新同一页面不重复弹出；后端即使仍在运行，新一次启动入口也会显示并更新基础检测。源码直接打开页面时沿用每服务首次欢迎流程。标题左侧使用项目 favicon 猫头，右侧「查看详细指南」可打开独立的项目与功能介绍（含版本和 GitHub 源码链接），关闭指南后返回欢迎页并保留检测结果。底部主题色横条左侧的白色圆圈像素问号可随时重开欢迎页。

启动检测只执行 CLI 版本、帮助和受支持的认证状态命令，不发送模型提示词。检测结果区分未安装、明确未登录、已检测到登录状态、登录状态未确认；无法确认不会被当成不可用，也不会自动切换当前助手。状态检查不能保证账号额度、模型权限与网络一定正常。CodeBuddy 暂时只检查 CLI，认证状态显示未确认。

只有手动点击「测试连接」才发送固定简短消息，可能消耗少量模型额度；不附带便签，在独立临时目录执行，并禁用工具及自定义 MCP 等扩展。缺少安全测试能力的旧 CLI 会提示升级，不降级为不受限调用。测试与整理共用任务锁，结果不会覆盖摘要、图谱或任务历史。明确未安装或未登录的助手不显示测试按钮；配置完成后可「重新检测」。关闭弹窗即可先使用基础记录功能。

连接测试仅供参考，不影响直接使用 AI 功能。CLI 自身保存的登录和进程环境认证仍会沿用。各 CLI 版本对设置来源参数的解释不同；例如 CodeBuddy 2.186.0 将空的 `--setting-sources` 解释为默认来源。测试不把设置来源参数当成连接成功的依据，仍显式关闭工具、MCP 和 hooks。

引导与检测的界面回归可运行 `node test/onboarding-ui.js`（用 `MEMO_PLAYWRIGHT` 和 `MEMO_CHROME` 指定 Playwright / Chrome）。该检查只使用内存接口和合成记录，覆盖双弹窗顺序、服务重启、显式测试、失败重试、基础记录及窄屏布局，不调用真实 CLI 或模型。


## 摘要与图谱分析口径

图谱、标签整理和日周摘要覆盖选定范围的全部便签，不再只取前 100 或每标签前 20 条。长内容和大量便签会分批分析后合并；整项任务期间占用同一个 AI 任务锁，防止其他生成或恢复穿插。界面显示分析条数，图谱的便签来源和关系引用会经过校验，失败的结果不会作为空图保存。范围过大、无法在合并预算内完成时会明确报错，请缩小标签或日期范围后重试。

提示词集中在 `tasks/prompts.js`，保留原有的内容关联、标签讨论和跨标签发散任务，仅适配数据库查询结果、记录时间和原文来源。图谱节点可自由提炼概念，不要求一条便签对应一个节点；分析条数表示送入分析的便签数。手动和定时任务共用 `tasks/service.js`；日摘要保留昨天和今天两段，周总结覆盖本地自然周。本地日期按运行应用的电脑时区计算，并使用日历边界处理夏令时。数据库升级会自动建立毫秒时间索引，原始便签时间字段保持原样；旧版数据库备份仍可恢复。

旧图谱和旧摘要的原内容保留，并标识缺失的来源或旧日期口径；重新生成后才会使用完整覆盖和本地日期的新规则。


## 自动化与界面验证


```bash
npm test
```

测试使用系统临时目录，覆盖旧数据迁移、失败回滚、关联写入、逐记录更新、备份恢复、提醒和 HTTP 接口；不会迁移项目现有 `data/`。还覆盖空内容、空图拒绝保存、模型返回异常、任务锁释放、本地习惯日期及面向用户的提示文案。底层仍保留四种 CLI 适配器及协议测试；当前应用接口和 UI 只开放 `cc`、`codex`、`codebuddy`。AI 接口测试使用模拟 CLI，覆盖流式分发、SSE 断线重连、预览保留、运行中拒绝切换、定时任务、习惯卡池、失败解锁和设置持久化，不能替代真实模型的内容质量验收。接口测试需要允许监听本机临时端口。Node 22.16 的 `node:sqlite` 可能输出实验性接口提示，这不是数据库初始化失败。

愿望卡池的提示词及校验位于 `tasks/habit-wish.js`。接口测试还覆盖两轮引导、流式问题、回答传递、重复内容拒绝保存，以及连接中断后的幂等重试。桌面交互冒烟测试可运行 `./node_modules/.bin/electron test/habit-wish-ui-smoke.js`；如 Electron 内置 Node 不满足项目版本要求，用 `MEMO_TEST_NODE` 指定 Node 22.16+ 可执行文件。设置 `MEMO_UI_SCREENSHOT_DIR` 可保存桌面与窄屏截图。该测试使用隔离临时数据，验证四个选项、自由补充、对话收起与恢复、失败重试及卡池详情。

像素猫的动画、状态控制和实时任务同步检查也包含在 `npm test` 中。主界面联调可运行 `./node_modules/.bin/electron test/cc-cat-ui-smoke.js`，同样可用 `MEMO_TEST_NODE` 指定 Node 22.16+。该测试使用隔离数据库和模拟 CLI，验证思考、工作、查找、整理、成功、失败、连续任务、历史记录恢复、闲逛、窄屏气泡布局及减少动态效果设置，不调用真实 AI。报告和截图默认保存在系统临时目录，可用 `MEMO_CAT_UI_REPORT` 和 `MEMO_CAT_UI_SCREENSHOT` 指定路径。

主页面的空闲计时只累计没有播放动作的时间：首次等待5秒，之后每站等待22秒、每段走路8秒，轻动作每3秒、休闲动作每10秒触发。动作播放时等待、走路和动作间隔均暂停，完成后从原进度继续；行走中也可停下来做动作，因此实际往返时间会超过180秒。任务开始会立即取消空闲动作并接管；页面隐藏则冻结进度、丢弃当前空闲动作，返回后继续。新增动作与行走暂停的界面专项为 `node test/cc-cat-leisure-ui.js`，可用 `MEMO_PLAYWRIGHT`、`MEMO_CHROME` 指定运行依赖，用 `MEMO_CAT_LEISURE_EVIDENCE` 指定报告目录；该专项只使用合成数据。

小猫说话使用独立于动作的统一30秒节拍：第30、60秒邀请「喵嗷，去不去咪的家里玩？」，停留10秒，无关闭按钮，点击「前往」在新页面打开线上猫咪小屋并携带当前显示的主题；邀请显示期间换主题，链接立即同步，点击时也会重新读取。自定义主题通过URL片段携带六个配色值，跨站打开仍保持小猫和界面配色，小屋背景沿用最接近的预设场景。第90秒随机显示原有碎碎念，停留2.5秒，此后按同样顺序循环。任务气泡出现立即停止说话计时，完成或失败提示保留到关闭；点击提示的 × 后从第一个30秒重新计时。页面隐藏或小猫临时互动时跳过当次说话机会，不补发。对话专项为 `node test/cc-cat-dialogue-ui.js`，使用模拟数据和浏览器虚拟时钟，可通过 `MEMO_PLAYWRIGHT`、`MEMO_CHROME` 指定运行依赖。

小屋「猫咪的秘密基地」使用随主题切换的像素控件，副标题为「一屋子的喜欢，咪都给你。」。进入后自动闲逛，到达每个位置停留10秒再换下一处；位置下拉框只显示名称，配合左右箭头可随时选点，手动选点后照常继续闲逛。点击小猫只会随机播放思考、小困惑或开心挥爪，动作结束后继续原活动；点击互动和页面隐藏期间会暂停原活动与停留倒计时。底部仅居中显示闲逛状态，不显示动作说明；全页背景有随主题变色的缓慢漂浮像素爪印与小光点，不拦截操作，隐藏页面时暂停，减少动态效果时隐藏。小屋保留缩放、拖动、主题切换与保存图片，移除探索、清单、提示词、昼夜和暂停入口；系统的减少动态效果设置仍生效。小屋专项为 `node test/cat-sanctuary-ui.js`，使用模拟数据和浏览器虚拟时钟，可通过 `MEMO_PLAYWRIGHT`、`MEMO_CHROME` 指定运行依赖。

独立静态发布可运行 `node scripts/build-cat-sanctuary.js`（或 `npm run build:cat-sanctuary`），输出到 `output/cat-sanctuary-site/`。发布包仅包含小屋、24个主题和主页面同款猫头 favicon，不包含手帐后端、用户数据或部署密钥；`manifest.json` 记录每个文件的 SHA-256。独立版通过 `data-room-settings="local"` 在浏览器保存主题，不访问手帐 API；原手帐内的小屋仍沿用已有设置同步。可通过 `?theme=mintchoc` 等参数直达对应主题，并支持子路径托管。静态包专项为 `node test/cat-sanctuary-static-ui.js`。服务器、发布路径、项目密钥位置和回退信息记录在已排除 Git 与发布包的 `.deploy/cat-sanctuary.json` 中，后续同项目更新复用有效授权和专用密钥。

筛选栏与猫咪活动范围另有专项脚本 `node test/cat-filter-layout-ui.js`，需要可用的 Playwright 包和 Chrome。可用 `MEMO_PLAYWRIGHT` 指定 Playwright 模块路径、`MEMO_CHROME` 指定浏览器可执行文件；该专项使用合成数据，不属于 `npm test`。

真实助手需手动验证：运行 `node test/habit-wish-live-smoke.js`，默认调用真实 Codex，也可用 `MEMO_TEST_AGENT=cc` 或 `MEMO_TEST_AGENT=codebuddy` 选择已配置的助手。该测试会产生真实模型调用，使用虚构愿望和隔离临时数据库，验证两轮问题的增量显示、30张卡的生成保存、重复提交和抽卡；报告保存在系统临时目录，不改动现有卡池。

关闭 Trae 入口前的 45 项四适配器功能矩阵、界面截图、修复复验和受阻项目见[功能验收表](../test/acceptance-report.html)，原始证据在 `test/acceptance-evidence/`。该矩阵是历史测试快照；关闭后的入口和回退回归单独记录，历史结果不代表当前能调用 Trae。可用 `node test/render-acceptance-report.js` 从已有证据重新生成表格；使用 `MEMO_TEST_AGENT=codebuddy node test/acceptance-live.js` 可在隔离数据库中重跑真实 CLI 验收。CC 模拟结果单独标注，当前真实应用与 UI 验收仅面向开放的三种助手。


## 真实 Codex 流式与速度验证

真实 Codex 流式验证（只发送脚本中固定的虚构记录）：

```bash
node test/codex-live-smoke.js
npx electron test/codex-stream-ui-smoke.js
```

第一个检查文本增量与最终 JSON；第二个使用隔离数据库和浏览器，禁用任务快照轮询，要求完成前至少观察到三次可见文字增长，同时检查关闭重开、任务锁及最终保存。两者均不会读取项目中的真实便签。

Codex 速度对照（固定虚构数据，不更改全局配置）：

```bash
node test/codex-latency-benchmark.js /tmp/memo-codex-effort.json
MEMO_BENCH_TRANSPORT=http MEMO_BENCH_EFFORTS=medium node test/codex-latency-benchmark.js /tmp/memo-codex-http.json
```

默认按 low、medium、medium、low 依次测量首字时间、总耗时、断流重试和标签校验结果；HTTP 模式用于复现传输方案的改善。项目实际接入效果由上述真实 Codex UI 测试验证。
