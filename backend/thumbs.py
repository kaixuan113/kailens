"""Generate small web renditions so cards do not decode full-size photos."""
import hashlib
import logging
import os
import tempfile
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

LOGGER = logging.getLogger(__name__)

MIN_WIDTH = 120
MAX_WIDTH = 1600
QUALITY = 82


def clamp_width(value: int) -> int:
    return max(MIN_WIDTH, min(MAX_WIDTH, int(value)))


def resolve_source(upload_dir: Path, src: str) -> Optional[Path]:
    """Only accept plain files that live directly in the upload directory."""
    if not src.startswith("/uploads/"):
        return None
    name = src[len("/uploads/"):]
    if not name or "/" in name or name.startswith("."):
        return None
    candidate = upload_dir / name
    if not candidate.is_file():
        return None
    return candidate


def thumb_path(source: Path, width: int, cache_dir: Path) -> Path:
    key = hashlib.sha256(
        "{}:{}:{}".format(source.name, source.stat().st_mtime_ns, width).encode()
    ).hexdigest()
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / "{}-w{}.jpg".format(key, width)
    if target.exists():
        return target
    with Image.open(source) as original:
        # JPEG 可以先按 1/2、1/4 解码，比读全尺寸快得多
        try:
            original.draft("RGB", (width * 2, width * 2))
        except Exception:
            pass
        rendered = ImageOps.exif_transpose(original).convert("RGB")
    if rendered.width > width:
        height = max(1, round(rendered.height * width / rendered.width))
        rendered = rendered.resize((width, height), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(dir=cache_dir, suffix=".jpg", delete=False) as handle:
        temporary = Path(handle.name)
    try:
        rendered.save(temporary, format="JPEG", quality=QUALITY, optimize=True, progressive=True)
        # 缓存文件可能由其他用户生成（例如预热脚本），统一放开读取权限，服务进程才不会 PermissionError
        os.chmod(temporary, 0o644)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return target
