# Windows 内源打包与上游合流

本手册以原生 Windows x64 构建机和 PowerShell 为例。打包分两段。取件机经过企业代理访问批准的内部制品源，打包机从已核验快照离线重放。使用当前提交指定的 Node 和 pnpm 版本，同步准备 Visual Studio C++ Build Tools、Windows SDK、Rust MSVC 工具链、NSIS 及其依赖。构建输入保存来源、版本、架构和 SHA-256，制品签名由企业发行流程负责。

## 1. 准备离线物料

在企业取件机按复核通过的 Git 提交制作快照。配置受管代理、npm 镜像和 CA。按仓库 lockfile 收集 pnpm store，并预置 Electron Windows x64 分发 ZIP、对应 headers、Node headers、Node-API 原生编译依赖及 NSIS 工具缓存。剩余 Rust helper 需要 Cargo.lock 对应的 crates 和 Git 依赖，固定 CARGO_HOME 的 vendor/source replacement。生成快照时也预置 Windows x64 的 Android platform-tools，包含 adb.exe、AdbWinApi.dll、AdbWinUsbApi.dll。若构建 Host，另准备其 Playwright Chromium 和 Electron credential runtime。

|离线输入|放置路径|
|---|---|
|Claude Code|apps/claude-code-bin/win32-x64/claude.exe 与同目录 .version|
|Codex|apps/codex-package-bin/win32-x64/ 完整目录，含 bin/codex.exe、bin/codex-code-mode-host.exe、codex-path/rg.exe、codex-package.json 与 .version|
|Pi|apps/pi-bin/win32-x64/ 完整目录，含 pi.exe、发行清单及 .version|
|ripgrep|apps/ripgrep-bin/win32-x64/rg.exe 与同目录 .version|
|SQLite 向量扩展|apps/desktop/native/sqlite-vec/win32-x64/vec0.dll，必须是 LFS 实体|
|Android 文件工具|apps/android-platform-tools-bin/win32-x64/ 完整分发目录|

版本来自 tools/claude、tools/codex-package、tools/pi、tools/ripgrep 的 latest.json。保持完整目录与清单。打包前按已签物料清单核对每项摘要，例如使用 PowerShell 的 Get-FileHash -Algorithm SHA256。构建侧校验本地分发和 .version，缺件直接报错。企业取件流程负责从批准镜像补齐，打包阶段无需发行站点或 Git LFS 联网。

根 pnpm-lock.yaml 包含内源策略包和八个消费方的链接。以更新后的锁文件制作 store，重放使用已冻结的锁。Electron 及其他经审核的生命周期步骤和 native rebuild 需要在无公网、已预热缓存的同一环境执行。

~~~powershell
$env:CINDY_EDITION = 'intranet'
$env:CARGO_NET_OFFLINE = 'true'
$env:GIT_LFS_SKIP_SMUDGE = '1'
pnpm install --offline --frozen-lockfile --ignore-scripts
node scripts/ensure-agent-binaries.mjs --platform=win32-x64
node scripts/ensure-dev-runtime-assets.mjs
~~~

在受控 Windows 构建机验证预置 Electron 可执行体及 Forge 的 headers/cache 配置。若初始化或编译仍尝试联网，阻断并修复相应缓存，再从干净环境重放。首个 Windows 安装包依赖集成分支的 apps/desktop/src/intranet/index.ts 以及匹配的运行时接线。

## 2. 装配审核种子

默认从同级 cindy-official-plugins 取 dsh-acp 和 opencode-acp。也可传入只含审核后内容的目录。使用已关闭下载器、遥测和公网默认值的企业插件副本。目录缺包或含 LFS 指针时 staging 失败。官方基线可能缺少 opencode-acp，需由集成流程先纳入审核版本。

~~~powershell
pnpm intranet:stage-plugins --plugins-dir D:/Review/cindy-intranet-plugins
node scripts/intranet/verify-seeds.cjs apps/desktop/resources/builtin-ghosts
~~~

第二条按 scripts/intranet/approved-seeds.json 校验全部文件，Forge 也会在装配前强制校验。输出在 apps/desktop/resources/builtin-ghosts。根级 provisioning.json 供检查，official/provisioning.json 供现有 loader 读取。两者均只包含已选插件并标记 audience 为 all。SHA-256 清单覆盖相对路径及内容。比较清单与批准快照并纳入发行签名。Host 使用同一 Desktop 资源目录作为种子输入。不要在打包运行期间更换种子目录。

若从官方插件源码准备物料，在全新独立检出中使用提交 `1d7caa982524a19ed53a3e4249a2ff2ab1ce1350`，检出前设定 `core.autocrlf=false`。在插件仓执行 `git apply ../cindy/scripts/intranet/plugins.patch`，再运行上述两条命令。补丁仅包含发行文件。更新插件时应重新审核所有差异、复测并更新主仓的摘要清单。

### Windows 插件启动策略

Windows 桌面端对内置 DSH 和 OpenCode 使用构建时固定的入口和文件摘要，启动时校验。ProgramData 目录中的旧策略文件不再接管这两个引擎，也不会禁用本机版本选择。独立 Host 的部署机制保持原样。

在“设置 → 插件”打开 DeepSeek Harness 或内网 OpenCode ACP。选择“自动检测”或按来源和路径固定一份 CLI，也可用“选择其他程序”选择可信目录下的 dsh.cmd、dsh.exe、opencode.cmd、opencode.exe 或对应的 -cli.exe。每个引擎独立保存选择。完全退出再打开 Cindy 以重新加载引擎。若选中的程序被移走，需重新选择或切回自动检测。固定路径无法防止原路径上的版本被覆盖。如需同时保留多个版本，请将不同版本放在各自独立的目录。

自动检测在绝对 PATH、用户 npm、pnpm 和常用安装目录中查找 CLI，优先选择 exe，再检查注册的桌面安装目录。仅提供图形界面的 OpenCode.exe 不能作为 CLI。版本切换工具的暂存副本只供手动选择，清理该工具的暂存区会使对应路径失效。

在“设置 → 模型供应商 → 本机 OpenCode / DSH”也可选择程序版本。默认走本机 CLI，DSH 读取 DSH_HOME 下的 ACP 配置和凭据，桌面端专属配置不一定适用于 ACP。OpenCode 每次启动读取本机 opencode.json 或 opencode.jsonc 中的供应商、模型和启用范围，使用本机认证存储。不会复制全局指令、MCP 或用户插件到启动配置。同一账号下的不同 CLI 版本可能共用模型和认证。

选择 Cindy 内网模型时，可以使用宿主提供的回环代理。选择原生模型时，CLI 将任务上下文发往用户配置的服务，可能包含公网地址。生产环境应使用内网地址并独立约束终端出站。请勿将私有项目或密钥作为测试内容。

发行基线为官方仓库固定提交加内源补丁。DSH 市场包 0.3.4 的运行文件与固定基线相同，保留上游许可与声明。市场包 SHA-256 为 0e3941bc7d31468ccfe28bfb40a9f6f684d7333d3a82af4ef9fc3e2597340b51。内源 OpenCode 0.1.3 为独立实现，与社区同名 0.1.4 的发行内容和权限行为不同。两者共用插件 ID，更新时须核对来源与摘要。

以下策略文件仅涉及独立 Host 等受管部署。在主仓用 PowerShell 7 运行 `node scripts/intranet/plugin-policy-template.cjs | Set-Content -Encoding utf8NoBOM plugin-policy.json` 生成候选清单。管理员复核后，先为插件、外部 CLI 和后代进程落实系统出站策略，再将清单部署到仅管理员可写的 `C:\ProgramData\CindyIntranet`。受管模式下缺少清单时，受管 Host 拒绝启动 Node 插件。企业模型服务若使用私有 CA，在该目录放置 service-ca.pem，并在清单顶层设置 serviceCaSha256 为文件的小写十六进制 SHA-256。工具代理证书另由终端配置提供。受管 OpenCode 和 DSH 分别需要 opencode-acp.json、dsh-acp.json 与已核验的内源 CLI。

清单只检查登记的入口和文件。它依赖目录权限，不验证企业签名，也无法约束任意原生进程的网络行为。Windows 安装测试前必须验证管理员目录权限、插件进程树隔离、真实模型直连、PTY 和 CLI 内 npm/pip 的代理日志。当前仅 PTY 有工具代理恢复逻辑，CLI 派生命令仍需单独接入受管工具执行服务。

## 3. 生成并验收 Setup.exe

~~~powershell
pnpm intranet:gates --self-test
node --test scripts/intranet/check-intranet-gates.test.mjs
$baseline = (git rev-parse upstream/main).Trim()
pnpm intranet:gates --edition-verify . --base $baseline
pnpm intranet:package:win --version 1.2.3
~~~

把示例版本替换为企业本次发行版本。省略时读取 Desktop package.json，0.0.0 为版本无关的本地构建。内源构建禁止 major/minor/patch 自动基线查询和 vendor 在线升级。正式签名设置 CINDY_WIN_SIGN_CMD，按企业签名工器约定包含 {file}。仅在隔离内测允许无商业签名，先清掉当前会话的签名命令。

~~~powershell
Remove-Item Env:CINDY_WIN_SIGN_CMD -ErrorAction SilentlyContinue
pnpm intranet:package:win --version 1.2.3 --allow-unsigned
Get-ChildItem apps/desktop/release -Recurse -Filter '*-Setup.exe'
~~~

正式交付查看脚本打印的 Artifacts 路径和 build-info.json，保存安装包 SHA-256。检查 apps/desktop/out 下展开的 app 与安装后资源，确认没有独立 Tauri updater EXE、该 updater 的 app-local Runtime 或 windows-installation-version.ps1，且签名种子清单和 sqlite-vec 实体均存在。使用企业软件分发系统安装、升级和回滚。对签名包执行 Get-AuthenticodeSignature 并校验企业签发者，验证全新安装和原地升级。隔离测试模型、工具代理及控制面出站后再签发验收结论。

## 4. 部署机器策略

由管理员在首启前创建 %ProgramData%\CindyIntranet，并按集成版本的 schema 部署已签策略、信任根和内源服务清单。该目录由 Administrators 与 SYSTEM 控制，普通用户仅须具备运行所需的读取权限。企业取件 CA 和模型服务 CA 分开，策略中只引用受管文件，Key 留在凭据库。允许内网模型直连与批准的工具代理路由，控制面禁用企业代理。用实际打包进程和 Windows 防火墙/WFP 日志确认规则已加载、代理隔离和内网直连。确需覆盖时仅由受管 launcher 设置 CINDY_INTRANET_POLICY_DIR 为绝对路径。

## 5. 合流 upstream/main

在隔离的同步工作树执行。upstream 指向审核后的企业 Git 镜像。完整历史和 LFS 对象先在获准引入区准备，避免浅克隆合流时向外回源。

~~~powershell
$env:GIT_LFS_SKIP_SMUDGE = '1'
$env:GIT_NO_LAZY_FETCH = '1'
$baseline = (git rev-parse upstream/main).Trim()
git fetch upstream main
$incoming = (git rev-parse upstream/main).Trim()
node scripts/intranet/check-intranet-gates.mjs --self-test
git merge --no-ff --no-commit $incoming
git status --short
node scripts/intranet/check-intranet-gates.mjs --scan-repo . --base $baseline
node scripts/intranet/check-intranet-gates.mjs --edition-verify . --base $baseline
node --test scripts/intranet/check-intranet-gates.test.mjs
~~~

处理冲突后重新运行检查。使用受保护 CI 检出里的扫描脚本与基线，避免候选分支同时修改规则和验收输入。退出码 0 表示本项通过，1 表示有发现，2 表示输入或扫描错误。原始扫描保留公版已知暗雷记录，内源检查核验源码守卫和 Forge Windows updater 接线。网络扫描基于源码和基线差异，不涵盖全部动态调用、原生流量或包内可达性。对已知保留项需逐项查最终打包产物、Session 注册和实机请求，新增发现需复核。通过两渠道构建与内源 Windows 验收后再由集成人签署合并提交。

## 6. Windows 一键取件与打包

在 Windows x64 上安装 PowerShell 7、Git LFS、Visual Studio C++ Build Tools、Windows SDK，以及仓库指定的 Node、pnpm 和 Rust MSVC 工具链。主仓和审核后的插件仓默认放在同一父目录。相对的 `-PluginsDir` 始终以主仓根目录解析，也可传绝对路径。构建会生成种子、原生缓存与打包输出，请使用专用检出目录。

先在受控取件环境还原 LFS 对象。当前分支的 lockfile 已同步，脚本取件使用 `--frozen-lockfile`。若后续换版导致锁文件过期，先由集成方更新锁文件，再从更新后的同一版本取件。

~~~powershell
git lfs pull
./scripts/intranet/build-windows-intranet.ps1 -Mode Full -Version 0.0.0 -AllowUnsigned
~~~

`Full` 先按当前机器的企业代理、CA 和制品源配置安装依赖并预热二进制，再切换为内源模式打包。取件阶段会检查 sqlite-vec LFS 实体，并预热 Agent 二进制、Android platform-tools、Rust crates、Electron headers 和安装器工具。Electron headers 可通过 `ELECTRON_HEADERS_DIST_URL` 指定批准的镜像，NSIS 可使用 `ELECTRON_BUILDER_BINARIES_MIRROR`。本版仅预置 DSH 和 OpenCode。

跨机离线交付使用以下两个命令。先在取件机运行第一条，把同一提交的检出、已物化的依赖树、pnpm store、已验证二进制、插件种子源及 Electron、node-gyp、Cargo 和 electron-builder 缓存移入隔离构建机。保留依赖树和链接的目录布局，使用兼容的路径及同一工具链版本。仅拷贝 pnpm store 会缺少 Electron 可执行体等生命周期产物。然后在构建机运行第二条。FetchOnly 不要求插件目录可用。

~~~powershell
./scripts/intranet/build-windows-intranet.ps1 -Mode FetchOnly
./scripts/intranet/build-windows-intranet.ps1 -Mode OfflinePackage -Version 1.2.3 -PluginsDir 'D:/Review/cindy-intranet-plugins' -AllowUnsigned
~~~

`OfflinePackage` 使用冻结锁和缓存重放，关闭 pnpm 生命周期脚本，校验物料并运行内源门禁。联网边界由构建机的出站规则控制，`Full` 的环境变量切换本身不构成网络隔离。企业生产发行应在出站受限的构建机重放，设置受管的 `CINDY_WIN_SIGN_CMD`，并省略 `-AllowUnsigned`。`-AllowUnsigned` 仅供内测，打包时会显式关闭签名。省略 `-Version` 默认为 `0.0.0` 并输出到 `unversioned` 目录。

成功后从 `apps/desktop/release/intranet-artifact-manifest.json` 读取本次安装包的仓库相对路径、字节数及 SHA-256。安装包和可选的 `build-info.json` 位于 `apps/desktop/release/artifacts/global/<版本或 unversioned>/win32-x64/`。脚本同时核验展开目录的种子清单、sqlite-vec DLL 及 updater 禁入项。收到安装包后按清单复算 SHA-256，并按第 3 节做安装验收。

## 7. GitHub Actions 取件与打包

在 `LovelyCates/cindy` 启用 Actions。GitHub 要求工作流文件已存在于 fork 的默认分支，才会显示手动触发入口。打开 **Actions → Intranet Windows package → Run workflow**，选择 `intranet-dev`，保留 `run_windows_installer` 开启并填写版本。普通 `intranet-dev` push 只跑 Ubuntu 门禁和单测，push 的最新提交消息包含 `[build-win]` 时才启动 Windows 打包。手动关掉安装包选项只运行门禁。

`plugins_repo` 留空时使用上述固定的官方提交并自动应用主仓补丁。填写自有插件仓时跳过补丁，`plugins_ref` 默认 `intranet-dev`。仓库与引用须包含已审核的 `opencode-acp` 和 `dsh-acp`。需要固定本次种子输入时传审核过的提交 SHA。私有插件仓可配置只读的 Actions secret `INTRANET_PLUGINS_READ_TOKEN`。两个仓库检出到工作区下的并列目录，脚本内从主仓读 `../cindy-official-plugins`。

Windows 作业在通过 Ubuntu 门禁后于 `windows-2022` 运行。成功后在该次运行的 **Artifacts** 下载 `cindy-intranet-windows-x64-*`，其中包含本次已校验的 Setup.exe、摘要清单与可选构建信息。托管 runner 有联网取件能力，生成的是无商业签名的内测包。企业隔离重放与正式签发使用第 6 节流程。
