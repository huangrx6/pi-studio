"""Native exports of assets/pi-mark.svg. Requires Python 3, Pillow and CairoSVG."""

from io import BytesIO
import json
from pathlib import Path
import struct
from xml.etree import ElementTree

import cairosvg
from PIL import Image, ImageDraw


ASSETS = Path(__file__).resolve().parents[2] / "assets"
SOURCE = ASSETS / "pi-mark.svg"
LIGHT = {"tile": "#F7F7F8", "edge": "#D4D5D9", "ink": "#25262B", "cursor": "#356BD7"}
DARK = {"tile": "#28292E", "edge": "#46474E", "ink": "#F7F7F5", "cursor": "#70A1FF"}


def mark_alpha(size: int) -> Image.Image:
    png = cairosvg.svg2png(url=str(SOURCE), output_width=size, output_height=size)
    return Image.open(BytesIO(png)).convert("RGBA").getchannel("A")


def app_mark_svg(colors: dict) -> bytes:
    ElementTree.register_namespace("", "http://www.w3.org/2000/svg")
    svg = ElementTree.parse(SOURCE).getroot()
    for style in svg.findall("{http://www.w3.org/2000/svg}style"):
        svg.remove(style)
    # Center the 66-unit mark on a 102-unit tile in every native export.
    svg.attrib.update({"viewBox": "-20.25 -19 102 102", "width": "1024", "height": "1024", "fill": colors["ink"]})
    body = svg.find(".//*[@id='body']")
    cursor = svg.find(".//*[@id='cursor']")
    assert body is not None and cursor is not None, "The Pi mark must contain its body and cursor"
    body.attrib.update({"stroke": colors["ink"], "stroke-width": "5", "stroke-linejoin": "round"})
    # Align the cursor to the baseline of the heavier stems.
    cursor.attrib.update({
        "x": "55.75", "y": "48.25", "width": "8", "height": "8", "rx": "0.9", "fill": colors["cursor"],
    })
    return ElementTree.tostring(svg, encoding="utf-8")


def app_icon(colors: dict) -> Image.Image:
    size, tile = 1024, 824
    scale = 2
    image = Image.new("RGBA", (size * scale, size * scale))
    margin = (size - tile) * scale // 2
    ImageDraw.Draw(image).rounded_rectangle(
        (margin, margin, size * scale - margin - 1, size * scale - margin - 1),
        radius=tile * scale // 4,
        fill=colors["tile"],
        outline=colors["edge"],
        width=10 * scale,
    )
    png = cairosvg.svg2png(bytestring=app_mark_svg(colors), output_width=tile * scale, output_height=tile * scale)
    image.alpha_composite(Image.open(BytesIO(png)).convert("RGBA"), (margin, margin))
    return image.resize((size, size), Image.Resampling.LANCZOS)


def write_icns(icon: Image.Image) -> None:
    # Include both 1× and Retina representations for older versions of macOS.
    representations = {
        b"ic04": 16, b"ic05": 32,
        b"ic07": 128, b"ic08": 256, b"ic09": 512, b"ic10": 1024,
        b"ic11": 32, b"ic12": 64, b"ic13": 256, b"ic14": 512,
    }
    chunks = []
    for kind, pixels in representations.items():
        data = BytesIO()
        bitmap = icon.resize((pixels, pixels), Image.Resampling.LANCZOS)
        if kind in (b"ic04", b"ic05"):
            # Finder reads these two small 1× entries as planar ARGB.
            # Encode each plane in literal packets of at most 128 samples.
            data.write(b"ARGB")
            for channel in ("A", "R", "G", "B"):
                plane = bitmap.getchannel(channel).tobytes()
                for offset in range(0, len(plane), 128):
                    packet = plane[offset:offset + 128]
                    data.write(bytes([len(packet) - 1]) + packet)
        else:
            bitmap.save(data, format="PNG")
        chunks.append(kind + struct.pack(">I", data.tell() + 8) + data.getvalue())
    body = b"".join(chunks)
    (ASSETS / "icon.icns").write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def write_app_icons() -> None:
    light = app_icon(LIGHT)
    light.save(ASSETS / "icon-light.png", optimize=True)
    app_icon(DARK).save(ASSETS / "icon.png", optimize=True)
    write_icns(light)

    catalog = ASSETS / "AppIcon.icon"
    (catalog / "Assets").mkdir(parents=True, exist_ok=True)
    fills = []
    images = []
    for name, colors in (("Light", LIGHT), ("Dark", DARK)):
        filename = f"Pi-{name}.svg"
        (catalog / "Assets" / filename).write_bytes(app_mark_svg(colors) + b"\n")
        rgb = bytes.fromhex(colors["tile"][1:])
        solid = "srgb:" + ",".join(f"{c / 255:.5f}" for c in rgb) + ",1.00000"
        appearance = {"appearance": "dark"} if name == "Dark" else {}
        fills.append({**appearance, "value": {"solid": solid}})
        images.append({**appearance, "value": filename})
    manifest = {
        "fill-specializations": fills,
        "groups": [{
            "layers": [{"name": "Pi", "image-name-specializations": images, "glass": False}],
            "shadow": {"kind": "none", "opacity": 0},
            "translucency": {"enabled": False, "value": 0},
            "specular": False,
        }],
        "supported-platforms": {"squares": "shared"},
    }
    (catalog / "icon.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def write_tray_icons() -> None:
    # Native template images use only alpha; macOS supplies the menu-bar ink.
    scale = 8
    size = 18 * scale
    idle = Image.new("RGBA", (size, size))
    # Leave room above the 16pt glyph for a distinct status dot at 1×.
    idle.paste("black", (scale, 2 * scale), mark_alpha(16 * scale))
    running = idle.copy()
    ImageDraw.Draw(running).ellipse(
        (14.5 * scale, 0.25 * scale, 17 * scale, 2.75 * scale), fill="black",
    )
    for name, image in (("trayTemplate", idle), ("trayRunningTemplate", running)):
        for suffix, pixels in (("", 18), ("@2x", 36)):
            image.resize((pixels, pixels), Image.Resampling.LANCZOS).save(
                ASSETS / f"{name}{suffix}.png"
            )
