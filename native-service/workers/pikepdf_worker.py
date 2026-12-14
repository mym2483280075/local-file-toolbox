from __future__ import annotations

import sys

import pikepdf


def remove_metadata(input_path: str, output_path: str) -> None:
    with pikepdf.Pdf.open(input_path, allow_overwriting_input=False) as pdf:
        for key in list(pdf.docinfo.keys()):
            del pdf.docinfo[key]
        for key in ("/Metadata", "/PieceInfo"):
            if key in pdf.Root:
                del pdf.Root[key]
        if "/ID" in pdf.trailer:
            del pdf.trailer["/ID"]
        pdf.remove_unreferenced_resources()
        pdf.save(output_path, compress_streams=True, deterministic_id=True)


def main() -> int:
    if sys.argv[1:] == ["--version"]:
        print(pikepdf.__version__)
        return 0
    if len(sys.argv) != 3:
        print(
            "usage: pikepdf_worker.py <input.pdf> <output.pdf>",
            file=sys.stderr,
        )
        return 2
    remove_metadata(sys.argv[1], sys.argv[2])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
