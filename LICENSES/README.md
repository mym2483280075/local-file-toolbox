# 第三方许可证文本

实际进入发布包的第三方组件许可证原文应放在本目录。

本项目自身使用根目录的 AGPL-3.0 许可证。引入新组件时，需要同时完成：

1. 在 `THIRD_PARTY_NOTICES.md` 中登记组件、作者、许可证和来源。
2. 将许可证原文放入本目录。
3. 固定版本、来源和二进制校验值。
4. 修改过的 MPL、LGPL、GPL 或 AGPL 组件必须保留相应源码获取方式。

当前仓库处于开发预览阶段，`LICENSES/` 尚未完成发布级许可证收集。

Electron `45.7.0` 使用 MIT，Chromium 及各内嵌组件使用 `LICENSES.chromium.html`
中的组合许可证。桌面打包会把 Electron 自带的 `LICENSE` 与
`LICENSES.chromium.html` 作为资源文件复制到发布包。

qpdf 与 pdfcpu 当前均为 Apache-2.0。通用 Apache License 2.0 原文见
`tesseract.js-LICENSE.txt`；qpdf 版权和归属信息见 `qpdf-NOTICE.txt`。正式打包时
还要继续补齐各上游包内的全部归属信息。

pikepdf 原生 Python 运行时当前包含 `pikepdf-MPL-2.0.txt`、`pillow-MIT-CMU.txt`、
`lxml-BSD-3-Clause.txt`、lxml 第三方许可证、packaging 的双许可证文本和
`python-PSF-LICENSE.txt`。

OCRmyPDF 与本项目现有的 pikepdf 组件同为 MPL-2.0，通用许可证原文见
`pikepdf-MPL-2.0.txt`。Tesseract 使用 Apache-2.0，通用许可证原文见
`tesseract.js-LICENSE.txt`；Tesseract 5.5.3 安装包内的归属和第三方声明会在
发布打包时一并复制。OCRmyPDF 的 Python 依赖锁定和完整间接依赖清单见
`native-service/requirements/ocrmypdf-win32-x64-py314.txt`。

libvips `8.19.0` 使用 LGPL-2.1-or-later。上游提供的许可证原文和 README 已保存为
`libvips-LGPL-2.1.txt` 与 `libvips-README.md`。官方 Windows all 依赖归档还包含
若干间接库，正式发布前仍需补齐该归档的完整第三方声明。

OpenCV `5.1.0` 使用 Apache-2.0，wheel 内的许可证和第三方声明保存为
`opencv-APACHE-2.0.txt` 与 `opencv-3RD-PARTY.txt`。NumPy `2.5.5` 使用
BSD-3-Clause 及其组合许可证，主许可证和间接组件许可证分别保存在
`numpy-LICENSE.txt` 与 `numpy-third-party/`。Pillow 复用现有
`pillow-MIT-CMU.txt`。
