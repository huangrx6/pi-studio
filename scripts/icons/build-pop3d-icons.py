"""Generate bold-outline 3D extruded ('pop3d') app icons for Desktop & Mobile.

Uses Pillow at 2x supersampling (2048 -> 1024 Lanczos) so no external native
SVG rasterizer is required. Produces:
  - assets/icon-pop3d.png (macOS/Windows/Linux dark tile)
  - assets/icon-pop3d-light.png (macOS/Windows/Linux light tile)
  - remote/app/assets/icon-pop3d.png (iOS/Expo full-bleed light)
  - remote/app/assets/icon-pop3d-dark.png (iOS/Expo full-bleed dark)
  - remote/app/assets/icon-pop3d-tinted.png (iOS tinted monochrome)
  - remote/app/assets/adaptive-icon-pop3d.png (Android adaptive foreground)
"""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
DESKTOP_ASSETS = ROOT / "assets"
MOBILE_ASSETS = ROOT / "remote" / "app" / "assets"

SIZE = 1024
SCALE = 2
CANVAS = SIZE * SCALE

# Coordinates match assets/pi-mark.svg with rounded stroke thickness baked in.
# ViewBox in pi_mark.py is [-20.25, -19, 102, 102].
VB_X = -20.25
VB_Y = -19.0
VB_SIZE = 102.0


def rounded_rect_poly(
    x0: float, y0: float, x1: float, y1: float, r: float, segments: int = 12
) -> list[tuple[float, float]]:
    r = max(0.0, min(r, (x1 - x0) / 2.0, (y1 - y0) / 2.0))
    if r == 0:
        return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    corners = [
        (x1 - r, y0 + r, -math.pi / 2, 0.0),
        (x1 - r, y1 - r, 0.0, math.pi / 2),
        (x0 + r, y1 - r, math.pi / 2, math.pi),
        (x0 + r, y0 + r, math.pi, 3 * math.pi / 2),
    ]
    pts: list[tuple[float, float]] = []
    for cx, cy, a0, a1 in corners:
        for i in range(segments + 1):
            a = a0 + (a1 - a0) * (i / segments)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def transform_pts(
    pts: list[tuple[float, float]],
    tile_origin: float,
    tile_px: float,
    skew_deg: float = -7.5,
    offset_x: float = 0.0,
    offset_y: float = 0.0,
) -> list[tuple[float, float]]:
    tan_s = math.tan(math.radians(skew_deg))
    cx_vb = 31.0
    cy_vb = 32.0
    out: list[tuple[float, float]] = []
    for x, y in pts:
        # Apply kinetic italic shear around mark center
        sx = cx_vb + (x - cx_vb) + (y - cy_vb) * tan_s
        sy = y
        px = tile_origin + ((sx - VB_X) / VB_SIZE) * tile_px + offset_x
        py = tile_origin + ((sy - VB_Y) / VB_SIZE) * tile_px + offset_y
        out.append((px, py))
    return out


def draw_mark_shapes(
    draw: ImageDraw.ImageDraw,
    tile_origin: float,
    tile_px: float,
    fill_body: str,
    fill_cursor: str,
    inflate: float = 0.0,
    offset_x: float = 0.0,
    offset_y: float = 0.0,
    skew_deg: float = -7.5,
) -> None:
    # Slightly bolder architectural stems for crisp graphic pop3d presence
    bars = [
        # Top bar
        (-2.2 - inflate, 7.6 - inflate, 57.6 + inflate, 18.8 + inflate, 3.4 + inflate),
        # Left stem
        (8.8 - inflate, 12.2 - inflate, 20.0 + inflate, 56.4 + inflate, 3.4 + inflate),
        # Right stem
        (37.0 - inflate, 12.2 - inflate, 48.2 + inflate, 56.4 + inflate, 3.4 + inflate),
    ]
    for x0, y0, x1, y1, r in bars:
        poly = transform_pts(
            rounded_rect_poly(x0, y0, x1, y1, r),
            tile_origin,
            tile_px,
            skew_deg=skew_deg,
            offset_x=offset_x,
            offset_y=offset_y,
        )
        draw.polygon(poly, fill=fill_body)

    # Cursor square
    cx0, cy0, cx1, cy1, cr = (
        55.2 - inflate,
        46.6 - inflate,
        65.0 + inflate,
        56.4 + inflate,
        2.1 + inflate,
    )
    cpoly = transform_pts(
        rounded_rect_poly(cx0, cy0, cx1, cy1, cr),
        tile_origin,
        tile_px,
        skew_deg=skew_deg,
        offset_x=offset_x,
        offset_y=offset_y,
    )
    draw.polygon(cpoly, fill=fill_cursor)


def render_pop3d_mark_layer(
    tile_origin: float,
    tile_px: float,
    *,
    outline: str,
    extrude: str,
    body_face: str,
    body_highlight: str | None,
    cursor_face: str,
    cursor_highlight: str | None,
    extrude_steps: int = 36,
    extrude_dx: float = 0.026,
    extrude_dy: float = 0.032,
) -> Image.Image:
    layer = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    # Shift slightly up-left so extruded block stays visually centered
    base_ox = -tile_px * extrude_dx * 0.45
    base_oy = -tile_px * extrude_dy * 0.45

    outline_inflate = 3.1

    # 1. Solid 3D hard extrusion silhouette (back -> front)
    for step in range(extrude_steps, 0, -1):
        t = step / extrude_steps
        ox = base_ox + tile_px * extrude_dx * t
        oy = base_oy + tile_px * extrude_dy * t
        draw_mark_shapes(
            draw,
            tile_origin,
            tile_px,
            fill_body=extrude,
            fill_cursor=extrude,
            inflate=outline_inflate,
            offset_x=ox,
            offset_y=oy,
        )

    # 2. Front crisp thick outline
    draw_mark_shapes(
        draw,
        tile_origin,
        tile_px,
        fill_body=outline,
        fill_cursor=outline,
        inflate=outline_inflate,
        offset_x=base_ox,
        offset_y=base_oy,
    )

    # 3. Crisp bright front cel faces
    draw_mark_shapes(
        draw,
        tile_origin,
        tile_px,
        fill_body=body_face,
        fill_cursor=cursor_face,
        inflate=0.0,
        offset_x=base_ox,
        offset_y=base_oy,
    )

    # 4. Crisp cel-shaded specular band along top bar & cursor top edge
    if body_highlight:
        hi_bar = transform_pts(
            rounded_rect_poly(0.2, 9.2, 54.6, 12.6, 1.6),
            tile_origin,
            tile_px,
            offset_x=base_ox,
            offset_y=base_oy,
        )
        draw.polygon(hi_bar, fill=body_highlight)
    if cursor_highlight:
        hi_cur = transform_pts(
            rounded_rect_poly(56.6, 48.0, 63.4, 50.4, 1.0),
            tile_origin,
            tile_px,
            offset_x=base_ox,
            offset_y=base_oy,
        )
        draw.polygon(hi_cur, fill=cursor_highlight)

    return layer


def render_desktop_icon(mode: str) -> Image.Image:
    tile = 824 * SCALE
    margin = (CANVAS - tile) // 2
    radius = tile // 4

    img = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    if mode == "dark":
        # Deep architectural charcoal-indigo tile with crisp graphic double-rim
        tile_fill = "#1D212B"
        outer_rim = "#080A0E"
        inner_rim = "#434C61"
        mark = render_pop3d_mark_layer(
            margin,
            tile,
            outline="#07090C",
            extrude="#07090C",
            body_face="#F3F6FB",
            body_highlight="#FFFFFF",
            cursor_face="#6EA8FF",
            cursor_highlight="#A8CDFF",
        )
    else:
        # Crisp cool alabaster tile with bold neo-graphic ink rim & cobalt-tinted cel face
        tile_fill = "#F4F7FC"
        outer_rim = "#12151C"
        inner_rim = "#DCE5F5"
        mark = render_pop3d_mark_layer(
            margin,
            tile,
            outline="#11141B",
            extrude="#11141B",
            body_face="#FFFFFF",
            body_highlight="#E4EEFF",
            cursor_face="#3B75E8",
            cursor_highlight="#78A8FF",
        )

    # Outer bold graphic rim
    draw.rounded_rectangle(
        (margin, margin, CANVAS - margin - 1, CANVAS - margin - 1),
        radius=radius,
        fill=tile_fill,
        outline=outer_rim,
        width=18 * SCALE,
    )
    # Subtle inner graphic inset ring
    inset = margin + 18 * SCALE
    draw.rounded_rectangle(
        (inset, inset, CANVAS - inset - 1, CANVAS - inset - 1),
        radius=max(16, radius - 18 * SCALE),
        outline=inner_rim,
        width=4 * SCALE,
    )

    # Soft ambient contact shadow under mark for crisp separation
    shadow_alpha = mark.getchannel("A").filter(ImageFilter.GaussianBlur(14 * SCALE))
    shadow_color = (0, 0, 0, 70) if mode == "dark" else (17, 20, 27, 28)
    shadow = Image.new("RGBA", (CANVAS, CANVAS), shadow_color)
    shadow.putalpha(shadow_alpha.point(lambda a: int(a * (shadow_color[3] / 255.0))))
    img.alpha_composite(shadow, (0, 12 * SCALE))
    img.alpha_composite(mark)

    return img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def render_mobile_icon(variant: str) -> Image.Image:
    if variant == "adaptive":
        # Android adaptive foreground: transparent canvas, mark fits inside safe 66% zone
        img = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        tile_px = int(CANVAS * 0.72)
        origin = (CANVAS - tile_px) // 2
        mark = render_pop3d_mark_layer(
            origin,
            tile_px,
            outline="#07090C",
            extrude="#07090C",
            body_face="#F3F6FB",
            body_highlight="#FFFFFF",
            cursor_face="#6EA8FF",
            cursor_highlight="#A8CDFF",
        )
        img.alpha_composite(mark)
        return img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

    if variant == "dark":
        bg = "#1D212B"
        mark = render_pop3d_mark_layer(
            0,
            CANVAS,
            outline="#07090C",
            extrude="#07090C",
            body_face="#F3F6FB",
            body_highlight="#FFFFFF",
            cursor_face="#6EA8FF",
            cursor_highlight="#A8CDFF",
        )
    elif variant == "tinted":
        bg = "#181B22"
        mark = render_pop3d_mark_layer(
            0,
            CANVAS,
            outline="#090B0E",
            extrude="#090B0E",
            body_face="#EAEFF7",
            body_highlight="#FFFFFF",
            cursor_face="#B5C4DC",
            cursor_highlight="#DCE6F5",
        )
    else:
        # Full-bleed iOS light icon
        bg = "#F4F7FC"
        mark = render_pop3d_mark_layer(
            0,
            CANVAS,
            outline="#11141B",
            extrude="#11141B",
            body_face="#FFFFFF",
            body_highlight="#E4EEFF",
            cursor_face="#3B75E8",
            cursor_highlight="#78A8FF",
        )

    img = Image.new("RGBA", (CANVAS, CANVAS), bg)
    img.alpha_composite(mark)
    return img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def main() -> None:
    render_desktop_icon("dark").save(DESKTOP_ASSETS / "icon-pop3d.png", optimize=True)
    render_desktop_icon("light").save(DESKTOP_ASSETS / "icon-pop3d-light.png", optimize=True)

    render_mobile_icon("light").save(MOBILE_ASSETS / "icon-pop3d.png", optimize=True)
    render_mobile_icon("dark").save(MOBILE_ASSETS / "icon-pop3d-dark.png", optimize=True)
    render_mobile_icon("tinted").save(MOBILE_ASSETS / "icon-pop3d-tinted.png", optimize=True)
    render_mobile_icon("adaptive").save(MOBILE_ASSETS / "adaptive-icon-pop3d.png", optimize=True)
    print("Generated desktop and mobile pop3d icons successfully.")


if __name__ == "__main__":
    main()
