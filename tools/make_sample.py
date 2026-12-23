"""Генерирует демо-книгу assets/sample.fb2 (обложка и иллюстрация рисуются здесь же)."""
import base64
import math
import os
import random
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")


def png_bytes(width, height, rows):
    raw = b"".join(b"\x00" + bytes(r) for r in rows)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def hx(s):
    s = s.lstrip("#")
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    t = 0.0 if t < 0 else 1.0 if t > 1 else t
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def clamp(v, a=0.0, b=1.0):
    return a if v < a else b if v > b else v


def smooth(e0, e1, x):
    t = clamp((x - e0) / (e1 - e0))
    return t * t * (3 - 2 * t)


def render(width, height, ss, fn):
    rows = []
    for py in range(height):
        row = bytearray()
        for px in range(width):
            r = g = b = 0
            for dy in range(ss):
                for dx in range(ss):
                    c = fn((px + (dx + 0.5) / ss) / width, (py + (dy + 0.5) / ss) / height, px, py)
                    r += c[0]; g += c[1]; b += c[2]
            k = ss * ss
            row += bytes((int(r / k), int(g / k), int(b / k)))
        rows.append(row)
    return png_bytes(width, height, rows)


# ----------------------------- Обложка -----------------------------

def cover_fn(w, h):
    # фон: небо + море
    HORIZON = 0.60
    def cliff_y(x):
        return 1.17 - 0.75 * smooth(0.40, 1.08, x) + 0.010 * math.sin(x * 60) + 0.007 * math.sin(x * 23 + 1)
    def make(x, y, px, py):
        # --- небо ---
        if y < HORIZON:
            t = y / HORIZON
            sky = mix(hx("0b1630"), hx("31456b"), smooth(0.0, 0.62, t))
            sky = mix(sky, hx("e8915f"), smooth(0.62, 1.0, t) * 0.92)
            # солнце у горизонта
            d = math.hypot((x - 0.5) * (900 / 600), (y - (HORIZON - 0.035)) * 1.0)
            glow = max(0.0, 1.0 - d / 0.42)
            sky = mix(sky, hx("ffb877"), 0.55 * glow * glow)
            if d < 0.135:
                edge = smooth(0.135, 0.125, d)
                sky = mix(sky, hx("ffe2b0"), edge)
            # звёзды
            rnd = random.Random(7)
            for _ in range(70):
                sx = rnd.random(); sy = rnd.random() * 0.48; br = rnd.uniform(0.4, 1.0); r = rnd.choice((0.0025, 0.003, 0.004))
                if math.hypot((x - sx) * 1.5, y - sy) < r:
                    sky = mix(sky, (255, 244, 224), br * (1 - sy / 0.7))
            col = sky
        else:
            # --- море ---
            t = (y - HORIZON) / (1 - HORIZON)
            sea = mix(hx("d98a5e"), hx("2a3a5c"), smooth(0.0, 0.35, t))
            sea = mix(sea, hx("0d1626"), smooth(0.3, 1.0, t))
            # блик от солнца
            colw = 0.07 + 0.12 * t
            refl = max(0.0, 1.0 - abs(x - 0.5) / colw)
            ripple = 0.5 + 0.5 * math.sin(y * 150 + math.sin(x * 17 + y * 30) * 2.2)
            sea = mix(sea, hx("ffc98e"), refl * refl * (0.35 + 0.4 * ripple) * (1 - t * 0.55))
            # волны
            wave = math.sin((x * 18 + y * 42) * 2.6) * 0.5 + 0.5
            sea = mix(sea, (255, 255, 255), 0.035 * wave * (1 - t * 0.6))
            col = sea

        # --- скала справа ---
        cliff = cliff_y(x)
        if y > cliff:
            rock = hx("111722")
            # лёгкая подсветка края
            edge = smooth(0.018, 0.0, y - cliff)
            rock = mix(rock, hx("c97a55"), edge * 0.45)
            if math.hypot((x - 0.80) * 1.5, (y - 0.50) * 1.0) < 0.17 and y > 0.44:
                rock = mix(rock, hx("3a2f3c"), 0.35)
            col = rock

        # --- маяк ---
        bx = 0.80
        base_y = cliff_y(bx) + 0.004
        top_y = base_y - 0.215
        if top_y < y < base_y:
            tt = (base_y - y) / (base_y - top_y)   # 0 у основания, 1 у фонаря
            half = 0.036 - 0.014 * tt
            if abs(x - bx) < half:
                body = hx("f4ead8")
                if 0.16 < tt < 0.30 or 0.56 < tt < 0.70:
                    body = hx("c2542f")
                # объём: тень справа
                body = mix(body, (40, 30, 40), clamp((x - bx) / half) * 0.22)
                col = body
            # галерея
            if base_y - 0.30 < y < top_y and abs(x - bx) < 0.050:
                col = hx("1b1f2b")
            # фонарь
            if top_y - 0.058 < y < top_y and abs(x - bx) < 0.032:
                glass = mix(hx("ffe7a8"), hx("ffb347"), clamp((top_y - y) / 0.058) * 0.4)
                col = glass
                if abs(abs(x - bx) - 0.032) < 0.006:
                    col = hx("1b1f2b")
            # крыша
            if top_y - 0.125 < y < top_y - 0.058:
                rt = (top_y - 0.058 - y) / 0.067
                if abs(x - bx) < 0.040 * (1 - rt) + 0.002:
                    col = hx("161b28")
            # шпиль
            if top_y - 0.16 < y < top_y - 0.125 and abs(x - bx) < 0.004:
                col = hx("161b28")
        # сияние фонаря
        dl = math.hypot((x - bx) * 1.5, y - (top_y - 0.03))
        if dl < 0.22 and y < base_y + 0.02:
            glow = (1 - dl / 0.22) ** 2.2
            col = mix(col, hx("ffd98f"), glow * 0.62)

        # виньетка и мягкая рамка
        vx = abs(x - 0.5) * 2; vy = abs(y - 0.5) * 2
        vig = clamp((max(vx, vy) - 0.72) / 0.34)
        col = mix(col, (6, 8, 14), vig * 0.45)
        # зерно
        noise = ((px * 12345 + py * 67891) % 1000) / 1000.0 - 0.5
        return (clamp(col[0] / 255 + noise * 0.012) * 255, clamp(col[1] / 255 + noise * 0.012) * 255, clamp(col[2] / 255 + noise * 0.012) * 255)
    return make


def make_cover():
    fn = cover_fn(None, None)
    return render(600, 900, 2, fn)


# ----------------------------- Иллюстрация «карта» -----------------------------

def make_illustration():
    rnd = random.Random(11)
    dots = [(rnd.random(), rnd.random() * 0.5 + 0.25) for _ in range(26)]

    def fn(x, y, px, py):
        paper = hx("f2e6cd")
        # текстура бумаги
        paper = mix(paper, hx("e3d2b3"), 0.35 * (0.5 + 0.5 * math.sin(x * 70 + math.sin(y * 30) * 2)))
        col = paper
        # рамка
        in_frame = 0.035 < x < 0.965 and 0.05 < y < 0.95
        border = (abs(x - 0.045) < 0.004 or abs(x - 0.955) < 0.004) and 0.06 < y < 0.94
        border = border or ((abs(y - 0.06) < 0.006 or abs(y - 0.94) < 0.006) and 0.045 < x < 0.955)
        if border:
            col = hx("6b4a2f")
        # море: горизонтальная штриховка
        if 0.10 < x < 0.55 and 0.12 < y < 0.88:
            wave = math.sin((x * 26 + y * 60)) * 0.5 + 0.5
            if (y * 150) % 1 < 0.35 and wave > 0.35:
                col = mix(col, hx("7d9bb0"), 0.65)
        # остров
        ix, iy = 0.66, 0.46
        d = math.hypot((x - ix) / 0.20, (y - iy) / 0.115) + 0.07 * math.sin(x * 40 + y * 27)
        if d < 1.0:
            land = mix(hx("cfe0b0"), hx("a9c48a"), clamp((y - 0.36) / 0.24))
            col = land
            if d > 0.93:
                col = hx("5f7a55")
        # маяк на острове
        bx = 0.665
        base_y = 0.475; top_y = 0.335
        if top_y < y < base_y:
            tt = (base_y - y) / (base_y - top_y)
            half = 0.016 - 0.006 * tt
            if abs(x - bx) < half:
                col = hx("c2542f") if (0.3 < tt < 0.5 or tt > 0.82) else hx("fff7ea")
            if abs(x - bx) < 0.022 and top_y - 0.012 < y < top_y:
                col = hx("2b2f3a")
            if abs(x - bx) < 0.018 and top_y - 0.045 < y < top_y - 0.012:
                col = hx("f2b13c")
            if abs(x - bx) < 0.016 * (1 - (top_y - 0.045 - y) / 0.04) and top_y - 0.085 < y < top_y - 0.045:
                col = hx("2b2f3a")
        # пунктирный маршрут от левого нижнего угла к острову
        t = clamp((x - 0.17) / (0.56 - 0.17))
        if 0.17 < x < 0.56:
            ry = 0.78 - 0.17 * t - 0.07 * math.sin(t * math.pi)
            if abs(y - ry) < 0.006 and (t * 16) % 1 < 0.55:
                col = hx("8b3a2a")
            if (x - 0.17) ** 2 + (y - 0.78) ** 2 < 0.0012:
                col = hx("8b3a2a")
        # крестик у берега
        if abs((x - 0.70) + (y - 0.76)) < 0.010 and 0.68 < x < 0.72 and 0.74 < y < 0.78:
            col = hx("8b3a2a")
        if abs((x - 0.70) - (y - 0.76)) < 0.010 and 0.68 < x < 0.72 and 0.74 < y < 0.78:
            col = hx("8b3a2a")
        # компас
        cx, cy = 0.84, 0.22
        dc = math.hypot((x - cx) * 1.6, y - cy)
        if abs(dc - 0.085) < 0.006:
            col = hx("6b4a2f")
        if (abs(x - cx) * 1.6 + abs(y - cy) < 0.055) and (abs(x - cx) * 1.6 + abs(y - cy) > 0.018 or (x - cx) * 1.6 < 0 and abs(y - cy) < 0.05 and abs(x - cx) * 1.6 < abs(y - cy) * 0.35):
            col = hx("8b3a2a")
        return col
    return render(480, 300, 2, fn)


# ----------------------------- Текст книги -----------------------------

TITLE = "Маяк на краю карты"
AUTHOR_FIRST = "Анна"
AUTHOR_LAST = "Ветрова"

BODY_MAIN = """
    <title><p>Маяк на краю карты</p></title>
    <epigraph>
      <p>Карты врут только в одном: они всегда показывают край — даже тогда, когда его нет.</p>
      <text-author>Из записной книжки смотрителя</text-author>
    </epigraph>
    <section>
      <title><p>Глава первая. Письмо без обратного адреса</p></title>
      <p>Письмо пришло в конце октября, когда в городе уже второй день шёл дождь, а окна кофейни на углу запотели так, что сквозь них не было видно ни прохожих, ни вывески напротив. Марта перевернула конверт: марка старая, с маяком, штемпель неразборчив, обратного адреса нет. Внутри лежал сложенный вчетверо лист плотной бумаги и ключ — тяжёлый, тёмный, с бороздками на головке.</p>
      <p>«Если вы читаете это письмо, значит, карта всё-таки дошла, — писал незнакомый почерк. — Маяк на мысе Соляном стоит без смотрителя уже третий год. Я обещал вернуться и не смог. В доме остались книги, журналы наблюдений и старая лампа. Приезжайте, если захотите. Дорога одна: до конечной остановки, потом вдоль берега до белой скалы».</p>
      <p>Марта не знала, кто мог отправить ей это письмо. Отец умер зимой, и после него остались только коробки с фотографиями да привычка записывать в блокнот названия птиц, которых она видела по дороге на работу. Маяк, однако, был ей знаком — она видела его во сне всякий раз, когда не могла уснуть: белую башню на тёмном мысу и свет, который описывает круг и возвращается.</p>
      <p>Она положила ключ в карман пальто и в ту же ночь купила билет.</p>
    </section>
    <section>
      <title><p>Глава вторая. Смотритель</p></title>
      <p>Автобус до конечной остановки ходил дважды в день. Водитель, пожилой мужчина в вязаной шапке, посмотрел на Марту с удивлением и сказал, что на Соляном мысе зимой живут только чайки да ветер. Когда она вышла, берег встретил её запахом водорослей и таким громким шумом прибоя, что собственные мысли приходилось почти выкрикивать.</p>
      <p>Дом смотрителя стоял у подножия башни — низкий, каменный, с черепичной крышей, потемневшей от соли. Дверь открылась с первого поворота ключа. Внутри пахло пылью и сушёными травами, на столе лежала раскрытая тетрадь, будто хозяин вышел только что и вот-вот вернётся. На первой странице аккуратным почерком было выведено: «Сегодня море цвета старого серебра. Ветер северо-западный, шесть баллов. Зажёг огонь в семнадцать сорок».</p>
      <cite>
        <p>«Маяк — это не башня и не лампа. Это обещание, которое даёшь каждую ночь: пока я горю, ты найдёшь дорогу».</p>
        <text-author>Запись № 412</text-author>
      </cite>
      <section>
        <title><p>Ночная смена</p></title>
        <p>К вечеру ветер стих. Марта поднялась по винтовой лестнице наверх, в фонарную комнату, где стекло было таким чистым, что казалось воздухом. Внизу волны лениво перебирали камни. Она нашла на полке коробок со спичками и зажгла лампу, как было написано в тетради, — в семнадцать сорок.</p>
        <p>Свет разлился по комнате тёплым золотом, и в тот же миг где-то далеко, у самого горизонта, вспыхнула крошечная точка. Один раз. Второй. Марта приложила ладонь к стеклу. Точка мигнула ещё несколько раз и медленно поползла в сторону берега.</p>
        <p>Она просидела в фонарной комнате до рассвета, записывая в тетрадь всё, что видела, и впервые за долгое время ей не хотелось спать.</p>
      </section>
    </section>
    <section>
      <title><p>Глава третья. Стихи в журнале</p></title>
      <p>Утром Марта разобрала книги. Среди томов по навигации и справочников по птицам нашёлся тонкий журнал в мягкой обложке, исписанный стихами<sup><a l:href="#n1" type="note">1</a></sup>. Некоторые строки были перечёркнуты, другие обведены дважды.</p>
      <poem>
        <title><p>На краю</p></title>
        <stanza>
          <v>Ты говоришь: за морем нет дороги,</v>
          <v>и карта рвётся там, где кончен свет.</v>
          <v>А я смотрю, как пенный вал о пороги</v>
          <v>кладёт на камни звёздный свой ответ.</v>
        </stanza>
        <stanza>
          <v>Пускай маяк — всего лишь тень на скалах,</v>
          <v>пускай ему не верит ни один</v>
          <v>корабль, уставший странствовать в туманах, —</v>
          <v>он всё-таки горит. Он всё-таки один.</v>
        </stanza>
        <text-author>Из журнала наблюдений, 1987</text-author>
      </poem>
      <p>На последней странице журнала кто-то нарисовал карту: берег, остров, кривой пунктир маршрута и маленький крестик возле бухты. «Здесь мы нашли лодку», — было приписано внизу.</p>
    </section>
    <section>
      <title><p>Глава четвёртая. Возвращение</p></title>
      <p>Она прожила на мысе три недели. Научилась отличать северо-западный ветер от южного, заваривать чай на спиртовке и зажигать огонь ровно в семнадцать сорок<sup><a l:href="#n2" type="note">2</a></sup>. Каждую ночь мимо проходили огни — медленные, красные и белые, — и каждая ночь казалась ей немного длиннее предыдущей.</p>
      <image l:href="#map.png"/>
      <p>В последний вечер Марта достала конверт и ещё раз перечитала письмо. Теперь она знала, кто его написал: почерк совпадал с записями в тетради. На обороте листа, там, где бумага была особенно плотной, проступали вдавленные буквы — след от другого письма, написанного поверх.</p>
      <p>«Вернитесь, когда захотите, — прочитала она. — Ключ всё равно ваш».</p>
      <p>Утром она погасила лампу, заперла дверь и пошла вдоль берега к автобусу. Точка на горизонте больше не мигала, но Марта знала: она вернётся.</p>
    </section>
"""

BODY_NOTES = """
    <title><p>Примечания</p></title>
    <section id="n1">
      <title><p>1</p></title>
      <p>Журнал наблюдений — тетрадь, в которой смотрители маяка записывали погоду, время включения и выключения огня, а также всё, что показалось им важным.</p>
    </section>
    <section id="n2">
      <title><p>2</p></title>
      <p>Время зажжения огня меняется вместе с продолжительностью светового дня: летом маяк включают позже, зимой — раньше.</p>
    </section>
"""

ANNOTATION = ("Небольшая повесть о старом маяке на Соляном мысе, письме без обратного адреса "
              "и о том, как одно обещание, данное каждую ночь, возвращает человека домой. "
              "Это демонстрационная книга встроенной библиотеки: она создана для проверки чтения, "
              "оглавления, закладок и заметок.")


def build_fb2(cover_png, map_png):
    b64c = base64.b64encode(cover_png).decode("ascii")
    b64m = base64.b64encode(map_png).decode("ascii")
    return f'''<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description>
    <title-info>
      <genre>prose_contemporary</genre>
      <author>
        <first-name>{AUTHOR_FIRST}</first-name>
        <last-name>{AUTHOR_LAST}</last-name>
      </author>
      <book-title>{TITLE}</book-title>
      <annotation><p>{ANNOTATION}</p></annotation>
      <date value="2026-12-01">2026</date>
      <coverpage><image l:href="#cover.png"/></coverpage>
      <lang>ru</lang>
      <src-lang>ru</src-lang>
      <sequence name="Маленькие истории" number="1"/>
    </title-info>
    <document-info>
      <author><nickname>Страница</nickname></author>
      <program-used>Страница — демо-генератор</program-used>
      <date value="2026-12-01">2026-12-01</date>
      <id>demo-lighthouse-0001</id>
      <version>1.0</version>
    </document-info>
  </description>
  <body>{BODY_MAIN}</body>
  <body name="notes">{BODY_NOTES}</body>
  <binary id="cover.png" content-type="image/png">{b64c}</binary>
  <binary id="map.png" content-type="image/png">{b64m}</binary>
</FictionBook>
'''


def main():
    cover = make_cover()
    illus = make_illustration()
    fb2 = build_fb2(cover, illus)
    with open(os.path.join(ASSETS, "sample.fb2"), "w", encoding="utf-8", newline="\n") as f:
        f.write(fb2)
    print("sample.fb2:", len(fb2.encode("utf-8")), "bytes; cover:", len(cover), "map:", len(illus))


if __name__ == "__main__":
    main()
