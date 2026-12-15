# B1 引擎清单

B1 是首版稳定组合，优先保证许可证清晰、依赖可控和核心任务稳定。

## 已选引擎

| 组件                                                          | 用途                        | 许可证                             | 状态                                     |
| ------------------------------------------------------------- | --------------------------- | ---------------------------------- | ---------------------------------------- |
| [BentoPDF](https://github.com/alam00000/bentopdf)             | PDF 工具界面与现有基础能力  | AGPL-3.0-only                      | 已取得源码                               |
| [qpdf](https://github.com/qpdf/qpdf)                          | PDF 无损整理、修复和转换    | Apache-2.0                         | 原生服务已接入，固定 `12.4.3`            |
| [pdfcpu](https://github.com/pdfcpu/pdfcpu)                    | PDF 校验、批处理和页面操作  | Apache-2.0                         | 原生服务已接入，固定 `0.16.4`            |
| [pikepdf](https://github.com/pikepdf/pikepdf)                 | Python PDF 读写和元数据处理 | MPL-2.0                            | 原生服务已接入，固定 `10.18.4`           |
| [PDFium / pypdfium2](https://pdfium.googlesource.com/pdfium/) | PDF 原生渲染                | BSD-3-Clause / Apache-2.0          | 上游已使用 PDFium                        |
| [PDF.js](https://github.com/mozilla/pdf.js)                   | 浏览器 PDF 渲染             | Apache-2.0                         | 上游已使用                               |
| [CoherentPDF](https://www.coherentpdf.com/)                   | 小文件合并与按书签拆分      | AGPL-3.0-only                      | 随 B1 产物本地打包                       |
| [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF)              | 可搜索 PDF 处理流程         | MPL-2.0                            | 原生服务已接入，固定 `17.15.1`           |
| [Tesseract](https://github.com/tesseract-ocr/tesseract)       | 中英文 OCR                  | Apache-2.0                         | 原生服务固定 `5.5.3`；浏览器 WASM 已内置 |
| [libvips](https://github.com/libvips/libvips)                 | 批量图片压缩和格式转换      | LGPL-2.1-or-later                  | 原生服务已接入，固定 `8.19.0`            |
| [OpenCV](https://github.com/opencv/opencv)                    | 扫描校正、倾斜和透视处理    | Apache-2.0                         | 原生服务已接入，固定 `5.1.0`             |
| [LibreOffice](https://www.libreoffice.org/about-us/licenses/) | Office 转 PDF               | MPL-2.0 及安装包内的其他开源许可证 | 上游已有浏览器转换组件，待验证           |

## B1 暂不启用

| 组件           | 原因                                                |
| -------------- | --------------------------------------------------- |
| PyMuPDF        | 依赖 AGPL，虽与全项目 AGPL 兼容，但首版控制依赖数量 |
| Ghostscript    | 仅在较强压缩和 PDF/A 场景按需引入                   |
| Hyper Compress | 首版先验证现有压缩流程                              |
| pdf2docx       | 实际依赖 PyMuPDF，且 PDF 转 Word 质量需要单独验收   |
| RapidOCR       | 模型权重和真实中文扫描件效果需要单独审计、测试      |

## 迁移前必须处理

上游源码仍包含部分可选高级功能的代码、依赖或 CDN 配置。正式发布前必须：

1. 从默认构建中禁用未选择的工具和相关依赖。
2. 固定所有二进制和模型版本。
3. 为实际打包的每个第三方组件生成许可证和源码记录。
4. 禁止运行时从可变 CDN 加载未校验组件。

在上述工作完成前，仓库只能标记为开发预览，不能标记为 B1 正式发布版。

## 当前 B1 构建

`npm run build:b1` 已经实现：

- 只构建白名单中的核心页面。
- 首页只显示白名单工具。
- 内置固定版本的 CoherentPDF 供小文件合并与按书签拆分使用；禁用 HEIC、PyMuPDF、
  Ghostscript 以及 CoherentPDF 的外部/CDN 运行时加载。
- 从 B1 产物中移除 Hyper Compress、PDF 注释查看器、source map 和营销文件。
- 将 Tesseract worker、核心 WASM、中英文语言包和中英文字体固定到安装包。
- 构建时校验 OCR 资源的 SHA-256。

## 原生服务基线

`native-service/` 已建立统一本机任务协议和首批原生适配：

- 仅监听 `127.0.0.1`，使用随机令牌、Host/Origin 校验和显式文件根目录。
- qpdf 支持 `pdf.check`、`pdf.optimize`、`pdf.repair`、`pdf.linearize`、
  `pdf.rotate`、`pdf.delete-pages`、`pdf.extract-pages`、`pdf.organize-pages`、
  `pdf.merge`。
- pdfcpu 支持 `pdf.validate` 和 `pdf.compact`。
- 任务状态持久化，支持取消、重试和异常中断恢复。
- 提交材料任务记录提供 `progress.percent/stage/message`，覆盖输入、合并、OCR、
  元数据、目标优化、验证和写盘阶段。
- 引擎输出先写同目录临时文件，按 PDF、图片或 ZIP 类型检查签名后原子提交，不覆盖已有文件。
- Windows 文件系统对同目录 rename 返回 `EXDEV` 时，任务与上传提交自动回退为 copy
  后删除临时文件。
- 浏览器无法提供本地路径时，可把 PDF、JPEG、PNG 或 WebP 流式发送到受管回环上传目录；
  结果下载后清理。
- Repair PDF 对 16 MiB 以上文件优先使用原生 qpdf，原生不可用时回退浏览器 WASM。
- 普通 Merge PDF 在无页码裁剪、无页面重排、无标签保留和字体去重时，对 16 MiB
  以上输入优先使用原生 `pdf.merge`。
- Rotate PDF 对 16 MiB 以上文件优先使用原生 `pdf.rotate`；旋转角度仅允许 90 度
  整数倍，并支持逐页混合方向。
- Delete Pages 对 16 MiB 以上文件优先使用原生 `pdf.delete-pages`；保留页按原顺序
  输出，并禁止删除全部页面。
- Extract Pages 对 16 MiB 以上文件优先使用原生 `pdf.extract-pages`；服务端仍按每页
  一个 PDF 生成 ZIP，保持原浏览器结果语义。
- Organize PDF 对 16 MiB 以上文件优先使用原生 `pdf.organize-pages`，完整页序可表示
  重排、删除和重复页。
- Split PDF 的“范围合并、可视化选择合并、奇偶页”分支输出单个 PDF，复用原生
  `pdf.organize-pages`。
- 范围分批、可视化逐页和全部页拆分使用 `pdf.split-groups`：服务逐组生成并验证
  PDF，再按原命名规则打包 `split-pages.zip`。
- 书签拆分使用 `pdf.outlines` 读取 qpdf JSON 目录树和层级，再通过
  `pdf.split-bookmarks` 生成 ZIP；每 N 页分组复用 `pdf.split-groups`。
- pikepdf `10.18.4` 通过固定 Python 3.14 embeddable 运行时提供 `pdf.remove-metadata`，清除
  Document Info、XMP、PieceInfo 和原 ID。
- OCRmyPDF `17.15.1` 通过独立、哈希锁定的 Python 3.14 embeddable 运行时提供
  `pdf.ocr`，固定使用 `pypdfium2` 光栅化、单任务并发和无 Ghostscript 模式。
  同一运行时提供内部操作 `pdf.inspect-text` 和 `pdf.render-pages`：逐页检查文字层，
  并用 pikepdf 检查表单、批注、附件、书签和结构树；只有纯图片型 PDF 才渲染为 PNG。
- Tesseract `5.5.3` 从官方 Windows x64 安装包中提取运行文件，中英文语言数据来自
  已固定的 tessdata_fast 资源。
- libvips `8.19.0` 提供 `image.resize-jpeg` 和 `image.resize-webp`，固定最长边、
  质量、元数据剥离和单线程执行。
- OpenCV `5.1.0` 通过独立 Python 3.14 运行时提供 `image.deskew-jpeg`、
  `image.deskew-webp` 和 `image.deskew-png`，固定倾斜阈值、最大边长、EXIF 方向
  和单线程执行。
- OpenCV 同时提供 `image.to-pdf-a4`，可检测最大文档四边形、自动裁边、透视展开、
  分块估计纸色并做阴影归一化，再将结果纠斜后居中放入 50-1000 mm 可配置纸张。
  边界不可靠时保留原图并写入质检警告。
- `submission.prepare` 工作流按队列顺序组合图片 PDF 和输入 PDF。开启
  `normalizePdf` 后，受保护 PDF 保留原内容，纯图片型 PDF 逐页渲染并复用 OpenCV
  纸张链路；随后执行可选中英文 OCR、元数据清理、pdfcpu 验证、页数读取和质检报告。
- 目标体积先使用 qpdf 对象流/flate 重压缩和 pdfcpu optimize 做不栅格化优化；未达标
  时报告 `TARGET_NOT_MET`，不会在提交材料工作流中静默转换成扫描式 PDF。
- qpdf `12.4.3`、pdfcpu `0.16.4`、OCRmyPDF、Tesseract、libvips 和 OpenCV 的归档及
  可执行文件 SHA-256 记录在 `native-service/engines.json`。
- pdfcpu 固定以 `--conf disable --offline` 运行。
- Electron 45 Windows 桌面壳已接入：主进程内启动服务、随机回环静态页、sandbox
  preload、renderer 外网/导航/弹窗阻断，并生成自包含 unpacked 应用与 NSIS 安装包。

当前只提供 Windows x64 引擎下载器。Repair、Rotate、Delete、Extract、Organize、
Split（全部结果模式）、Remove Metadata、普通 Merge PDF 和默认参数下的 OCR PDF
已接入自动切换；批量图片压缩在无目标体积且输出 JPG/WebP 时接入 libvips，并在
“大图自动纠斜”选项开启时接入 OpenCV。“提交材料”PV1.4 已接入桌面/本机服务所需的
混合输入、A4/Letter/自定义纸张、安全目标体积优化、自动裁边、透视校正、去阴影、
纠斜、扫描型 PDF 页面归一化、OCR、元数据清理、阶段进度、命名/保存位置和质检
JSON/PDF。数字或带结构 PDF 自动保留，不会静默栅格化。Windows 安装包已生成但未签名；
其他工具尚未接入，原生子进程操作系统级网络阻断、自动更新/回滚和 Linux/macOS
打包仍未完成。
