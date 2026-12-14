from __future__ import annotations

import argparse
import multiprocessing

import ocrmypdf


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the fixed local-file-toolbox OCRmyPDF profile."
    )
    parser.add_argument("--version", action="store_true")
    parser.add_argument(
        "--language",
        choices=("eng", "chi_sim", "chi_sim+eng"),
        default="chi_sim+eng",
    )
    parser.add_argument("--mode", choices=("skip", "redo"), default="skip")
    parser.add_argument("--optimize", type=int, choices=range(4), default=1)
    parser.add_argument("--deskew", action="store_true")
    parser.add_argument("input", nargs="?")
    parser.add_argument("output", nargs="?")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if args.version:
        print(ocrmypdf.__version__)
        return 0
    if not args.input or not args.output:
        parser.error("input and output are required unless --version is used")

    result = ocrmypdf.ocr(
        args.input,
        args.output,
        language=args.language,
        mode=args.mode,
        optimize=args.optimize,
        deskew=args.deskew,
        output_type="pdf",
        rasterizer="pypdfium",
        jobs=1,
        use_threads=True,
        progress_bar=False,
        max_image_mpixels=250,
    )
    return int(result)


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
