"""Копирует веб-часть приложения в www/ для Capacitor (Android).

Запуск: python tools/sync_www.py
"""
import os
import shutil
import sys

try:  # чтобы русский текст нормально читался в консоли Windows
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WWW = os.path.join(ROOT, "www")

ITEMS = [
    "index.html",
    "manifest.webmanifest",
    "css",
    "js",
    "assets",
    "icons",
]


def main():
    if os.path.isdir(WWW):
        shutil.rmtree(WWW)
    os.makedirs(WWW)
    for item in ITEMS:
        src = os.path.join(ROOT, item)
        if not os.path.exists(src):
            raise SystemExit(f"Не найден файл веб-части: {item}")
        dst = os.path.join(WWW, item)
        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    total = sum(
        os.path.getsize(os.path.join(dp, f))
        for dp, _, files in os.walk(WWW)
        for f in files
    )
    print(f"www/ готов: {total} байт")


if __name__ == "__main__":
    main()
