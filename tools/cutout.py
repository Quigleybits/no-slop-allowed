"""cutout.py <image_in> <png_out> -> transparent PNG of the main subject, cropped to it (+4% pad).

Prints {"out": path, "bbox": [x, y, w, h], "coverage": f} (bbox in input pixels, before padding).
Exits 1 (no PNG) when the solid foreground covers < CUTOUT_MIN_COVERAGE (3%) of the image.
Env: REMBG_MODEL (default isnet-general-use).
"""
import os
import sys

from _common import emit, fail, quiet_stdout

MODEL = os.environ.get("REMBG_MODEL", "isnet-general-use")
PAD = 0.04
MIN_COVERAGE = float(os.environ.get("CUTOUT_MIN_COVERAGE", "0.03"))


def main():
    if len(sys.argv) < 3:
        fail("usage: cutout.py <image_in> <png_out>", 2)
    src, dst = sys.argv[1], sys.argv[2]
    if not os.path.isfile(src):
        fail(f"no such file: {src}", 2)
    with quiet_stdout():
        from PIL import Image
        from rembg import new_session, remove

        try:
            session = new_session(MODEL)
        except Exception as e:
            sys.stderr.write(f"warn: rembg model {MODEL} failed ({e!r}); using u2net\n")
            session = new_session("u2net")
        img = Image.open(src).convert("RGB")
        out = remove(img, session=session).convert("RGBA")
        # Box the confident part of the mask so faint haze doesn't stretch it.
        solid = out.getchannel("A").point(lambda a: 255 if a > 128 else 0)
        box = solid.getbbox()
        if not box:
            fail("no subject found (empty alpha)")
        coverage = solid.histogram()[255] / float(out.width * out.height)
        if coverage < MIN_COVERAGE:
            fail(f"no clear subject (only {coverage:.1%} of the image is solid foreground)")
        x0, y0, x1, y1 = box
        w, h = x1 - x0, y1 - y0
        px, py = int(round(w * PAD)), int(round(h * PAD))
        crop = (max(0, x0 - px), max(0, y0 - py), min(out.width, x1 + px), min(out.height, y1 + py))
        os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
        out.crop(crop).save(dst, "PNG")
    emit({"out": os.path.abspath(dst), "bbox": [x0, y0, w, h], "coverage": round(coverage, 3)})


if __name__ == "__main__":
    main()
