# 源码与修改记录

## 上游

- 项目：BentoPDF
- 仓库：<https://github.com/alam00000/bentopdf>
- 版本：`v2.8.12`
- 提交：`f1d685bcf607c904f0c6fb385e8048974a2bc8b0`
- 许可证：AGPL-3.0-only

上游 README 保存在 [docs/UPSTREAM_BENTOPDF_README.txt](docs/UPSTREAM_BENTOPDF_README.txt)。

## 当前修改

- 将根项目 README 替换为本项目说明，并保留上游 README 存档。
- 将原有工具箱页面迁入 `src/pages/`，纳入 Vite 多页面构建。
- 将工具箱清单迁入 `public/toolbox-tools.json`，增加来源元数据。
- 将页面内部路径改为显式 `.html` 地址，兼容普通静态托管。
- 新增 B1 引擎清单、第三方声明和许可证目录说明。
- 修复 Windows 下 PDFium WASM 和 qpdf WASM 的路径解析。
- 修复 CRLF 博客页面和 Windows 路径导致的构建、国际化扫描失败。
- 将自建页面从上游 BentoPDF SEO、canonical、sitemap 和多语言生成流程中隔离。
- 将 CI 扩展为 Ubuntu 与 Windows 双平台测试和构建。
- 移除上游专属的 Docker 发布、CLA、赞助商和引擎同步工作流。
- 将 GitHub Pages 部署改为手动触发，避免首次推送时误部署。
- 增加 B1 白名单构建，只打包核心工具页面和自建页面。
- 禁用 HEIC、PyMuPDF、Ghostscript、CoherentPDF 外部加载和 Hyper Compress 的 B1
  运行时加载；随产物保留本地 CoherentPDF，用于小文件合并和书签拆分。
- 内置 Tesseract Worker、核心 WASM、中英文语言包和中英文字体，并验证 SHA-256。
- 将 B1 默认界面语言设为简体中文。
- 新增只监听回环地址的原生引擎服务，支持随机令牌、Host/Origin 校验、显式目录授权、
  持久任务、取消、重试和原子输出。
- 接入 qpdf `12.4.3` 的检查、整理、修复、线性和合并操作。
- 接入 pdfcpu `0.16.4` 的验证和资源整理操作，固定使用离线与禁用配置模式。
- 新增加固的引擎下载器，按归档和可执行文件 SHA-256 校验原生二进制。
- 新增浏览器原生引擎客户端、回环流式上传和受管下载清理。
- Repair PDF 对大文件优先使用原生 qpdf，失败时回退浏览器 WASM。
- 普通 Merge PDF 的纯文件合并对大批量输入优先使用原生 qpdf，并保留 CPDF 回退。
- Rotate PDF 对大文件优先使用原生 qpdf，并通过受限逐页角度数组映射到相对旋转。
- Delete Pages 对大文件优先使用原生 qpdf，并拒绝删除全部页面。
- Organize PDF 对大文件优先使用原生 qpdf，用完整页序保留重排、删除和复制语义。
- Extract Pages 对大文件优先使用原生 qpdf，并在服务端生成经过验证的逐页 ZIP。
- Split PDF 的单 PDF 合并结果复用原生页序操作；范围分批、逐页、全部页、书签
  和每 N 页 ZIP 使用服务端分组任务，失败时回退原浏览器流程。
- 新增 pikepdf `10.18.4` Python worker，对大文件执行原生元数据清理。
- 新增 OCRmyPDF `17.15.1` 与 Tesseract `5.5.3` 受管运行时，提供 `pdf.ocr`，
  支持中英文、跳过/重做已有文字、自动纠斜和 0-3 级优化。
- OCR PDF 在 16 MiB 以上且使用默认参数时接入原生服务，失败后回退浏览器
  Tesseract.js；高级参数组合不会静默丢弃。
- 接入 libvips `8.19.0` 的受管 Windows x64 运行时，提供 JPEG/WebP 最长边缩放和
  质量参数，并固定剥离元数据。
- 受管上传从 PDF 扩展到 JPEG、PNG、WebP；任务层按操作校验输入类型和文件签名，
  图片输出同样校验类型后原子提交。
- 批量图片压缩在 16 MiB 以上、未设置目标体积、输出 JPG/WebP 且设置最长边时优先
  libvips，其他组合继续使用浏览器 Canvas。
- 接入 OpenCV `5.1.0` 图片纠斜 worker，提供 JPEG/PNG 输出、倾斜阈值、最大边长、
  EXIF 方向、白底旋转和元数据剥离。
- 批量图片压缩页增加“大图自动纠斜”，仅在原生 OpenCV 能力可用且参数兼容时启用；
  增加 WebP 纠斜输出并明确提示目标体积、小文件和引擎不可用边界。
- 新增 `submission.prepare` 原生工作流和“提交材料”页面，支持混合 PDF/图片、
  队列排序、A4 图片页、纠斜、OCR、元数据清理、PDF 验证与质检报告。
- 提交材料升级到 PV1.1：OpenCV 增加最大文档四边形检测、自动裁边、透视展开和
  分块纸色背景归一化；检测失败保留原图并返回结构化警告。真实引擎回归增加带
  透视、背景杂色和光照不均的生成文档照片，以及白底占比和保留墨迹检查。
- 提交材料升级到 PV1.2：OCRmyPDF 运行时增加 PDF 文字层、表单、批注、附件、
  书签和结构树检查，以及 pypdfium2 逐页 PNG 渲染。`normalizePdf` 只重建纯图片型
  PDF；数字或带结构 PDF 原样保留。真实回归覆盖数字 PDF、受保护扫描 PDF、纯图片
  PDF 逐页 A4 重建、页数/栅格上限回退，以及文档级结构与其他输入混合时拒绝合并。
- 提交材料升级到 PV1.3：OpenCV 页面排版从固定 A4 扩展到 50-1000 mm 自定义纸张，
  支持 A4/Letter 纵横方向；新增 qpdf/pdfcpu 不栅格化目标体积优化和
  `TARGET_NOT_MET` 反馈。未达标时保留可搜索文字与交互结构，激进扫描压缩仍由独立
  指定大小页面承担。
- 提交材料升级到 PV1.4：原生任务加入阶段进度；页面支持文件名/日期规则、文件或
  文件夹保存选择、质检 JSON/PDF 导出和失败后原参数重试。质检 PDF 使用 Canvas
  渲染中文报告并嵌入 pdf-lib A4 页面。
- 新增 Electron 45 桌面壳与 electron-builder 26 Windows x64 打包：主进程内启动
  原生服务，随机回环 HTTP 静态服务器提供 B1 页面，preload 只暴露会话地址和随机
  token；启用 context isolation、sandbox、无 Node 集成，并阻断外部 HTTP/HTTPS、
  导航、弹窗和权限请求。
- 桌面构建将服务 bundle、workers、引擎清单和 675 MB 原生运行时放到 ASAR 外，
  Node 模块不作为运行时依赖。新增静态服务器、源码启动 smoke、unpacked 包内
  smoke 和 qpdf 实任务验证；Windows NSIS 测试安装包已生成。
- 修复 Windows AppData 文件系统对同目录 `rename` 返回 `EXDEV` 时的任务/上传落盘
  失败，改为优先原子 rename、失败时 copy 后删除临时文件。
- 修复 UI 文案提取器在 Windows 上把生成文件路径写成反斜杠的问题，统一输出
  POSIX 相对路径，避免 `translations/ui-source.json` 产生整文件噪声差异。
- 受管上传增加同名元数据 sidecar，质检报告保留原文件名，任务删除时一并清理。
- B1 CSP 只额外开放 `http://127.0.0.1:*` 作为原生服务连接目标。

## 发布要求

每个 GitHub Release 都应包含：

- 对应源码标签或源码压缩包。
- 可执行文件或静态构建包。
- SHA-256 校验值。
- 第三方许可证和 NOTICE 文件。
- 对本项目修改内容的说明。
