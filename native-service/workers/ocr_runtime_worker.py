from __future__ import annotations

import multiprocessing
import os
import sys
import tempfile
import threading
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))
ORIGINAL_MKDTEMP = tempfile.mkdtemp
TEMP_POOL_LOCK = threading.Lock()
TEMP_POOL: list[str] = []


def configure_sandbox_temp() -> None:
    sandbox_temp = os.environ.get("LFT_SANDBOX_TEMP")
    if sandbox_temp:
        tempfile.tempdir = sandbox_temp

    pool_file = os.environ.get("LFT_SANDBOX_TEMP_POOL_FILE")
    if not pool_file:
        return
    TEMP_POOL.extend(
        line.strip()
        for line in Path(pool_file).read_text(encoding="utf-8-sig").splitlines()
        if line.strip()
    )

    def sandbox_mkdtemp(*args, **kwargs):
        with TEMP_POOL_LOCK:
            if not TEMP_POOL:
                # ponytail: one 64-directory pool per native task; expand only if
                # a real OCR workload exhausts it.
                raise RuntimeError("AppContainer temporary directory pool exhausted")
            directory = TEMP_POOL.pop()
        Path(directory).mkdir(parents=False, exist_ok=True)
        return directory

    tempfile.mkdtemp = sandbox_mkdtemp


def main() -> int:
    configure_sandbox_temp()

    if len(sys.argv) > 1 and sys.argv[1] == "pdf-page":
        from pdf_page_worker import main as pdf_page_main

        return pdf_page_main(sys.argv[2:])

    from ocrmypdf_worker import main as ocrmypdf_main

    return ocrmypdf_main()


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
