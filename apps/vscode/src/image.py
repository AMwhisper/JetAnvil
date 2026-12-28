"""Decode one private snapshot on the extension host. No paths or network IO."""
import io
import resource
import struct
import sys
import warnings

EDGE = 640
MIB = 1024 * 1024
MAX_BYTES = 16 * MIB
MAX_PIXELS = 16_777_216
BACKGROUND = (114, 114, 114)


def decode(data):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    formats = ("PNG", "JPEG")
    with Image.open(io.BytesIO(data), formats=formats) as source:
        if max(source.size) > 16384 or getattr(source, "n_frames", 1) != 1:
            raise ValueError
        source.verify()
    with Image.open(io.BytesIO(data), formats=formats) as source:
        image = ImageOps.exif_transpose(source)
        width, height = image.size
        if "A" in image.getbands() or "transparency" in image.info:
            rgba = image.convert("RGBA")
            image = Image.new("RGB", image.size, BACKGROUND)
            image.paste(rgba, mask=rgba.getchannel("A"))
        image = image.convert("RGB")
        ratio = EDGE / max(width, height)
        size = tuple(max(1, round(n * ratio)) for n in (width, height))
        resampling = getattr(Image, "Resampling", Image)
        image = image.resize(size, resampling.BILINEAR)
        left, top = ((EDGE - n) // 2 for n in size)
        frame = Image.new("RGB", (EDGE, EDGE), BACKGROUND)
        frame.paste(image, (left, top))
        # Re-encode only the unpadded RGB bytes. Drop EXIF, comments and profiles.
        preview = io.BytesIO()
        Image.frombytes("RGB", size, image.tobytes()).save(preview, format="PNG")
        return struct.pack(">4H", width, height, *size) + frame.tobytes() + preview.getvalue()


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_AS, (768 * MIB, 768 * MIB))
    resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
    try:
        raw = sys.stdin.buffer.read(MAX_BYTES + 1)
        if not 0 < len(raw) <= MAX_BYTES:
            raise ValueError
        sys.stdout.buffer.write(decode(raw))
    except ImportError:
        sys.exit(2)
    except Exception:
        sys.exit(1)
