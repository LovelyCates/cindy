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

三个 workspace manifest 引入 @cindy/intranet-edition 后，由集成人更新并提交根 pnpm-lock.yaml。以更新后的锁文件制作 store，重放使用已冻结的锁。Electron 及其他经审核的生命周期步骤和 native rebuild 需要在无公网、已预热缓存的同一环境执行。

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
pnpm intranet:stage-plugins --plugins-dir D:/Review/cindy-intranet-plugins --include cindy-gitlab --include cindy-mermaid
~~~

第二条仅在额外插件也完成审核时使用。输出在 apps/desktop/resources/builtin-ghosts。根级 provisioning.json 供检查，official/provisioning.json 供现有 loader 读取。两者均只包含已选插件并标记 audience 为 all。SHA-256 清单覆盖相对路径及内容。比较清单与批准快照并纳入发行签名。Host 使用同一 Desktop 资源目录作为种子输入。不要在打包运行期间更换种子目录。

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
