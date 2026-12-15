from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

MAX_INPUT_PIXELS = 80_000_000
MAX_OUTPUT_PAGE_PIXELS = 100_000_000
MAX_SKEW_DEGREES = 15.0
DETECTION_WORK_EDGE = 720
MIN_DOCUMENT_AREA_RATIO = 0.22
QUAD_APPROX_EPSILON = 0.02
SHADOW_ESTIMATE_EDGE = 1600


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Detect, crop, flatten, and clean document images with OpenCV."
    )
    parser.add_argument("--version", action="store_true")
    parser.add_argument(
        "--mode",
        choices=("deskew", "to-pdf-a4"),
        default="deskew",
    )
    parser.add_argument("--threshold", type=float, default=0.5)
    parser.add_argument("--max-edge", type=int, default=6000)
    parser.add_argument("--quality", type=int, default=90)
    parser.add_argument("--dpi", type=int, choices=(150, 200, 300), default=200)
    parser.add_argument("--page-width-mm", type=float, default=210.0)
    parser.add_argument("--page-height-mm", type=float, default=297.0)
    parser.add_argument("--margin-mm", type=int, default=10)
    parser.add_argument("--crop", action="store_true")
    parser.add_argument("--perspective", action="store_true")
    parser.add_argument("--remove-shadow", action="store_true")
    parser.add_argument("input", nargs="?")
    parser.add_argument("output", nargs="?")
    return parser


def detect_skew(gray: np.ndarray) -> float:
    height, width = gray.shape[:2]
    if max(height, width) > 2400:
        scale = 2400 / max(height, width)
        gray = cv2.resize(
            gray,
            (max(1, round(width * scale)), max(1, round(height * scale))),
            interpolation=cv2.INTER_AREA,
        )

    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    _, binary = cv2.threshold(
        blurred,
        0,
        255,
        cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU,
    )
    if np.count_nonzero(binary) > binary.size / 2:
        binary = cv2.bitwise_not(binary)

    edges = cv2.Canny(binary, 50, 150, apertureSize=3)
    min_dimension = min(binary.shape)
    lines = cv2.HoughLinesP(
        edges,
        1,
        np.pi / 180,
        threshold=max(30, min_dimension // 12),
        minLineLength=max(30, min_dimension // 5),
        maxLineGap=max(8, min_dimension // 80),
    )
    candidates: list[float] = []
    if lines is not None:
        for x1, y1, x2, y2 in lines.reshape(-1, 4):
            if abs(x2 - x1) < abs(y2 - y1):
                continue
            angle = math.degrees(math.atan2(y2 - y1, x2 - x1))
            if abs(angle) <= MAX_SKEW_DEGREES:
                candidates.append(angle)

    if candidates:
        return float(np.median(candidates))

    coordinates = np.column_stack(np.where(binary > 0))
    if len(coordinates) < 20:
        return 0.0
    (_, _), (_, _), raw_angle = cv2.minAreaRect(coordinates.astype(np.float32))
    angle = raw_angle
    if angle > 45:
        angle -= 90
    if angle < -45:
        angle += 90
    return float(angle) if abs(angle) <= MAX_SKEW_DEGREES else 0.0


def rotate_image(image: np.ndarray, angle: float) -> np.ndarray:
    height, width = image.shape[:2]
    center = (width / 2, height / 2)
    matrix = cv2.getRotationMatrix2D(center, angle, 1.0)
    cosine = abs(matrix[0, 0])
    sine = abs(matrix[0, 1])
    new_width = max(1, int((height * sine) + (width * cosine)))
    new_height = max(1, int((height * cosine) + (width * sine)))
    matrix[0, 2] += (new_width / 2) - center[0]
    matrix[1, 2] += (new_height / 2) - center[1]
    return cv2.warpAffine(
        image,
        matrix,
        (new_width, new_height),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def limit_dimension(image: np.ndarray, max_edge: int) -> np.ndarray:
    height, width = image.shape[:2]
    longest = max(height, width)
    if longest <= max_edge:
        return image
    scale = max_edge / longest
    return cv2.resize(
        image,
        (max(1, round(width * scale)), max(1, round(height * scale))),
        interpolation=cv2.INTER_AREA,
    )


def order_quad(points: np.ndarray) -> np.ndarray:
    points = points.reshape(4, 2).astype(np.float32)
    offsets = points - points.mean(axis=0)
    ordered = points[np.argsort(np.arctan2(offsets[:, 1], offsets[:, 0]))]
    start = int(np.argmin(ordered.sum(axis=1)))
    return np.roll(ordered, -start, axis=0)


def quad_output_size(quad: np.ndarray) -> tuple[int, int]:
    top = np.linalg.norm(quad[1] - quad[0])
    bottom = np.linalg.norm(quad[2] - quad[3])
    left = np.linalg.norm(quad[3] - quad[0])
    right = np.linalg.norm(quad[2] - quad[1])
    return max(1, round(max(top, bottom))), max(1, round(max(left, right)))


def page_like_quad(quad: np.ndarray, width: int, height: int) -> bool:
    area = abs(float(cv2.contourArea(quad)))
    area_ratio = area / max(1, width * height)
    if area_ratio < MIN_DOCUMENT_AREA_RATIO or area_ratio > 0.995:
        return False

    sides = [
        float(np.linalg.norm(quad[(index + 1) % 4] - quad[index]))
        for index in range(4)
    ]
    if min(sides) < min(width, height) * 0.14:
        return False

    output_width, output_height = quad_output_size(quad)
    aspect_ratio = output_width / max(1, output_height)
    return 0.2 <= aspect_ratio <= 5.0


def largest_page_quad(
    contours: list[np.ndarray], width: int, height: int
) -> tuple[np.ndarray | None, float]:
    best: np.ndarray | None = None
    best_area = 0.0
    for contour in contours:
        hull = cv2.convexHull(contour)
        approximation = cv2.approxPolyDP(
            hull,
            QUAD_APPROX_EPSILON * cv2.arcLength(hull, True),
            True,
        )
        if len(approximation) != 4:
            continue
        quad = order_quad(approximation)
        area = abs(float(cv2.contourArea(quad)))
        if area <= best_area or not page_like_quad(quad, width, height):
            continue
        best = quad
        best_area = area
    return best, best_area / max(1, width * height)


def detect_document_quad(
    image: np.ndarray,
) -> tuple[np.ndarray | None, float]:
    height, width = image.shape[:2]
    small = limit_dimension(image, DETECTION_WORK_EDGE)
    small_height, small_width = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)

    edges = cv2.Canny(blurred, 30, 120)
    edges = cv2.morphologyEx(
        edges,
        cv2.MORPH_CLOSE,
        np.ones((5, 5), np.uint8),
        iterations=1,
    )
    edges = cv2.dilate(edges, np.ones((3, 3), np.uint8), iterations=2)

    _, bright = cv2.threshold(
        blurred,
        0,
        255,
        cv2.THRESH_BINARY + cv2.THRESH_OTSU,
    )
    bright = cv2.morphologyEx(
        bright,
        cv2.MORPH_CLOSE,
        np.ones((9, 9), np.uint8),
        iterations=2,
    )
    bright = cv2.morphologyEx(
        bright,
        cv2.MORPH_OPEN,
        np.ones((5, 5), np.uint8),
        iterations=1,
    )

    candidates: list[tuple[np.ndarray, float]] = []
    for mask in (edges, bright):
        contours, _ = cv2.findContours(
            mask,
            cv2.RETR_LIST,
            cv2.CHAIN_APPROX_SIMPLE,
        )
        quad, area_ratio = largest_page_quad(
            contours,
            small_width,
            small_height,
        )
        if quad is not None:
            candidates.append((quad, area_ratio))

    if not candidates:
        return None, 0.0
    quad, area_ratio = max(candidates, key=lambda candidate: candidate[1])
    scale = np.array(
        [width / small_width, height / small_height],
        dtype=np.float32,
    )
    return order_quad(quad * scale), area_ratio


def crop_document(
    image: np.ndarray,
    quad: np.ndarray,
    perspective: bool,
) -> tuple[np.ndarray, str]:
    if perspective:
        output_width, output_height = quad_output_size(quad)
        target = np.array(
            [
                [0, 0],
                [output_width - 1, 0],
                [output_width - 1, output_height - 1],
                [0, output_height - 1],
            ],
            dtype=np.float32,
        )
        matrix = cv2.getPerspectiveTransform(quad.astype(np.float32), target)
        result = cv2.warpPerspective(
            image,
            matrix,
            (output_width, output_height),
            flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REPLICATE,
        )
        return result, "perspective"

    x, y, width, height = cv2.boundingRect(quad)
    x = max(0, min(x, image.shape[1] - 1))
    y = max(0, min(y, image.shape[0] - 1))
    width = max(1, min(width, image.shape[1] - x))
    height = max(1, min(height, image.shape[0] - y))
    return image[y : y + height, x : x + width], "crop"


def estimate_paper_background(image: np.ndarray) -> tuple[np.ndarray, float, float]:
    small = limit_dimension(image, SHADOW_ESTIMATE_EDGE)
    height, width = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)
    block_edge = max(
        12,
        round(math.sqrt((height * width) / 8000)),
    )
    rows = math.ceil(height / block_edge)
    cols = math.ceil(width / block_edge)
    blocks = np.full((rows, cols, 3), 255, dtype=np.uint8)

    for row in range(rows):
        y0 = row * block_edge
        y1 = min(height, y0 + block_edge)
        for col in range(cols):
            x0 = col * block_edge
            x1 = min(width, x0 + block_edge)
            block = small[y0:y1, x0:x1]
            block_gray = gray[y0:y1, x0:x1]
            if block.size == 0:
                continue
            cutoff = np.percentile(block_gray, 70)
            paper_pixels = block[block_gray >= cutoff]
            if paper_pixels.size < 3:
                paper_pixels = block.reshape(-1, 3)
            blocks[row, col] = np.median(
                paper_pixels.reshape(-1, 3),
                axis=0,
            ).astype(np.uint8)

    kernel_edge = max(5, min(31, (min(rows, cols) // 5) | 1))
    background_small = cv2.GaussianBlur(
        blocks,
        (kernel_edge, kernel_edge),
        0,
    )
    background = cv2.resize(
        background_small,
        (width, height),
        interpolation=cv2.INTER_CUBIC,
    )
    background_gray = cv2.cvtColor(background, cv2.COLOR_RGB2GRAY)
    level = float(np.percentile(background_gray, 90))
    variation = float(
        np.percentile(background_gray, 95)
        - np.percentile(background_gray, 5)
    )
    return cv2.resize(
        background,
        (image.shape[1], image.shape[0]),
        interpolation=cv2.INTER_CUBIC,
    ), level, variation


def remove_shadow(
    image: np.ndarray,
) -> tuple[np.ndarray, bool, float, str | None]:
    background, level, variation = estimate_paper_background(image)
    if level < 80:
        return (
            image,
            False,
            variation,
            "图像整体过暗，无法可靠估计纸张背景，已跳过去阴影。",
        )

    background = np.maximum(background, 16)
    corrected = cv2.divide(image, background, scale=255)
    return corrected, True, variation, None


def warning(code: str, message: str) -> dict[str, str]:
    return {"code": code, "message": message}


def oriented_rgb(source: Image.Image) -> Image.Image:
    oriented = ImageOps.exif_transpose(source)
    if oriented.mode in {"RGBA", "LA"} or "transparency" in oriented.info:
        rgba = oriented.convert("RGBA")
        try:
            white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            try:
                return Image.alpha_composite(white, rgba).convert("RGB")
            finally:
                white.close()
        finally:
            rgba.close()
    return oriented.convert("RGB")


def deskew(
    input_path: Path,
    output_path: Path,
    threshold: float,
    max_edge: int,
    quality: int,
) -> None:
    with Image.open(input_path) as source:
        if source.width * source.height > MAX_INPUT_PIXELS:
            raise ValueError("Image exceeds the 80 megapixel safety limit.")
        rgb = oriented_rgb(source)
        image = np.asarray(rgb)

    detected_angle = detect_skew(cv2.cvtColor(image, cv2.COLOR_RGB2GRAY))
    corrected = threshold > 0 and abs(detected_angle) >= threshold
    applied_angle = -detected_angle if corrected else 0.0
    result = rotate_image(image, applied_angle) if corrected else image
    result = limit_dimension(result, max_edge)

    output = Image.fromarray(result)
    if output_path.suffix.lower() == ".png":
        output.save(output_path, "PNG", compress_level=6)
    elif output_path.suffix.lower() in {".jpg", ".jpeg"}:
        output.save(output_path, "JPEG", quality=quality, optimize=True)
    elif output_path.suffix.lower() == ".webp":
        output.save(output_path, "WEBP", quality=quality, method=6)
    else:
        raise ValueError("OpenCV deskew output must be JPEG, PNG, or WebP.")

    print(
        json.dumps(
            {
                "detectedAngle": round(detected_angle, 4),
                "appliedAngle": round(applied_angle, 4),
                "corrected": corrected,
                "width": result.shape[1],
                "height": result.shape[0],
            },
            separators=(",", ":"),
        )
    )


def to_pdf_a4(
    input_path: Path,
    output_path: Path,
    threshold: float,
    crop: bool,
    perspective: bool,
    remove_shadow_enabled: bool,
    dpi: int,
    page_width_mm: float,
    page_height_mm: float,
    margin_mm: int,
) -> None:
    with Image.open(input_path) as source:
        if source.width * source.height > MAX_INPUT_PIXELS:
            raise ValueError("Image exceeds the 80 megapixel safety limit.")
        rgb = oriented_rgb(source)
        image = np.asarray(rgb)

    result = image
    document_area_ratio = 0.0
    crop_method: str | None = None
    shadow_applied = False
    shadow_variation = 0.0
    warnings: list[dict[str, str]] = []

    if crop:
        document_quad, document_area_ratio = detect_document_quad(image)
        if document_quad is None:
            warnings.append(
                warning(
                    "DOCUMENT_BOUNDARY_NOT_FOUND",
                    "未检测到可靠的文档边界，已保留原画面并继续纠斜与排版。",
                )
            )
        else:
            result, crop_method = crop_document(
                image,
                document_quad,
                perspective,
            )

    if remove_shadow_enabled:
        result, shadow_applied, shadow_variation, shadow_warning = remove_shadow(
            result
        )
        if shadow_warning:
            warnings.append(warning("SHADOW_SKIPPED", shadow_warning))

    detected_angle = detect_skew(cv2.cvtColor(result, cv2.COLOR_RGB2GRAY))
    corrected = threshold > 0 and abs(detected_angle) >= threshold
    applied_angle = -detected_angle if corrected else 0.0
    result = rotate_image(result, applied_angle) if corrected else result

    page_width = round(page_width_mm / 25.4 * dpi)
    page_height = round(page_height_mm / 25.4 * dpi)
    if page_width * page_height > MAX_OUTPUT_PAGE_PIXELS:
        raise ValueError(
            f"Output page {page_width}x{page_height} exceeds the "
            f"{MAX_OUTPUT_PAGE_PIXELS} pixel safety limit."
        )
    margin = max(1, round(margin_mm / 25.4 * dpi))
    if margin * 2 >= min(page_width, page_height):
        raise ValueError("Page margins leave no usable content area.")
    content_box = (
        max(1, page_width - margin * 2),
        max(1, page_height - margin * 2),
    )
    content = ImageOps.contain(
        Image.fromarray(result),
        content_box,
        Image.Resampling.LANCZOS,
    )
    page = Image.new("RGB", (page_width, page_height), "white")
    page.paste(
        content,
        (
            (page_width - content.width) // 2,
            (page_height - content.height) // 2,
        ),
    )
    page.save(output_path, "PDF", resolution=dpi, quality=90)

    print(
        json.dumps(
            {
                "mode": "to-pdf-a4",
                "detectedAngle": round(detected_angle, 4),
                "appliedAngle": round(applied_angle, 4),
                "corrected": corrected,
                "cropEnabled": crop,
                "cropApplied": crop_method is not None,
                "cropMethod": crop_method,
                "perspectiveEnabled": perspective,
                "perspectiveApplied": crop_method == "perspective",
                "documentAreaRatio": round(document_area_ratio, 4),
                "shadowRemovalEnabled": remove_shadow_enabled,
                "shadowRemoved": shadow_applied,
                "shadowVariation": round(shadow_variation, 2),
                "dpi": dpi,
                "pageWidthMm": round(page_width_mm, 2),
                "pageHeightMm": round(page_height_mm, 2),
                "marginMm": margin_mm,
                "pageWidth": page_width,
                "pageHeight": page_height,
                "imageWidth": content.width,
                "imageHeight": content.height,
                "warnings": warnings,
            },
            separators=(",", ":"),
        )
    )


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if args.version:
        print(cv2.__version__)
        return 0
    if not args.input or not args.output:
        parser.error("input and output are required unless --version is used")
    if not 0 <= args.threshold <= 15:
        parser.error("--threshold must be between 0 and 15")
    if not 1000 <= args.max_edge <= 20_000:
        parser.error("--max-edge must be between 1000 and 20000")
    if not 10 <= args.quality <= 100:
        parser.error("--quality must be between 10 and 100")
    if not 5 <= args.margin_mm <= 30:
        parser.error("--margin-mm must be between 5 and 30")
    if not 50 <= args.page_width_mm <= 1000:
        parser.error("--page-width-mm must be between 50 and 1000")
    if not 50 <= args.page_height_mm <= 1000:
        parser.error("--page-height-mm must be between 50 and 1000")
    if args.perspective and not args.crop:
        parser.error("--perspective requires --crop")

    cv2.setNumThreads(1)
    if args.mode == "to-pdf-a4":
        to_pdf_a4(
            Path(args.input),
            Path(args.output),
            args.threshold,
            args.crop,
            args.perspective,
            args.remove_shadow,
            args.dpi,
            args.page_width_mm,
            args.page_height_mm,
            args.margin_mm,
        )
    else:
        deskew(
            Path(args.input),
            Path(args.output),
            args.threshold,
            args.max_edge,
            args.quality,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
