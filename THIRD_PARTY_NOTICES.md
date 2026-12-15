# 第三方组件声明

本项目整体以 AGPL-3.0-only 发布。第三方组件继续适用各自许可证，本项目不会改变其原有授权。

## 已选 B1 组件

| 项目                        | 作者/维护者                                | 许可证                                   | 来源                                                    |
| --------------------------- | ------------------------------------------ | ---------------------------------------- | ------------------------------------------------------- |
| BentoPDF                    | alam00000 与 BentoPDF contributors         | AGPL-3.0-only                            | <https://github.com/alam00000/bentopdf>                 |
| Electron `45.7.0`           | OpenJS Foundation 与 Electron contributors | MIT                                      | <https://github.com/electron/electron>                  |
| Chromium                    | The Chromium Authors                       | BSD-3-Clause 及随二进制分发的组件许可证  | <https://www.chromium.org/>                             |
| electron-updater `6.8.12`   | electron-builder contributors              | MIT                                      | <https://github.com/electron-userland/electron-builder> |
| qpdf `12.4.3`               | QPDF contributors                          | Apache-2.0                               | <https://github.com/qpdf/qpdf>                          |
| pdfcpu `0.16.4`             | pdfcpu contributors                        | Apache-2.0                               | <https://github.com/pdfcpu/pdfcpu>                      |
| pikepdf `10.18.4`           | pikepdf contributors                       | MPL-2.0                                  | <https://github.com/pikepdf/pikepdf>                    |
| PDFium                      | The PDFium Authors                         | BSD-3-Clause，文件内另有 Apache-2.0 组件 | <https://pdfium.googlesource.com/pdfium/>               |
| PDF.js                      | Mozilla 与 PDF.js contributors             | Apache-2.0                               | <https://github.com/mozilla/pdf.js>                     |
| CoherentPDF（随包 cpdf.js） | Coherent Graphics Ltd. 与 BentoPDF         | AGPL-3.0-only                            | <https://www.coherentpdf.com/>                          |
| OCRmyPDF `17.15.1`          | OCRmyPDF contributors                      | MPL-2.0                                  | <https://github.com/ocrmypdf/OCRmyPDF>                  |
| Tesseract `5.5.3`           | Tesseract contributors                     | Apache-2.0                               | <https://github.com/tesseract-ocr/tesseract>            |
| Tesseract.js                | Tesseract.js contributors                  | Apache-2.0                               | <https://github.com/naptha/tesseract.js>                |
| tesseract.js-core           | Tesseract.js contributors                  | Apache-2.0                               | <https://github.com/naptha/tesseract.js-core>           |
| tessdata_fast 中英文数据    | Tesseract contributors                     | Apache-2.0                               | <https://github.com/tesseract-ocr/tessdata_fast>        |
| Noto Sans / Noto Sans CJK   | Google Noto contributors                   | SIL Open Font License 1.1                | <https://github.com/notofonts/noto-fonts>               |
| libvips `8.19.0`            | libvips contributors                       | LGPL-2.1-or-later                        | <https://github.com/libvips/libvips>                    |
| OpenCV `5.1.0`              | OpenCV contributors                        | Apache-2.0                               | <https://github.com/opencv/opencv>                      |
| LibreOffice                 | The Document Foundation 与贡献者           | 以 MPL-2.0 为主，安装包含其他开源许可证  | <https://www.libreoffice.org/about-us/licenses/>        |

pikepdf 原生 Python 运行时同时固定以下依赖：

| 组件      | 版本     | 许可证                     |
| --------- | -------- | -------------------------- |
| Python    | `3.14.0` | PSF-2.0                    |
| Pillow    | `13.0.0` | MIT-CMU                    |
| lxml      | `6.2.1`  | BSD-3-Clause               |
| packaging | `26.4`   | Apache-2.0 OR BSD-2-Clause |

## 说明

- 本文件是当前开发基线的组件清单。
- 实际发布包内的间接依赖、字体、模型、二进制及其完整许可证文本仍需在发布前生成并核对。
- 每个发布包都应附带 `LICENSES/` 和对应源码版本信息。
- B1 尚未正式发布的组件不能视为已经完成许可证交付。

当前已经进入 B1 离线包的 OCR 资源及其校验值记录在构建产物的 `ocr/SHA256SUMS` 中。

Electron 自带的 `LICENSE` 与 `LICENSES.chromium.html` 会复制到桌面发布包资源目录；
对应上游版本与源码版本由 Electron 固定版本决定。`electron-updater` 只负责更新
清单、差分下载和安装协调，不替代 Authenticode 发布者校验。

qpdf 与 pdfcpu 使用 Apache License 2.0。通用许可证原文已保存在
`LICENSES/tesseract.js-LICENSE.txt`，qpdf 归属信息见 `LICENSES/qpdf-NOTICE.txt`。
当前原生二进制版本、归档地址和 SHA-256 见 `native-service/engines.json`。

pikepdf、embeddable Python 及其依赖的许可证文本已加入 `LICENSES/`。

OCRmyPDF 使用独立的受管 Python `3.14.0` embeddable 运行时。直接运行依赖包括
`pypdfium2 5.15.2`、`pikepdf 10.18.4`、`Pillow 13.0.0`、`pdfminer.six
20260107`、`fpdf2 2.9.0`、`img2pdf 0.6.3`、`uharfbuzz 0.57.0`、`pydantic
2.14.4` 等。全部直接与间接 Python 包、版本和 wheel SHA-256 固定在
`native-service/requirements/ocrmypdf-win32-x64-py314.txt`。

Tesseract `5.5.3` 从上游官方 Windows x64 安装包提取，只保留 OCR 可执行文件、
运行库和语言数据；安装包及可执行文件 SHA-256 固定在
`native-service/engines.json`。OCR 语言数据复用已固定的 tessdata_fast
`chi_sim` 和 `eng` 包，不启用 Ghostscript。

libvips `8.19.0` 使用官方 `build-win64-mxe` 的 x64 all 依赖归档。归档和
`vips.exe` SHA-256 固定在 `native-service/engines.json`；libvips 自身许可证与
README 已保存到 `LICENSES/`。该 Windows 归档捆绑的间接依赖仍需在正式发布前
逐项生成完整许可证清单与对应源码记录。

OpenCV 使用独立 Python 3.14 embeddable 运行时，固定 `opencv-python-headless
5.1.0.95`、`numpy 2.5.5` 和 `Pillow 13.0.0`。全部 wheel SHA-256 见
`native-service/requirements/opencv-win32-x64-py314.txt`；OpenCV 与 NumPy
许可证及 NumPy 第三方许可证已保存到 `LICENSES/`。
