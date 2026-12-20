"""Convert a product image (any format incl. WebP) to an 800x800 white-padded JPEG for WhatsApp carousel headers.
Usage: python -I to_jpeg.py <src_url_or_path> <dest.jpg>
"""
import sys, io, urllib.request
from PIL import Image

src, dest = sys.argv[1], sys.argv[2]
if src.startswith("http"):
    req = urllib.request.Request(src, headers={"User-Agent": "Mozilla/5.0"})
    data = urllib.request.urlopen(req, timeout=30).read()
else:
    data = open(src, "rb").read()

img = Image.open(io.BytesIO(data))
img = img.convert("RGBA") if img.mode in ("P", "LA", "RGBA") else img.convert("RGB")
img.thumbnail((760, 760))
canvas = Image.new("RGB", (800, 800), (255, 255, 255))
x, y = (800 - img.width) // 2, (800 - img.height) // 2
canvas.paste(img, (x, y), img if img.mode == "RGBA" else None)
canvas.save(dest, "JPEG", quality=85, optimize=True)
print(dest)
