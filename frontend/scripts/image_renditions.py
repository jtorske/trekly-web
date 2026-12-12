"""WebP renditions of the photos in public/images, for srcset (lib/storedImage.ts).

Writes public/images/r/<name>-<width>.webp at each width in WIDTHS (never
wider than the original) and lib/localImages.generated.json, which lists
each photo's files with their real widths. Run once after adding a photo:

    py -3.11 frontend/scripts/image_renditions.py

Nothing goes through Vercel's image optimizer: the site serves these files as they are.
"""
import json
from pathlib import Path

from PIL import Image, ImageOps

WIDTHS = (640, 1080, 1920)
QUALITY = 78
FRONTEND = Path(__file__).resolve().parent.parent
ROOT = FRONTEND / "public" / "images"
MANIFEST = FRONTEND / "lib" / "localImages.generated.json"


def main() -> None:
    out = ROOT / "r"
    out.mkdir(exist_ok=True)
    manifest: dict[str, list[dict]] = {}
    for src in sorted(p for p in ROOT.iterdir() if p.suffix.lower() in (".jpeg", ".jpg", ".png", ".webp")):
        with Image.open(src) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGB")
        files = manifest.setdefault(f"/images/{src.name}", [])
        for width in WIDTHS:
            w = min(width, image.width)
            h = round(image.height * w / image.width)
            target = out / f"{src.stem}-{width}.webp"
            image.resize((w, h), Image.Resampling.LANCZOS).save(target, "WEBP", quality=QUALITY, method=6)
            files.append({"url": f"/images/r/{target.name}", "width": w, "height": h})
            print(f"{target.name}: {w}x{h}, {target.stat().st_size // 1024} KB")
    MANIFEST.write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {MANIFEST.name} ({len(manifest)} photos)")


if __name__ == "__main__":
    main()
