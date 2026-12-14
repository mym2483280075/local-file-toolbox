# 文件工具箱

面向个人用户的本地文件处理工作台。目标是让用户不必上传文件、注册账号或购买专业软件，就能完成常见的 PDF、图片和 Office 文档处理任务。

## 下载 Windows 版

前往 [GitHub Releases](https://github.com/mym2483280075/local-file-toolbox/releases/latest)
下载 Windows 10/11 x64 安装包。

当前版本没有购买商业代码签名证书，Windows 可能提示“未知发布者”。请只从本仓库的
Releases 页面下载，并核对随附的 `SHA256SUMS.txt`。本版本不启用自动更新。

## 产品范围

首版固定为七个任务方向：

1. 提交材料
2. PDF 整理
3. PDF 瘦身
4. 格式转换
5. 扫描与 OCR
6. 图片批处理
7. 长图与拼图

后台可以继续增加能力，但不会把首页扩张成数百个按钮。

## 当前状态

- 基于 BentoPDF `v2.8.12` 源码。
- 已将原有工具箱、PDF 目标大小压缩、图片压缩和多图拼合页面纳入 Vite 构建。
- 已确定 B1 首选引擎范围，详见 [B1 引擎清单](docs/B1_ENGINES.md)。
- 已建立只监听本机、带随机令牌和目录授权的原生引擎服务基线，详见
  [原生本地引擎服务](native-service/README.md)。
- Repair PDF 已接入原生大文件模式；没有可用原生会话时继续使用浏览器 WASM。
- 普通 Merge PDF 也已接入原生大文件模式；页码裁剪和逐页重排继续使用浏览器流程。
- Rotate PDF 已接入原生大文件模式；原生失败时继续使用 pdf-lib。
- Delete Pages 已接入原生大文件模式。
- Organize PDF 已接入原生大文件模式，页面重排、删除和复制继续按最终顺序输出。
- Extract Pages 已接入原生大文件模式，仍输出每页一个 PDF 的 ZIP。
- Split PDF 的合并结果、范围分批、逐页、全部页、书签和每 N 页 ZIP 已接入原生
  大文件模式，失败时回退浏览器流程。
- Remove Metadata 已接入原生 pikepdf 大文件模式，失败时回退 pdf-lib。
- OCR PDF 在 16 MiB 以上、使用默认 OCR 参数且只选择中英文受管语言时，接入原生
  OCRmyPDF + Tesseract；其他高级参数组合继续使用浏览器 Tesseract.js。
- 批量图片压缩在 16 MiB 以上、未设置目标体积、输出 JPG/WebP 且设置最长边时，
  接入原生 libvips；PNG、目标体积和其他高级组合继续使用浏览器 Canvas。
- 批量图片压缩页新增“大图自动纠斜”选项；原生 OpenCV 可用且输入 ≥16 MiB、
  未设置目标体积、最长边有效时，可输出 JPEG/WebP/PNG 并返回检测角与校正角。
- 新增“提交材料”PV1.4：PDF、JPG、PNG、WebP 混合输入，支持 A4/Letter/横向/
  自定义纸张、安全目标体积优化、扫描型 PDF 安全页面归一化、自动裁边、透视校正、
  去阴影、方向/纠斜、中英文 OCR、元数据清理、阶段进度、命名/保存位置和质检
  JSON/PDF。数字或带结构 PDF 自动保留。
- 已生成 Windows x64 Electron unpacked 应用和 NSIS 测试安装包，原生引擎与 Python
  运行时已内置。正式构建支持 Authenticode、时间戳、自动更新、差分下载、分阶段
  发布和回滚；原生子进程运行在无网络 capability 的 Windows AppContainer 中。
  当前测试包使用一次性自签名证书，不是正式发布包。
- 上游完整 BentoPDF 工具目录暂时保留为高级入口。

## 本地开发

```powershell
npm ci
npm run test:run
npm run dev
```

构建本地模式：

```powershell
npm run build:b1
```

该命令只打包 B1 白名单页面和引擎资源。构建后的工具箱入口为 `dist/toolbox.html`。

本机原生引擎开发：

```powershell
npm run engines:fetch:native
npm run test:native-service
```

原生运行时不读取系统注册表、系统 Python 或 Ghostscript。OCRmyPDF、Tesseract、
语言数据、qpdf、Python、libvips 和 OpenCV 均从固定版本与 SHA-256 清单安装到
`native-service/engines/`。

## Windows 桌面构建

```powershell
npm run desktop:smoke
npm run desktop:pack
npm run desktop:dist
npm run desktop:release
npm run release:verify
```

`desktop:smoke` 会启动真实 Electron、注入原生会话、验证外网被拦截，并在应用私有
目录中执行一次 qpdf 页数任务。安装目录模式输出到 `release/win-unpacked/`，
NSIS 安装包输出到 `release/local-file-toolbox-2.8.12-x64.exe`。

桌面架构、缓存目录和安全边界见 [desktop/README.md](desktop/README.md)。
正式发布所需凭据、更新通道、分阶段发布和回滚步骤见
[docs/RELEASE_HARDENING.md](docs/RELEASE_HARDENING.md)。

## 许可证与来源

本项目以 [AGPL-3.0-only](LICENSE) 发布，是基于 [BentoPDF](https://github.com/alam00000/bentopdf) 的修改版。

- 上游作者与贡献者：BentoPDF contributors
- 上游固定版本：`v2.8.12`
- 上游提交：`f1d685bcf607c904f0c6fb385e8048974a2bc8b0`
- 完整来源记录：[SOURCE.md](SOURCE.md)
- 第三方组件与许可证：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 上游 README 存档：[docs/UPSTREAM_BENTOPDF_README.txt](docs/UPSTREAM_BENTOPDF_README.txt)

本项目使用自己的产品名称和品牌，不将上游名称或 Logo 作为本项目标识。

## 开发约束

- 文件默认在本机处理，不引入必需的文件上传服务。
- 只使用 OSI 认可的开源许可证。
- 不引入来源不明的模型、字体、二进制或编解码器。
- 新增第三方组件时必须同时更新引擎清单和第三方声明。
- 发布安装包时必须同时提供对应源码和校验值。
