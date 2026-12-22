# Windows 局域网分流与开机后台运行

本分支增加原生 Windows 运行和规则分流入口，不需要 Docker、WSL 或常驻终端。
系统级计划任务 `SOCKS Gateway` 以 SYSTEM 运行，在开机后、用户登录前启动；失败每分钟重试，最多 999 次。不修改系统代理或其他代理软件。

## 本机路径

- 程序：`D:\Apps\SOCKSGateway`（管理员维护；普通用户只读）。
- 数据：`D:\Projects\SOCKSGateway\data`（操作用户、SYSTEM、管理员可访问）。
- 管理页面：`http://127.0.0.1:8080`，只在这台电脑打开。
- 初始管理员密码：数据目录的 `secrets\admin_password`，自行本机打开查看，登录后可在系统页修改。不要发送密钥或密码文件。
- 自定义规则：数据目录的 `routing-rules.yaml`。
- 日志：数据目录的 `logs`，保存当前和上次启动日志。

## 首次配置

1. 在“节点”导入节点或订阅。
2. 在“账号”创建 SOCKS 账号。建议只给局域网账号绑定 `10001`，另建本机出口账号绑定 `10003` 和 `10006`；后两者仍需要账号才能启用。
3. 配置并启用 `10003` 的固定链路（一跳/两跳及候选节点），用于普通海外访问。
4. 配置并启用 `10006` 的固定链路，用于海外 AI 服务；建议手动固定到健康节点，避免会话中自动切换出口。
5. 编辑 `10001`，选择“规则分流”，选择账号密码并绑定账号，或选择免认证，然后启用。首次选择规则模式会读取规则文件，校验通过才应用。
6. 在局域网设备的 HTTP 或 SOCKS5 代理设置中填写 Windows 电脑的局域网 IPv4、端口 `10001`；账号密码模式需填写对应账号，免认证模式留空。使用 SOCKS5 时推荐启用“通过代理解析域名”；应用只传 IP 时无法完整识别 AI 域名。

`10001–10010` 均为 HTTP＋SOCKS5 混合入口，每个端口自动识别协议，两种协议共享该端口的认证和分流设置。停用的端口仍不监听，启用后自动支持两种协议。HTTP 入口支持普通 HTTP 请求和访问 HTTPS 网站的 CONNECT 隧道；客户端代理地址填 `http://主机IP:端口`，无需安装证书。macOS 的“网页代理（HTTP）”和“安全网页代理（HTTPS）”可填写同一主机和端口。系统代理仅对遵循该设置的应用生效，命令行或 Agent 子进程可能需要单独配置代理。

规则入口直接复用 `10003`/`10006` 的代理组，不会再次登录它们的 SOCKS 端口。出口账号用于这两个端口的独立入口认证；关闭出口会同时让引用它的分流请求被拒绝。

## 编辑规则

文件格式见 `deploy/routing-rules.example.yaml`：

```yaml
version: 1
default: 10003
rules:
  - { type: DOMAIN-SUFFIX, value: openai.com, target: 10006 }
  - { type: GEOSITE, value: cn, target: DIRECT }
  - { type: GEOIP, value: CN, target: DIRECT }
```

按文件顺序匹配，第一条命中即停止；当前模板顺序为检测网站 → 手动例外 → AI 分类及依赖 → 私有/大陆域名 → 已知海外域名 → 内网/大陆 IP → 默认出口。

- `type`：`DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`IP-CIDR`、`GEOSITE`、`GEOIP`。
- `value`：域名、IPv4 CIDR 或地理规则库分类。国际化域名使用 punycode。
- `target`：`DIRECT`、`REJECT` 或 `10001`–`10010` 中的固定链路端口号。
- `default`：固定链路端口号或 `REJECT`，不允许隐式直连兜底。
- 规则出口不能指向自身或其他规则分流端口，避免循环。
- 所有规则分流入口共用这一份文件；普通链路端口不受这些规则影响。

编辑后在“系统”点击“重新应用”。成功版本会保存到加密状态中；后续节点更新和重启使用已保存版本，不会加载未应用的草稿。文件损坏、缺失或内核校验失败时，当前有效配置保持不变；错误原因以安全提示显示。

大陆分类依据规则数据，不等同于网站所属公司国籍。海外 AI 使用 `category-ai-!cn` 分类及显式补充；该分类不等同于运营公司国籍。支付、登录、验证码和客户端依赖放在地域规则之前；共享服务的非 AI 访问也会走 `10006`。自建 API、MCP、中转及插件工具域名应加在自定义段；只有经过本机网关的连接受控，云端插件的后续连接不受本机规则控制。没有匹配到的地址默认走 `10003`。

GeoSite.dat 与 Country.mmdb 随本次安装放在数据目录中，不在运行时自动更新。需要更新时，从 MetaCubeX/meta-rules-dat 官方发行版取得并校验文件，备份原文件后替换，再重新应用；失败时恢复原数据文件。加密配置回滚不会自动恢复外部地理数据库。


### 检测出口

所有测试都让客户端通过 HTTP 代理或支持远程域名解析的 SOCKS5 连接 `10001`；直接连 `10003` 或 `10006` 会绕过规则分流。

| 目标（含子域名） | 预期出口 |
| --- | --- |
| `ip138.com` | 直连 |
| `ip.me` | 日常 `10003` |
| `whoer.net`、`ipinfo.io` | AI `10006` |

结合内核连接记录中的命中规则和代理链验证，不只看网站评分。固定节点也不能保证服务商不更换公网 IP；同一出口不能保证支付风控通过。本次规则没有改变 DNS、TUN、系统或浏览器代理设置，不代表已实现 DNS/WebRTC 防泄漏。

## 网络与后台运行

- 管理端 `8080`、内部 Controller `9090` 仅回环，不对局域网开放。
- 安装程序只给私有网络、LocalSubnet 来源放行 `10001/TCP`，并阻止 SOCKS 端口的 UDP 和 IPv6。
- `10003`/`10006` 不新增局域网放行规则；已有防火墙规则仍需由管理员自行审计。
- Windows 必须开机且保持唤醒；本程序不修改休眠、电源、路由器或系统代理设置。
- 局域网地址由 DHCP 决定，变化后客户端需同步修改；可在路由器自行设置 DHCP 保留。
- 未登录启动不依赖 Windows 用户密码，也不依赖用户会话中的代理软件。
- 启动任务为自身 PowerShell 进程指定 `RemoteSigned`，不修改全局执行策略。SYSTEM 不继承日常用户的脚本许可；遗漏此参数会导致任务在服务日志生成前退出。

在管理员 PowerShell 中管理任务（启动后可关闭窗口）：

```powershell
& 'D:\Apps\SOCKSGateway\scripts\manage.ps1' -Action Status
& 'D:\Apps\SOCKSGateway\scripts\manage.ps1' -Action Stop
& 'D:\Apps\SOCKSGateway\scripts\manage.ps1' -Action Start
& 'D:\Apps\SOCKSGateway\scripts\manage.ps1' -Action Restart
```

停止不会取消下次开机自动运行。如需停用自启，在任务计划程序中禁用 `SOCKS Gateway`。

## 从源码打包与安装

使用仓库锁定的 Node.js 22.23.1、pnpm 10.34.1，执行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build`。

准备一个本地安装包目录，包含：

| 路径                          | 来源                                                                   |
| ----------------------------- | ---------------------------------------------------------------------- |
| `bin/node.exe`                | Node.js 官方 Windows x64 22.23.1，校验官方 SHASUMS256                  |
| `bin/mihomo.exe`              | Mihomo 官方 v1.19.29 Windows amd64 compatible，校验 GitHub 资产 digest |
| `server/`                     | `apps/server/.output/server/`，连同其依赖                              |
| `ui/`                         | `packages/ui/.output/public/`                                          |
| `scripts/`                    | `deploy/windows/`                                                      |
| `routing-rules.yaml`          | `deploy/routing-rules.example.yaml`                                    |
| `Country.mmdb`、`GeoSite.dat` | MetaCubeX/meta-rules-dat 官方发行资产，校验 digest                     |
| `licenses/`                   | 根 LICENSE、NOTICE，Mihomo LICENSE/SOURCE.md，Node LICENSE             |

管理员执行安装器，`OperatorSid` 为日常操作用户的 SID：

```powershell
& '<源码绝对路径>\deploy\windows\install.ps1' -PackageDir '<安装包绝对路径>' -OperatorSid '<操作用户SID>'
```

安装器拒绝覆盖既有程序或数据目录。升级时先停止任务，备份完整数据目录（包含密钥、加密状态、规则和地理数据库），再由管理员更新程序文件；保留旧程序以便回滚。不要删除数据卷或重新生成密钥。

如果首次安装已创建任务和文件，但防火墙或启动阶段中断，在管理员 PowerShell 运行源码的 `deploy\windows\complete-install.ps1`。此脚本补齐本项目缺失规则、修正既有任务的进程级脚本许可并启动任务，不重建密码或覆盖数据。失败结果保存到数据目录的 `installation-result.json`；服务日志未更新时，检查 Windows PowerShell Operational 日志中的启动错误。

卸载时先停止并注销本项目任务，移除名称以 `SOCKSGateway-` 开头的本项目防火墙规则；程序和数据保留，确认备份后再自行删除。

## 验证

单元测试覆盖规则顺序、入口隔离、出口组复用、无效文件、事务回滚和有效版本持久化。
设置 `MIHOMO_TEST_BIN` 后可执行真实内核集成测试（需要空闲 `9090/10001/10003/10006`）：

```powershell
$env:MIHOMO_TEST_BIN = '<mihomo.exe绝对路径>'
$env:MIHOMO_TEST_GEO_DIR = '<包含country.mmdb和geosite.dat的目录>'
pnpm --filter @metacubexd/agent exec vitest run src/gateway-routing.integration.test.ts
```

此测试使用本地模拟上游，不证明真实海外节点可用。最终应另用一台局域网设备验证三类真实目标；重启电脑并在尚未登录时测试 `10001`，确认开机任务和网络启动时序。

## 局域网免认证

端口编辑器的“连接认证”可选择“账号密码”或“免认证”。旧配置及新建端口默认要求账号密码；只有明确选择免认证的端口允许不提供账号连接。切换不会删除已有账号绑定，切回账号密码后这些绑定重新生效。

本机仅将 `10001` 设为免认证；局域网客户端填写 Windows 主机地址和 HTTP / SOCKS5 端口 `10001`，用户名、密码留空。使用 SOCKS5 时启用远程域名解析。`10003`、`10006` 和管理页面仍使用原认证。连接认证不改变出站分流，也不改变上游节点自身的认证。

免认证允许所有能访问该端口的设备使用代理。Windows 安装规则仅在专用网络向 LocalSubnet 放行 `10001/TCP`；其他已有防火墙规则也可能影响实际范围。认证选项本身不会自动调整防火墙。

## 自动检测与订阅更新

自动测速（auto）每60秒检测一次，空闲时也持续检测；故障转移（failover）保留原60秒周期，手动选择（manual）保持手动。检测针对测速网址，不能保证所有目标网站在该节点都可访问。

启用的订阅同步后，如果生成的运行配置没有变化，且内核、Controller及启用入口均健康，只更新必要的订阅节点元数据，不重启内核，也不新增配置版本。节点连接参数、端口配置或其他运行内容有变化时仍按原流程验证并重新应用；内核不健康时也会恢复。面板“重新应用”继续执行重新加载，用于主动恢复。

数据目录下的 `logs/kernel-diagnostics.jsonl` 保存内核启停、警告和错误分类。记录只含时间、状态、PID、错误分类及可识别的本地入口/跳数，不保存原始日志中的目标域名、节点名、URL、账号或凭据。当前文件达到512KiB时轮换至 `.previous`，只保留一份旧文件；写入队列有上限，突发日志会丢弃超量记录，磁盘写入失败不影响代理服务。

排查间歇故障时，将发生时间与记录中的内核启停、timeout、dns、tls、connection-refused等分类对照，同时测试实际入口的HTTPS访问；单看“监听健康”只能证明本地代理握手成功。

## 可选局域网管理面板

Windows runner带`-AllowLanManagement`时，8080监听IPv4局域网地址；不带此开关仍仅监听本机回环。面板继续要求原管理密码，并使用会话Cookie和CSRF校验，内部Controller9090始终回环。
