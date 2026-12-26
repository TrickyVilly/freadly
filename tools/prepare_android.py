"""Оформление Android-проекта Freadly: название, версия, иконки, заставка и тема запуска.

Шаблон Capacitor приносит стандартные иконки, строки и версию, поэтому после
`npx cap add android` / `npx cap sync android` запустите:

    python tools/prepare_android.py

Скрипт перезаписывает ресурсы в android/app/src/main/res (png-иконки,
адаптивную иконку, заставку, тему запуска), название приложения в strings.xml
и версию в app/build.gradle. Чистый Python, без внешних зависимостей.
"""
import io
import os
import re
import sys
from functools import lru_cache

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_icons import render_icon_rgba, png_bytes  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID = os.path.join(ROOT, "android")
RES = os.path.join(ANDROID, "app", "src", "main", "res")

try:  # чтобы русский текст нормально читался в консоли Windows
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

# Цвет бумаги — совпадает с manifest.webmanifest (background_color) и фоном WebView.
PAPER = (243, 238, 228)
PAPER_HEX = "#F3EEE4"
ICON_BG_HEX = "#B6492A"  # акцентный терракотовый (фон адаптивной иконки)
APP_NAME = "Freadly"
VERSION_CODE = 8
VERSION_NAME = "1.4.3"
OKHTTP_VERSION = "3.14.9"
PLUGIN_SRC = os.path.join(ROOT, "native", "android", "WebDavPlugin.java")

# Плотности: имя каталога -> множитель к mdpi (48dp = 48px).
DENSITIES = [
    ("mdpi", 1.0),
    ("hdpi", 1.5),
    ("xhdpi", 2.0),
    ("xxhdpi", 3.0),
    ("xxxhdpi", 4.0),
]

# Размеры заставки из шаблона Capacitor (рисуем в тех же пропорциях).
SPLASH = {
    "drawable": (480, 320),
    "drawable-land-mdpi": (480, 320),
    "drawable-land-hdpi": (800, 480),
    "drawable-land-xhdpi": (1280, 720),
    "drawable-land-xxhdpi": (1600, 960),
    "drawable-land-xxxhdpi": (1920, 1280),
    "drawable-port-mdpi": (320, 480),
    "drawable-port-hdpi": (480, 800),
    "drawable-port-xhdpi": (720, 1280),
    "drawable-port-xxhdpi": (960, 1600),
    "drawable-port-xxxhdpi": (1280, 1920),
}


def write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(content)
    print(f"  {os.path.relpath(path, ROOT)}  {len(content)} байт")


@lru_cache(maxsize=None)
def icon(px, maskable=False, glyph_scale=1.0, round_mask=False):
    return render_icon_rgba(px, maskable=maskable, glyph_scale=glyph_scale, round_mask=round_mask)


def splash_png(w, h):
    """Заставка: бумажный фон и иконка приложения по центру."""
    icon_px = max(48, int(round(min(w, h) * 0.34)))
    ic = icon(icon_px, glyph_scale=1.04)
    x0 = (w - icon_px) // 2
    y0 = (h - icon_px) // 2
    bg_row = bytes((PAPER[0], PAPER[1], PAPER[2], 255)) * w
    rows = []
    for y in range(h):
        if not (y0 <= y < y0 + icon_px):
            rows.append(bg_row)
            continue
        row = bytearray(bg_row)
        irow = ic[y - y0]
        base = x0 * 4
        for x in range(icon_px):
            r, g, b, a = irow[x * 4:x * 4 + 4]
            if a == 0:
                continue
            o = base + x * 4
            if a == 255:
                row[o] = r
                row[o + 1] = g
                row[o + 2] = b
            else:
                ia = 255 - a
                row[o] = (r * a + row[o] * ia + 127) // 255
                row[o + 1] = (g * a + row[o + 1] * ia + 127) // 255
                row[o + 2] = (b * a + row[o + 2] * ia + 127) // 255
        rows.append(bytes(row))
    return png_bytes(w, h, rows)


def patch_styles(steps):
    """Добавляет в тему запуска системную заставку Android 12+ (core-splashscreen)."""
    path = os.path.join(RES, "values", "styles.xml")
    if not os.path.isfile(path):
        print("  ! values/styles.xml не найден — тема запуска не изменена")
        return
    with io.open(path, encoding="utf-8") as f:
        text = f.read()
    if "windowSplashScreenBackground" in text:
        print("  values/styles.xml уже обновлён")
        return
    pattern = re.compile(
        r'(<style\s+name="AppTheme\.NoActionBarLaunch"\s+parent="Theme\.SplashScreen"\s*>)'
        r'(.*?)(</style>)',
        re.S,
    )
    replacement = (
        r'\1'
        f'\n        <item name="windowSplashScreenBackground">{PAPER_HEX}</item>'
        f'\n        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>'
        r'\2\3'
    )
    new_text, count = pattern.subn(replacement, text, count=1)
    if count != 1:
        print("  ! В values/styles.xml не найдена тема AppTheme.NoActionBarLaunch — пропущено")
        return
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new_text)
    print("  values/styles.xml: тема запуска дополнена")


def patch_strings():
    """Меняет отображаемое имя приложения в strings.xml (appId не трогаем)."""
    path = os.path.join(RES, "values", "strings.xml")
    if not os.path.isfile(path):
        print("  ! values/strings.xml не найден — название не изменено")
        return
    with io.open(path, encoding="utf-8") as f:
        text = f.read()
    new_text = text
    for key in ("app_name", "title_activity_main"):
        pattern = re.compile(r'(<string\s+name="' + key + r'">)[^<]*(</string>)')
        new_text = pattern.sub(lambda m: m.group(1) + APP_NAME + m.group(2), new_text)
    if new_text != text:
        with io.open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(new_text)
        print("  values/strings.xml: название приложения обновлено")
    else:
        print("  values/strings.xml уже с нужным названием")


def patch_version():
    """Поднимает versionCode/versionName, чтобы APK обновлял установленное приложение."""
    path = os.path.join(ANDROID, "app", "build.gradle")
    if not os.path.isfile(path):
        print("  ! android/app/build.gradle не найден — версия не изменена")
        return
    with io.open(path, encoding="utf-8") as f:
        text = f.read()
    new_text = re.sub(r"\bversionCode\s+\d+", f"versionCode {VERSION_CODE}", text)
    new_text = re.sub(r'\bversionName\s+["\'][^"\']*["\']', f'versionName "{VERSION_NAME}"', new_text)
    if new_text != text:
        with io.open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(new_text)
        print(f"  android/app/build.gradle: версия {VERSION_NAME} ({VERSION_CODE})")
    else:
        print("  android/app/build.gradle уже с нужной версией")


def patch_gradle_properties():
    """Разрешает сборку из папок с кириллицей и пробелами (Windows)."""
    path = os.path.join(ANDROID, "gradle.properties")
    if not os.path.isfile(path):
        print("  ! android/gradle.properties не найден — пропущено")
        return
    with io.open(path, encoding="utf-8") as f:
        text = f.read()
    if "android.overridePathCheck" in text:
        print("  android/gradle.properties уже обновлён")
        return
    if not text.endswith("\n"):
        text += "\n"
    text += (
        "\n# Allow building from folders with non-ASCII characters or spaces (Windows).\n"
        "android.overridePathCheck=true\n"
    )
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("  android/gradle.properties: разрешён не-ASCII путь проекта")


def patch_webdav_plugin():
    """Копирует WebDAV-плагин, подключает OkHttp и регистрирует плагин в MainActivity."""
    java_dir = os.path.join(ANDROID, "app", "src", "main", "java", "ru", "stranica", "reader")
    os.makedirs(java_dir, exist_ok=True)
    if not os.path.isfile(PLUGIN_SRC):
        print("  ! native/android/WebDavPlugin.java не найден — WebDAV может не работать")
        return
    with io.open(PLUGIN_SRC, encoding="utf-8") as f:
        plugin_text = f.read()
    dst_path = os.path.join(java_dir, "WebDavPlugin.java")
    old_text = None
    if os.path.isfile(dst_path):
        with io.open(dst_path, encoding="utf-8") as f:
            old_text = f.read()
    if old_text != plugin_text:
        with io.open(dst_path, "w", encoding="utf-8", newline="\n") as f:
            f.write(plugin_text)
        print("  WebDavPlugin.java: скопирован")
    else:
        print("  WebDavPlugin.java уже на месте")

    main_activity = os.path.join(java_dir, "MainActivity.java")
    if os.path.isfile(main_activity):
        with io.open(main_activity, encoding="utf-8") as f:
            text = f.read()
        if "registerPlugin(WebDavPlugin.class)" in text:
            print("  MainActivity.java: WebDavPlugin уже зарегистрирован")
        else:
            new_text = re.sub(
                r"(\n[ \t]*)super\.onCreate\(savedInstanceState\);",
                r"\1registerPlugin(WebDavPlugin.class);\1super.onCreate(savedInstanceState);",
                text,
                count=1,
            )
            if new_text != text:
                with io.open(main_activity, "w", encoding="utf-8", newline="\n") as f:
                    f.write(new_text)
                print("  MainActivity.java: WebDavPlugin зарегистрирован")
            else:
                print("  ! MainActivity.java: не найдено super.onCreate(savedInstanceState) — зарегистрируйте WebDavPlugin вручную")
    else:
        print("  ! MainActivity.java не найден — WebDavPlugin не зарегистрирован")

    gradle = os.path.join(ANDROID, "app", "build.gradle")
    if os.path.isfile(gradle):
        with io.open(gradle, encoding="utf-8") as f:
            text = f.read()
        if "com.squareup.okhttp3:okhttp" in text:
            print("  android/app/build.gradle: OkHttp уже подключён")
        else:
            dep = f'    implementation "com.squareup.okhttp3:okhttp:{OKHTTP_VERSION}"\n'
            new_text = re.sub(r"(dependencies\s*\{\s*\n)", lambda m: m.group(1) + dep, text, count=1)
            if new_text != text:
                with io.open(gradle, "w", encoding="utf-8", newline="\n") as f:
                    f.write(new_text)
                print(f"  android/app/build.gradle: добавлен OkHttp {OKHTTP_VERSION}")
            else:
                print("  ! android/app/build.gradle: не найден блок dependencies — добавьте OkHttp вручную")
    else:
        print("  ! android/app/build.gradle не найден")


def main():
    if not os.path.isdir(RES):
        raise SystemExit(
            "Не найден android/app/src/main/res.\n"
            "Сначала создайте Android-проект: npx cap add android"
        )
    steps = 0

    print("Иконки приложения:")
    for name, k in DENSITIES:
        folder = os.path.join(RES, f"mipmap-{name}")
        legacy = int(round(48 * k))
        adaptive = int(round(108 * k))
        write(os.path.join(folder, "ic_launcher.png"), png_bytes(legacy, legacy, icon(legacy, glyph_scale=1.02)))
        write(
            os.path.join(folder, "ic_launcher_round.png"),
            png_bytes(legacy, legacy, icon(legacy, glyph_scale=1.02, round_mask=True)),
        )
        # Передний слой адаптивной иконки: 108dp, фон-градиент на весь квадрат,
        # глиф уменьшен и помещается в безопасную зону (72dp по центру).
        write(
            os.path.join(folder, "ic_launcher_foreground.png"),
            png_bytes(adaptive, adaptive, icon(adaptive, maskable=True, glyph_scale=1.2)),
        )
        steps += 3

    bg_path = os.path.join(RES, "values", "ic_launcher_background.xml")
    write(
        bg_path,
        (
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            f'    <color name="ic_launcher_background">{ICON_BG_HEX}</color>\n'
            "</resources>\n"
        ).encode("utf-8"),
    )
    steps += 1

    print("Заставка:")
    for folder, (w, h) in SPLASH.items():
        write(os.path.join(RES, folder, "splash.png"), splash_png(w, h))
        steps += 1

    print("Тема запуска:")
    patch_styles(steps)

    print("Название и версия приложения:")
    patch_strings()
    patch_version()

    print("Свойства Gradle:")
    patch_gradle_properties()

    print("WebDAV (Яндекс Диск):")
    patch_webdav_plugin()

    print(f"Готово: обновлено ресурсов — {steps}.")


if __name__ == "__main__":
    main()
