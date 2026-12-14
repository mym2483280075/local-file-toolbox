# Windows 发布硬化流程

## 必要外部条件

正式发布必须提供以下信息。缺少任一项时，`desktop:release` 或发布门禁会直接失败。

| 项目                  | 环境变量                               | 说明                                             |
| --------------------- | -------------------------------------- | ------------------------------------------------ |
| 正式产品名            | `LFT_PRODUCT_NAME`                     | 未设置时继续使用工作名“文件工具箱”               |
| 发布者名称            | `LFT_PUBLISHER_NAME`                   | 必须与 Authenticode 证书主题中的名称一致         |
| 更新源                | `LFT_UPDATE_URL`                       | 仅允许公网 HTTPS，必须提供 `latest.yml` 与安装包 |
| 更新通道              | `LFT_UPDATE_CHANNEL`                   | 可选，默认 `latest`；对应 `<channel>.yml`        |
| PFX 签名              | `WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD` | `LFT_SIGN_MODE=pfx` 或自动检测                   |
| Azure Trusted Signing | `AZURE_TRUSTED_SIGNING_*`              | `LFT_SIGN_MODE=azure`；还需 Microsoft Entra 凭据 |

PFX 构建只生成 SHA-256 Authenticode 签名，并通过 RFC 3161 服务加时间戳。
Azure Trusted Signing 使用账户、证书配置名称和区域端点。不要把证书、密码或
Entra 凭据写入仓库。

## 构建与门禁

```powershell
$env:LFT_PRODUCT_NAME = '<正式名称>'
$env:LFT_PUBLISHER_NAME = '<证书主题名称>'
$env:LFT_UPDATE_URL = 'https://updates.example.com/local-file-toolbox/'
$env:WIN_CSC_LINK = '<CI 密钥或本机 PFX 路径>'
$env:WIN_CSC_KEY_PASSWORD = '<CI 密钥>'

npm run desktop:release
npm run release:verify
```

`desktop:release` 会：

- 生成 npm 与原生引擎/运行时合并的 CycloneDX SBOM；
- 以失败关闭方式要求代码签名；
- 为 NSIS 生成 `latest.yml`、差分 `.blockmap`；
- 将主进程和 `electron-updater` 打成自包含运行时；
- 编译并打包无网络 capability 的 Windows AppContainer 启动器；
- 不自动上传任何文件。

`release:verify` 会校验 Authenticode 状态、RFC 3161 时间戳、发布者名称、
`<channel>.yml` 版本与 SHA-512、差分 blockmap、SBOM 和第三方声明，并生成
`release/SHA256SUMS.txt`。

正式候选工作流还会执行 `npm audit --omit=dev --audit-level=high`，生产依赖
存在 high/critical 时停止发布。开发链和 docs 工具链的告警单独记录，不能通过
强制大版本降级来掩盖。

## 分阶段发布

先生成一个内部测试比例，发布安装包、blockmap 和更新清单元数据：

```powershell
npm run release:stage -- --percentage 5 --write
```

把 `<channel>.yml` 最后上传。扩大范围时依次改为 25、50、100；出现回归时先设为 0
暂停，再发布包含上一已知良好源码的新补丁版本。`electron-updater` 禁止版本降级，
因此回滚必须是“更高版本号的回滚发布”。

## 原生进程隔离

Windows 桌面版会把 qpdf、pdfcpu、Python worker、OCRmyPDF、Tesseract、libvips 和
OpenCV 放在同一个无 capability 的 AppContainer 中启动。服务只向该容器授权引擎与
worker 的只读执行目录，以及输入、输出和受管临时目录。`curl` 外网探测作为自动化
测试运行，必须返回网络失败；真实 PDF/OCR/图像回归也全部通过 AppContainer。

## 尚未完成

- LibreOffice、libvips all 归档和完整 npm 间接依赖仍需发布级许可证审计。
- 正式品牌、Logo、支持渠道和法务审查尚未确定。
- 更新指标监控、自动停止规则和人工审批环境尚需由实际更新托管平台补齐。
