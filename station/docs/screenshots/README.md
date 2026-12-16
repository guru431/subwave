# AI Radio screenshots · Скриншоты AI радио

[English overview](../../../README.md) · [Русское описание](../../../README.ru.md)

The same song is playing in three versions of the web player. Classic shows the Russian interface and the listener features added by this fork. Platter and Unit SW-9 show two other layouts the station operator can select.

На снимках трёх вариантов веб-плеера звучит одна и та же песня. В Classic видны русский интерфейс и функции для слушателей, добавленные в этом форке. Platter и Unit SW-9 показывают два других варианта оформления, которые может выбрать владелец станции.

## Player · Плеер

| Screen / Экран | What to look for / Что показано |
| --- | --- |
| [Classic](player.webp) | Cover art, song details, DJ introduction and live spectrum / Обложка, сведения о песне, подводка ведущей и спектр звука |
| [Request / Заказ](request.webp) | Studio, live and acoustic recordings of “Маяки” / Студийная, концертная и акустическая версии «Маяков» |
| [Timeline / Лента](timeline.webp) | A listener request, the queue and recent songs / Заказ слушательницы, очередь и история эфира |
| [Platter](platter.webp) | Turntable with the Vinyl theme / Проигрыватель в теме Vinyl |
| [Unit SW-9](unit.webp) | Receiver with the Classic Dark theme / Радиоприёмник в теме Classic Dark |
| [Mobile player / Плеер на телефоне](player-mobile.webp) | Playback controls and track actions / Управление эфиром и действия с треком |
| [Mobile chat / Чат на телефоне](chat-mobile.webp) | Listener messages and notification switch / Переписка слушателей и настройка уведомлений |

## Console and library · Панель управления и медиатека

These four examples are existing SUB/WAVE screenshots. They have their own station and library data. The capture script below only records the player.

Эти четыре примера взяты из галереи SUB/WAVE. На них другая станция со своей коллекцией. Скрипт ниже снимает только плеер.

| Screen / Экран | What to look for / Что показано |
| --- | --- |
| [Dashboard / Пульт](../../../web/public/screenshots/admin-dash.webp) | Queue, listener count and DJ log / Очередь, число слушателей и журнал ведущего |
| [Shows / Передачи](../../../web/public/screenshots/admin-shows.webp) | Weekly schedule / Сетка вещания на неделю |
| [Library / Медиатека](../../../web/public/screenshots/admin-library.webp) | Tagging progress and track list / Ход разметки и список треков |
| [Observatory / Карта коллекции](../../../web/public/screenshots/observatory.webp) | Genre clusters and library statistics / Группы треков по жанрам и статистика коллекции |

## Reproduce

The [capture script](../../tools/capture_screenshots.py) opens `/listen` at **1440 × 900** and **390 × 844** (touch emulation). Playwright supplies a fictional catalogue, cover, DJ and conversation. The spectrum responds to [local audio](../../../sounds/bed.mp3). Chromium captures the viewport directly as WebP. The [station icon](icon.png) comes from `/icons/192`.

[Скрипт съёмки](../../tools/capture_screenshots.py) открывает `/listen` в окнах **1440 × 900** и **390 × 844** (с эмуляцией касаний). Playwright подставляет вымышленную коллекцию, обложку, ведущую и переписку. Спектр строится по [локальному аудио](../../../sounds/bed.mp3). Chromium сохраняет окно в WebP. [Значок станции](icon.png) загружается с `/icons/192`.

Use a development checkout with Node.js, Python and Edge. From the repository root, start the web app in PowerShell. Next.js may regenerate files under `web/` during development.

В рабочей копии для разработки понадобятся Node.js, Python и Edge. Из корня репозитория запустите веб-приложение в PowerShell. В режиме разработки Next.js может обновить служебные файлы в `web/`.

```powershell
Set-Location web
npm ci
$env:CONTROLLER_INTERNAL_URL = 'http://127.0.0.1:7791'
$env:NEXT_PUBLIC_API_URL = '/api'
$env:NEXT_PUBLIC_STREAM_URL = '/stream.mp3'
node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 7793
```

Run the capture in another terminal from the repository root. No running station, Navidrome account or model is needed.

Во втором терминале из корня репозитория запустите съёмку. Действующая станция, учётная запись Navidrome и модель не нужны.

```powershell
python -m pip install playwright
python station/tools/capture_screenshots.py --channel msedge
```

Use `--channel chrome` for Chrome or omit the option after `python -m playwright install chromium`. Pass `--output output/preview` to try the script without replacing the gallery.

Для Chrome укажите `--channel chrome`. Для Chromium выполните `python -m playwright install chromium` и опустите параметр `--channel`. Чтобы сохранить пробные кадры отдельно, добавьте `--output output/preview`.
