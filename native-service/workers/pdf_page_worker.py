from __future__ import annotations

import argparse
import io
import json
import zipfile
from pathlib import Path

import pikepdf
import pypdfium2 as pdfium

MAX_INSPECT_PAGES = 2000
MAX_RENDER_PAGES = 500
MAX_PAGE_PIXELS = 80_000_000
MIN_DIGITAL_PAGE_CHARS = 8


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Inspect PDF text layers or render image-only PDF pages."
    )
    parser.add_argument(
        "--mode",
        choices=("inspect-text", "render-pages"),
        required=True,
    )
    parser.add_argument("--dpi", type=int, choices=(150, 200, 300), default=200)
    parser.add_argument("input")
    parser.add_argument("output", nargs="?")
    return parser


def inspect_text(input_path: Path) -> dict[str, object]:
    document = pdfium.PdfDocument(input_path)
    try:
        page_count = len(document)
        if page_count < 1:
            raise ValueError("PDF has no pages.")
        if page_count > MAX_INSPECT_PAGES:
            raise ValueError(
                f"PDF has {page_count} pages; inspection supports at most "
                f"{MAX_INSPECT_PAGES}."
            )

        text_char_counts: list[int] = []
        for page_index in range(page_count):
            page = document[page_index]
            try:
                text_page = page.get_textpage()
                try:
                    text = text_page.get_text_bounded()
                    text_char_counts.append(
                        sum(1 for character in text if not character.isspace())
                    )
                finally:
                    text_page.close()
            finally:
                page.close()

        digital_page_count = sum(
            count >= MIN_DIGITAL_PAGE_CHARS for count in text_char_counts
        )
    finally:
        document.close()

    pdf = pikepdf.open(input_path)
    try:
        annotation_count = sum(
            len(page.get("/Annots", [])) for page in pdf.pages
        )
        attachment_count = len(pdf.attachments)
        has_acroform = "/AcroForm" in pdf.Root
        has_structure_tree = "/StructTreeRoot" in pdf.Root
        outline = pdf.open_outline()
        outline_count = len(outline.root)
    finally:
        pdf.close()

    preserve_reasons: list[str] = []
    if digital_page_count > 0:
        preserve_reasons.append("text")
    if annotation_count > 0:
        preserve_reasons.append("annotations")
    if has_acroform:
        preserve_reasons.append("form")
    if attachment_count > 0:
        preserve_reasons.append("attachments")
    if outline_count > 0:
        preserve_reasons.append("outlines")
    if has_structure_tree:
        preserve_reasons.append("structure-tree")

    return {
        "schemaVersion": 1,
        "pageCount": page_count,
        "kind": "preserve" if preserve_reasons else "scanned",
        "preserveReasons": preserve_reasons,
        "digitalPageCount": digital_page_count,
        "textCharCount": sum(text_char_counts),
        "textCharCounts": text_char_counts,
        "annotationCount": annotation_count,
        "attachmentCount": attachment_count,
        "hasAcroForm": has_acroform,
        "hasStructureTree": has_structure_tree,
        "outlineCount": outline_count,
        "minDigitalPageChars": MIN_DIGITAL_PAGE_CHARS,
    }


def render_pages(
    input_path: Path,
    output_path: Path,
    dpi: int,
) -> dict[str, object]:
    document = pdfium.PdfDocument(input_path)
    try:
        page_count = len(document)
        if page_count < 1:
            raise ValueError("PDF has no pages.")
        if page_count > MAX_RENDER_PAGES:
            raise ValueError(
                f"PDF has {page_count} pages; page normalization supports at "
                f"most {MAX_RENDER_PAGES}."
            )

        scale = dpi / 72
        rendered_pages: list[dict[str, object]] = []
        with zipfile.ZipFile(
            output_path,
            "w",
            compression=zipfile.ZIP_DEFLATED,
            compresslevel=6,
        ) as archive:
            for page_index in range(page_count):
                page = document[page_index]
                try:
                    width_points, height_points = page.get_size()
                    width = max(1, round(width_points * scale))
                    height = max(1, round(height_points * scale))
                    if width * height > MAX_PAGE_PIXELS:
                        raise ValueError(
                            f"PDF page {page_index + 1} renders to {width}x{height} "
                            f"pixels, exceeding the {MAX_PAGE_PIXELS} pixel limit."
                        )
                    bitmap = page.render(scale=scale)
                    try:
                        image = bitmap.to_pil().convert("RGB")
                        try:
                            image_bytes = io.BytesIO()
                            image.save(
                                image_bytes,
                                "PNG",
                                compress_level=6,
                            )
                            archive.writestr(
                                f"page-{page_index + 1:04d}.png",
                                image_bytes.getvalue(),
                            )
                        finally:
                            image.close()
                    finally:
                        bitmap.close()
                    rendered_pages.append(
                        {
                            "page": page_index + 1,
                            "width": width,
                            "height": height,
                        }
                    )
                finally:
                    page.close()
    finally:
        document.close()

    return {
        "schemaVersion": 1,
        "mode": "render-pages",
        "pageCount": page_count,
        "dpi": dpi,
        "pages": rendered_pages,
    }


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    input_path = Path(args.input)

    if args.mode == "inspect-text":
        print(
            json.dumps(
                inspect_text(input_path),
                separators=(",", ":"),
            )
        )
        return 0

    if not args.output:
        parser.error("output is required for render-pages")
    report = render_pages(input_path, Path(args.output), args.dpi)
    print(json.dumps(report, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
