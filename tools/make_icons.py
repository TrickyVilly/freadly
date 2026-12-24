"""Генерация PNG-иконок приложения без внешних зависимостей (чистый Python)."""
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def crc(chunk_type, data):
    return zlib.crc32(chunk_type + data) & 0xFFFFFFFF


def png_bytes(width, height, rgba_rows):
    raw = b"".join(b"\x00" + bytes(row) for row in rgba_rows)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", crc(t, d))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def lerp(a, b, t):
    return a + (b - a) * t


def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else hi if v > hi else v


def smooth(edge0, edge1, x):
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3 - 2 * t)


def mix(c1, c2, t):
    return tuple(lerp(c1[i], c2[i], t) for i in range(3))


# ---------- геометрия иконки ----------

def hexc(s):
    s = s.lstrip("#")
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


BG_TOP = hexc("d0643a")
BG_BOT = hexc("8f3418")
PAGE = hexc("fff8ec")
PAGE_SHADE = hexc("efdcc2")
LINE = hexc("d9b892")
RIBBON = hexc("ffcf6b")
RIBBON_DARK = hexc("e0a33d")


def book_alpha(x, y, scale=1.0, cx=0.5, cy=0.545):
    """Возвращает (inside, part) для фигуры раскрытой книги. Координаты в [0,1]."""
    # масштабируем относительно центра
    x = (x - cx) / scale + 0.5
    y = (y - cy) / scale + 0.545
    half_w = 0.275
    spine = 0.5
    dx = abs(x - spine)
    if dx > half_w + 0.02:
        return 0.0, None
    t = clamp(dx / half_w)
    # изгиб страниц: у корешка ниже, к краям выше
    curve = 0.062 * (t ** 1.45)
    top = 0.405 - curve
    bottom = 0.685 - curve
    # лёгкая выпуклость внешнего края
    edge_round = 0.018 * smooth(0.9, 1.0, t) * (1.0 if dx <= half_w else 0.0)
    if dx > half_w or y < top - 0.012 or y > bottom + 0.012:
        return 0.0, None
    # корешок: узкий тёмный промежуток между страницами
    if dx < 0.009:
        return 0.0, None
    if y < top or y > bottom:
        return 0.0, None
    # скругление внешнего края страницы
    if dx > half_w - edge_round and (y < top + edge_round or y > bottom - edge_round):
        return 0.0, None
    # какую часть страницы видим
    fy = (y - top) / (bottom - top)
    # текстовые строки
    on_line = False
    if 0.30 < fy < 0.72:
        for ly in (0.34, 0.49, 0.64):
            if abs(fy - ly) < 0.036:
                lx0 = 0.085
                lx1 = 0.80 if not (ly == 0.64 and dx > 0.11) else 0.58
                if lx0 < t < lx1:
                    # скругляем концы
                    edge = min(t - lx0, lx1 - t)
                    if edge > 0.035 or abs(fy - ly) < 0.036 - 0.01 * (1 - edge / 0.035):
                        on_line = True
    if on_line:
        return 1.0, "line"
    if fy > 0.8 and t < 0.24:
        # лёгкая тень у корешка
        return 1.0, "shade"
    return 1.0, "page"


def ribbon_alpha(x, y, scale=1.0, cx=0.5, cy=0.545):
    x = (x - cx) / scale + 0.5
    y = (y - cy) / scale + 0.545
    left, right = 0.595, 0.705
    if not (left <= x <= right):
        return 0.0
    # верх ленты повторяет изгиб правой страницы
    dx = abs(x - 0.5)
    t = clamp(dx / 0.275)
    top = 0.405 - 0.062 * (t ** 1.45) - 0.004
    bottom = 0.515
    notch = 0.04
    mid = (left + right) / 2
    cut = bottom - notch * (1 - abs(x - mid) / ((right - left) / 2))
    if top <= y <= cut:
        return 1.0
    return 0.0


def render_icon_rgba(size, maskable=False, glyph_scale=1.0, glyph_cy=0.545, round_mask=False):
    """Рисует иконку и возвращает список RGBA-строк (по size байт на строку)."""
    ss = 3 if size <= 256 else 2
    n = size * ss
    # для маскируемой иконки — фон на весь квадрат, глиф меньше; round_mask — круг
    radius = 0.5 if round_mask else (0.0 if maskable else 0.225)
    data = bytearray(n * n * 4)
    if maskable:
        gscale = 0.72 * glyph_scale
    else:
        gscale = 0.98 * glyph_scale
    for py in range(n):
        v = (py + 0.5) / n
        row_off = py * n * 4
        for px in range(n):
            u = (px + 0.5) / n
            # фон: диагональный градиент + мягкий блик
            g = clamp(0.55 * u + 0.45 * v)
            col = mix(BG_TOP, BG_BOT, g)
            glow = max(0.0, 1.0 - math.hypot(u - 0.28, v - 0.2) * 1.5)
            col = mix(col, (1.0, 0.86, 0.72), 0.16 * glow * glow)
            a = 1.0
            if not maskable:
                # SDF скруглённого квадрата
                qx = abs(u - 0.5) - (0.5 - radius)
                qy = abs(v - 0.5) - (0.5 - radius)
                d = math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - radius
                a = clamp(0.5 - d * n / ss * 1.0 + 0.5) if d > -0.01 else 1.0
                # сглаживание края через суперсэмплинг достаточно грубое, добавим мягкость
                if d > 0.0:
                    a = clamp(0.5 - d * size * 1.5)
                else:
                    a = 1.0
            if a <= 0.0:
                continue

            # тень под книгой
            inside, part = book_alpha(u, v - 0.014, gscale, 0.5, glyph_cy)
            if inside > 0:
                col = mix(col, (0.25, 0.07, 0.02), 0.28)
            # лента-закладка (сзади страницы не должна торчать ниже? рисуем после книги, но сверху)
            inside, part = book_alpha(u, v, gscale, 0.5, glyph_cy)
            if inside > 0:
                if part == "line":
                    c = LINE
                elif part == "shade":
                    c = mix(PAGE, PAGE_SHADE, 0.85)
                else:
                    # лёгкий вертикальный градиент страницы
                    py2 = (v - (glyph_cy - 0.3 * gscale)) / (0.6 * gscale)
                    c = mix(PAGE, PAGE_SHADE, clamp(py2) * 0.35)
                col = c
            r = ribbon_alpha(u, v, gscale, 0.5, glyph_cy)
            if r > 0:
                c = mix(RIBBON, RIBBON_DARK, clamp((v - 0.30) / 0.28))
                col = c
            idx = row_off + px * 4
            data[idx] = int(clamp(col[0], 0, 255))
            data[idx + 1] = int(clamp(col[1], 0, 255))
            data[idx + 2] = int(clamp(col[2], 0, 255))
            data[idx + 3] = int(round(a * 255))

    # downsample
    out = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            r = g = b = a = 0
            for dy in range(ss):
                for dx in range(ss):
                    i = ((y * ss + dy) * n + (x * ss + dx)) * 4
                    r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]
            k = ss * ss
            o = (y * size + x) * 4
            out[o] = r // k; out[o + 1] = g // k; out[o + 2] = b // k; out[o + 3] = a // k
    return [bytes(out[y * size * 4:(y + 1) * size * 4]) for y in range(size)]


def render_icon(size, maskable=False, glyph_scale=1.0, glyph_cy=0.545, round_mask=False):
    rows = render_icon_rgba(size, maskable, glyph_scale, glyph_cy, round_mask)
    return png_bytes(size, size, rows)


def save(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(content)
    print("saved", os.path.relpath(path, ROOT), len(content), "bytes")


def main():
    save(os.path.join(ROOT, "icons", "icon-512.png"), render_icon(512))
    save(os.path.join(ROOT, "icons", "icon-192.png"), render_icon(192))
    save(os.path.join(ROOT, "icons", "icon-maskable-512.png"), render_icon(512, maskable=True))
    save(os.path.join(ROOT, "icons", "apple-touch-icon.png"), render_icon(180, maskable=True, glyph_scale=0.9))
    save(os.path.join(ROOT, "icons", "favicon-64.png"), render_icon(64, maskable=True, glyph_scale=0.92))


if __name__ == "__main__":
    main()
