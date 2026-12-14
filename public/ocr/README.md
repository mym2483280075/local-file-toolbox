# B1 OCR assets

This directory contains the offline OCR assets used by the B1 build.

| File | Source | Version/commit | License |
|---|---|---|---|
| `worker.min.js` | tesseract.js | 7.0.0 | Apache-2.0 |
| `tesseract-core-lstm.wasm.js` | tesseract.js-core | 7.0.0 | Apache-2.0 |
| `lang/chi_sim.traineddata.gz` | tessdata_fast | git commit downloaded 2026-12-14 | Apache-2.0 |
| `lang/eng.traineddata.gz` | tessdata_fast | git commit downloaded 2026-12-14 | Apache-2.0 |
| `fonts/NotoSansCJKsc-Regular.otf` | noto-cjk | `f8d157532fbfaeda587e826d4cd5b21a49186f7c` | SIL OFL 1.1 |
| `fonts/NotoSans-Regular.ttf` | noto-fonts | `ffebf8c1ee449e544955a7e813c54f9b73848eac` | SIL OFL 1.1 |

`npm run build:b1` verifies the SHA-256 of these files before creating a release build. The verified checksums are also written to `dist/ocr/SHA256SUMS`.
