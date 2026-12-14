# 原生本地引擎服务

该服务承接浏览器不适合处理的大文件、原生 PDF 引擎和后续 OCR/图片重任务。
当前实现只监听 `127.0.0.1`，不使用云服务，也不接收用户传入的任意命令。

## 当前范围

已接入：

| 引擎      | 固定版本  | 操作                                                                                                                                                                                                            |
| --------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| qpdf      | `12.4.3`  | `pdf.check`、`pdf.outlines`、`pdf.optimize`、`pdf.repair`、`pdf.linearize`、`pdf.rotate`、`pdf.delete-pages`、`pdf.extract-pages`、`pdf.organize-pages`、`pdf.split-groups`、`pdf.split-bookmarks`、`pdf.merge` |
| pdfcpu    | `0.16.4`  | `pdf.validate`、`pdf.compact`                                                                                                                                                                                   |
| pikepdf   | `10.18.4` | `pdf.remove-metadata`                                                                                                                                                                                           |
| ocrmypdf  | `17.15.1` | `pdf.ocr`、`pdf.inspect-text`、`pdf.render-pages`                                                                                                                                                               |
| tesseract | `5.5.3`   | OCRmyPDF 的受管 OCR 引擎与中英文语言数据                                                                                                                                                                        |
| libvips   | `8.19.0`  | `image.resize-jpeg`、`image.resize-webp`                                                                                                                                                                        |
| opencv    | `5.1.0`   | `image.deskew-jpeg`、`image.deskew-webp`、`image.deskew-png`、`image.to-pdf-a4`                                                                                                                                 |
| workflow  | `1.0.0`   | `submission.prepare`                                                                                                                                                                                            |

当前下载器先支持 Windows x64。引擎版本、上游地址、归档 SHA-256 和可执行文件
SHA-256 固定在 `native-service/engines.json`，二进制文件不提交到 Git。

浏览器接入已经覆盖 Repair、Rotate、Delete、Extract、Organize、Split（全部模式）、Remove Metadata、普通 Merge PDF 和默认参数下的 OCR PDF：输入大小达到 16 MiB 且存在
原生会话时优先使用本机引擎，原生失败后回退浏览器引擎。Merge 仅在文件模式、所有
文件选择全部页面、未启用保留标签和字体去重时走原生，确保不会静默丢失高级选项。
Rotate PDF 只接受 90 度整数倍，并支持逐页混合角度；其他工具和统一升级策略仍待
接入。OCR PDF 仅在分辨率、二值化、字体和字符白名单均为默认值时走原生，高级
参数组合继续使用浏览器 Tesseract.js。批量图片压缩仅在无目标体积、输出 JPG/WebP、
设置最长边且输入为 JPEG/PNG/WebP 时走 libvips；勾选“大图自动纠斜”时改走 OpenCV，
支持 JPG/WebP/PNG 输出。页面只在能力探测成功时启用该选项。

“提交材料”页面使用 `submission.prepare`：接收顺序排列的 PDF 和图片，图片可自动
裁边、透视校正、去阴影并纠斜到目标纸张白页。开启 PDF 页面归一化时，只重建没有文字层
且不含表单、批注、附件、书签或结构树的扫描型 PDF；其余 PDF 原样保留并返回警告。
含表单、附件、顶层书签或结构树的 PDF 若与其他输入混合，会以
`STRUCTURED_PDF_MERGE_UNSAFE` 明确拒绝，避免 qpdf 合并时丢失文档级结构；此类 PDF
可单独提交。
全部输入通过 qpdf 合并，可选执行中英文 OCR，再用 pikepdf 清理元数据并返回质检
JSON。

## 获取并校验引擎

```powershell
npm run engines:fetch:native
```

下载器会：

1. 读取 `native-service/engines.json`。
2. 下载固定版本归档。
3. 校验归档 SHA-256。
4. 解压到 `native-service/engines/win32-x64/`。
5. 校验可执行文件 SHA-256。

pikepdf 使用官方 Python 3.14 x64 embeddable 运行时，固定安装 `pikepdf 10.18.4`、
Pillow `13.0.0`、lxml `6.2.1` 和 packaging `26.4`。下载器支持 `-PythonExe`
指定仅用于安装 wheel 的构建时 Python；运行时直接读取受管 `runtime/python.exe`，
不依赖系统 Python、`AI_ROOT` 或 Codex 缓存。

OCRmyPDF 使用另一份独立的 Python 3.14 x64 embeddable 运行时。全部 30 个 Python
发行包通过
`native-service/requirements/ocrmypdf-win32-x64-py314.txt` 锁定版本和 wheel
SHA-256。Tesseract 从官方 Windows x64 安装包中提取，二进制和最终语言文件均有
固定 SHA-256。下载器通过构建机 PATH 中的 7-Zip 解包 Tesseract，可用
`-SevenZipExe <path>` 显式指定；7-Zip 只在获取引擎时需要，不是产品运行时依赖。

OCRmyPDF 不依赖 Ghostscript。PDF 页光栅化固定使用 `pypdfium2`，Tesseract 和 qpdf
路径由服务注入受限子进程环境，不读取 `PROGRAMFILES` 或 Windows 注册表来发现工具。

libvips 从官方 `build-win64-mxe` 的 x64 all 依赖归档安装，归档、`vips.exe` 和
版本均固定校验。服务环境固定 `VIPS_CONCURRENCY=1`，避免大图任务占满 CPU 和内存。

OpenCV 使用独立的 Python 3.14 embeddable 运行时，固定
`opencv-python-headless 5.1.0.95`、NumPy `2.5.5` 和 Pillow `13.0.0`。
全部 wheel SHA-256 固定在
`native-service/requirements/opencv-win32-x64-py314.txt`。

引擎目录已加入 `.gitignore`。发布包需要单独附带二进制、许可证和校验值。

## 启动

```powershell
npm run native-service -- `
  --input-root "C:\Users\me\Documents\input" `
  --output-root "C:\Users\me\Documents\output"
```

可重复传入 `--input-root`。未指定 `--state-dir` 时，任务状态保存在当前用户目录下的
`.local-file-toolbox/native-state`。

服务启动后会生成：

- 一个随机 256 位令牌。
- 一个随机空闲端口。
- 一个仅当前用户可读的会话文件，默认位于状态目录的 `session.json`。

标准输出只打印服务地址和会话文件路径，不在普通日志中打印令牌：

```text
NATIVE_ENGINE_READY {"baseUrl":"http://127.0.0.1:54321","sessionFile":"...","pid":1234}
```

桌面壳或本机客户端读取会话文件后，将 `baseUrl` 和 `token` 注入受信任页面。
服务退出时删除会话文件；下次启动会生成新令牌。

浏览器端接受两种注入方式：

```js
window.__LOCAL_FILE_TOOLBOX_ENGINE__ = { baseUrl, token };
```

或在页面 URL fragment 中传入 Base64URL 编码的同一对象，键名为
`native-engine`。客户端读取后会写入当前标签页的 `sessionStorage` 并立即从地址栏
移除令牌。令牌不会进入 URL 查询参数、服务端日志或 Referer。

## HTTP 协议

除 `OPTIONS` 外，所有请求都需要：

```http
Authorization: Bearer <session.token>
```

浏览器请求还必须来自 `--origin` 白名单中的 Origin。服务同时校验 Host，避免
DNS rebinding 或把回环服务当成跨站文件接口。

### 健康检查

```http
GET /v1/health
```

### 能力清单

```http
GET /v1/capabilities
```

只列出当前平台已通过版本和 SHA-256 校验的引擎与操作。

### 受管上传

```http
POST /v1/uploads?name=scan.pdf
Content-Type: application/pdf
```

也接受 `image/jpeg`、`image/png` 和 `image/webp`，文件扩展名必须与图片类型匹配。
请求体默认上限 512 MiB。服务流式写入状态目录的受管上传目录，校验大小、SHA-256、
类型和文件签名后返回 `uploadId`。浏览器无法提供真实本地路径时使用该流程；上传仍
只发生在回环地址，不会访问外部服务。

未被任务引用的上传可用 `DELETE /v1/uploads/{uploadId}` 删除。

### 创建任务

```http
POST /v1/tasks
Content-Type: application/json
```

```json
{
  "operation": "pdf.optimize",
  "inputPaths": ["C:\\Users\\me\\Documents\\input\\scan.pdf"],
  "outputDirectory": "C:\\Users\\me\\Documents\\output",
  "outputName": "scan-optimized.pdf"
}
```

所有文件路径必须是绝对路径。输入文件必须位于启动时声明的输入根目录内，输出目录
必须位于输出根目录内。服务不接受额外操作参数或带命令行的“自由选项”。

返回 `202` 和任务记录。任务异步执行。

浏览器上传模式改用 `uploadIds`，并省略输出目录：

```json
{
  "operation": "pdf.repair",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "repaired-scan.pdf"
}
```

这种方式的输出写入状态目录下的受管下载目录，而不是用户任意路径。

`pdf.rotate` 使用受限 `options`，服务不接受命令行片段：

```json
{
  "operation": "pdf.rotate",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "rotated-scan.pdf",
  "options": {
    "rotations": [90, 0, -90]
  }
}
```

每个角度必须是 90 度整数倍。服务会归一化角度并把连续页段合并为 qpdf
`--rotate` 参数。

`pdf.delete-pages` 使用 1-based、去重后的页码数组，并拒绝删除全部页面：

```json
{
  "operation": "pdf.delete-pages",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "trimmed.pdf",
  "options": {
    "pageCount": 12,
    "pagesToDelete": [2, 5, 6]
  }
}
```

`pdf.extract-pages` 保持现有“每页一个 PDF、最终 ZIP”的结果：

```json
{
  "operation": "pdf.extract-pages",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "document_extracted_pages.zip",
  "options": {
    "pageCount": 12,
    "pages": [1, 4, 8],
    "baseName": "document"
  }
}
```

qpdf 先写入受管中间 PDF，服务逐一验证后再打包为 ZIP，并清理中间文件。
单次原生提取上限为 2000 页。

`pdf.split-groups` 用于范围分批、可视化逐页和全部页拆分。每组页码互不重复，
`fileNames` 与组一一对应；服务逐组生成并验证 PDF，再统一打包 ZIP。

`pdf.split-bookmarks` 通过 qpdf JSON 读取嵌套目录和目标页码，按 `level` 选择
书签层级，再复用分组拆分。每 N 页分组同样复用 `pdf.split-groups`。

`pdf.remove-metadata` 使用 pikepdf 清除 Document Info、XMP Metadata、PieceInfo
和原文档 ID，保存时生成新的确定性 ID。

`pdf.ocr` 生成带不可见文字层的可搜索 PDF：

```json
{
  "operation": "pdf.ocr",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "searchable-scan.pdf",
  "options": {
    "language": "chi_sim+eng",
    "mode": "skip",
    "deskew": false,
    "optimize": 1
  }
}
```

`language` 仅接受 `eng`、`chi_sim`、`chi_sim+eng`；`mode` 仅接受 `skip` 或
`redo`；`deskew` 为布尔值；`optimize` 为 0-3。未传选项时使用中英文、跳过已有
文字、不纠斜和 1 级优化。服务固定使用单 OCR 工作进程，避免大扫描件并发耗尽内存。

`image.resize-jpeg` 和 `image.resize-webp` 对大图执行最长边缩放和重新编码：

```json
{
  "operation": "image.resize-webp",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "photo-compressed.webp",
  "options": {
    "maxEdge": 1920,
    "quality": 80
  }
}
```

输入只接受 JPEG、PNG、WebP。`maxEdge` 为 32-20000，`quality` 为 10-100。服务
固定按比例缩小、自动使用 EXIF 方向、剥离元数据；JPEG 透明区域合成白底。

`image.deskew-jpeg`、`image.deskew-webp` 和 `image.deskew-png` 检测并校正近水平
文本扫描：

```json
{
  "operation": "image.deskew-png",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "outputName": "scan-deskewed.png",
  "options": {
    "threshold": 0.5,
    "maxEdge": 6000,
    "quality": 90
  }
}
```

`threshold` 为 0.1-15 度，小于阈值的图片不会重复旋转；`maxEdge` 为
1000-20000；`quality` 为 10-100，影响 JPEG/WebP。结果为原图方向校正后的白底图片，
并返回检测角、实际校正角和尺寸 JSON 报告。输入上限为 8000 万像素。

`submission.prepare` 接收混合输入：

```json
{
  "operation": "submission.prepare",
  "uploadIds": [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222"
  ],
  "outputName": "submission-package.pdf",
  "options": {
    "deskew": true,
    "ocr": true,
    "crop": true,
    "perspective": true,
    "removeShadow": true,
    "normalizePdf": true,
    "dpi": 200,
    "pageWidthMm": 210,
    "pageHeightMm": 297,
    "targetBytes": 0,
    "marginMm": 10
  }
}
```

输入顺序就是最终合并顺序。图片会应用 EXIF 方向、文档四边形裁边、可选透视展开、
分块纸色背景归一化和近水平纠斜，再放入目标纸张白页。`pageWidthMm` 和
`pageHeightMm` 支持 50-1000 mm 的纵向、横向或自定义纸张。`perspective` 必须与 `crop`
同时开启。边界检测不可靠时保留原画面，并在单项警告中返回
`DOCUMENT_BOUNDARY_NOT_FOUND`。

`normalizePdf` 默认关闭。开启后先用 pypdfium2 检查逐页非空白文字数，再用 pikepdf
检查批注、表单、附件、书签和结构树。只要存在可提取文字或结构，整份 PDF 保留：
`DIGITAL_PDF_PRESERVED` 或 `STRUCTURED_PDF_PRESERVED`。纯图片型 PDF 以目标 DPI
渲染为 PNG，再逐页进入同一裁边/A4 流程；单份 PDF 检查上限 2000 页，单次任务栅格
页上限 500，超过上限时保留原 PDF 并返回 `*_LIMIT_PRESERVED` 警告。工作流固定清理
文档元数据，输出报告包含 `pdfs` 分类结果、各图片处理状态、警告和验证结果。

`targetBytes` 为 0 时不做目标体积处理；大于 0 时先尝试 qpdf object-stream/flate
重压缩，再按需尝试 pdfcpu optimize，只选择更小的结果。这些步骤不会主动栅格化、
删除文字或表单。若仍未达标，输出照常生成，并返回 `TARGET_NOT_MET`；需要接受文字层
丢失的激进扫描压缩时，继续使用独立的“PDF 压缩到指定大小”页面。

`pdf.organize-pages` 接收完整页序；重复页码表示复制页面：

```json
{
  "operation": "pdf.organize-pages",
  "uploadIds": ["11111111-1111-4111-8111-111111111111"],
  "options": {
    "pageCount": 4,
    "pages": [4, 2, 2, 1]
  }
}
```

### 查询、取消、重试

```http
GET  /v1/tasks/{id}
POST /v1/tasks/{id}/cancel
POST /v1/tasks/{id}/retry
```

状态流：

```text
queued -> running -> succeeded
                  -> failed
                  -> cancelled
queued/running -> interrupted（服务异常退出后恢复）
```

任务记录包含阶段进度：

```json
{
  "progress": {
    "percent": 78,
    "stage": "ocr",
    "message": "正在执行中英文 OCR。"
  }
}
```

提交材料工作流会在输入处理、合并、OCR、元数据清理、目标体积优化、PDF 验证和
写盘阶段更新进度。成功为 100；重试会把进度重置为 queued/0。

失败、取消和中断任务可重试。服务重启时不会假装续跑旧进程，而是将未完成任务标为
`interrupted`，由客户端明确重试。

### 获取结果

```http
GET /v1/tasks/{id}/result
```

文件任务按任务类型返回 PDF、JPEG、WebP 或 ZIP；校验类任务返回 JSON 报告。输出先由
引擎写入同目录临时文件，检查 PDF/图片/ZIP 签名，PDF 还会在 pdfcpu 可用时自动执行
一项验证，然后原子提交。目标名已存在时自动避让，不会覆盖已有文件或输入文件。

浏览器客户端下载结果后应调用 `DELETE /v1/tasks/{id}`。对于上传任务，该操作会删除
受管输入和输出；显式指定用户输出目录的任务只删除任务记录，不删除用户输出文件。

## 安全边界

- 仅绑定 `127.0.0.1`，不能监听局域网地址。
- 启动时生成随机令牌，并使用常量时间比较。
- 校验 `Host`，浏览器请求还校验 `Origin`。
- 输入和输出路径分别限制在显式根目录。
- 浏览器上传只进入受管状态目录，并有大小、类型、签名和 SHA-256 校验。
- 受管上传使用 sidecar 保存原文件名；删除任务时同时删除 sidecar、输入和受管输出。
- 原文件只读；输出不覆盖。
- 子进程使用参数数组，`shell: false`，不接受用户命令片段。
- 子进程环境变量采用允许列表，不把令牌等环境变量传给引擎。
- 任务取消和超时会终止引擎进程树，避免 OCRmyPDF 或 Tesseract 子进程残留。
- pdfcpu 固定使用 `--conf disable --offline`，避免读取用户配置或联网。
- 引擎二进制在执行前校验固定 SHA-256。
- Windows 上所有原生 CLI 和 Python 子进程通过 AppContainer 启动，不授予任何网络
  capability；子进程及其后代无法解析或连接网络。
- AppContainer 只获得引擎/worker 的读取执行权限，以及输入、输出、受管状态目录的
  显式访问权限；临时目录重定向到受管 `sandbox-tmp`。
- 每次启动都会校验 AppContainer 启动器存在并计算其 SHA-256；正式发布时该启动器
  与其他可执行文件一同接受 Authenticode 签名。
- `engines.json` 要求每个引擎声明 `networkAccess: none`，能力接口同时公开引擎和
  操作的网络权限。
- 任务并发固定为 1，OCR、libvips 和 OpenCV 内部并发也固定为 1，避免大文件同时
  耗尽资源。

Repair、Rotate、Delete、Extract、Organize、Split（全部结果模式）、Remove Metadata、
普通 Merge PDF、默认参数下的 OCR PDF 和资格符合条件的批量图片压缩已完成大文件
自动切换。

## 本机调用示例

```powershell
$session = Get-Content -Raw "$env:USERPROFILE\.local-file-toolbox\native-state\session.json" |
  ConvertFrom-Json
$headers = @{ Authorization = "Bearer $($session.token)" }

Invoke-RestMethod `
  -Uri "$($session.baseUrl)/v1/capabilities" `
  -Headers $headers
```

## 测试

```powershell
npm run test:native-service
```

测试使用模拟引擎验证鉴权、Origin、目录越界、浏览器上传、受管清理、无覆盖、取消
与重试；如果本机已执行 `engines:fetch:native`，还会运行 qpdf、pdfcpu、pikepdf
的真实文件链路，并把一张生成的图片扫描 PDF OCR 成可供 `pdfminer.six` 提取预期
文字的搜索型 PDF；同时验证 libvips 把大图缩放到固定最长边并输出 WebP，以及
OpenCV 将 `+7°` 倾斜图片校正后使二次检测回到 `0°`；还使用带透视、背景杂色和
纵向光照不均的生成文档照片，验证裁边、透视展开、去阴影、A4 输出与白底占比；
同时验证数字 PDF 原样保留、带书签的扫描 PDF 受保护、纯图片 PDF 逐页重建为 A4，
自定义 100 × 150 mm 纸张尺寸，以及极小目标下的安全优化/未达标警告，最后执行
PDF+图片混合的 `submission.prepare` 全链路并验证 OCR 文本层和阶段进度。构建后
浏览器自检还会实际生成质检 PDF，确认 Canvas 报告和 pdf-lib 输出可用。
