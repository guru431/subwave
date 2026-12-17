# radio · форк SUB/WAVE

Один эфир Icecast для всех слушателей. Контроллер выбирает музыку и готовит реплики, Liquidsoap сводит звук. [Схема](README.ru.md#архитектура) и [состав форка](station/README.md).

## Границы работы
- Ветка форка — `main`. Сохраняй `station/`, локальные правила, хвост `.gitignore` и `.gitattributes`.
  Эталон `ru-1.8.0` не меняй. Тег апстрима `perminder-klair/subwave` вливай через `git merge vX.Y.Z` без rebase по [порядку переноса](station/docs/controller-changes.md#обновление-апстрима).
- Корневые инструкции меняй только по прямому запросу. Не правь `.claude/skills/` и конфигурацию MCP апстрима.
  Исключение для навыков — реальный дефект, блокирующий CI публикации ([SC2259](.claude/rules/radio.md#исключение-sc2259)). Когда апстрим устранит ошибку, бери его версию.
- Фичи и исправления оформляй как `feat(controller)`, `fix(controller)` или аналогично для `web`.
  Обновляй раздел изменённой фичи в [контроллере](station/docs/controller-changes.md) или [вебе](station/docs/web-changes.md). Одной записи в `port-X.Y.md` недостаточно.
- Обычные PR в апстрим направляй в `develop`. Для [релиза](CONTRIBUTING.md#pull-requests) действуют отдельные правила.
- Push, публикация, выкладка и управление живым эфиром требуют соответствующего запроса.
  До простоя, удаления данных, изменения доступа или разрешения конфликта с чужой работой получи подтверждение. [Границы операций](station/docs/deploy.md#перед-изменением-станции).
- Публикация на GitHub только через `bash <_boss>/cron/github-push.sh radio <ветка>`. Обезличивай каждый коммит и сообщение. Хуки `.git/hooks/` (`pre-commit`, `commit-msg`, `pre-push`) не обходи (`--no-verify` запрещён).
- Реальные адреса, домены, пути установки, учётки и имена дикторов заменяй плейсхолдерами.
  Вне Git остаются `CLAUDE.local.md`, `.env`, `.sanitize-map.json`, `.sanitize-patterns`, эталоны голосов (`*.wav`) и транскрипты. Не публикуй диагностику станции.
- На публичном домене `/admin` закрыт даже для LAN. Админка доступна на внутреннем HTTPS-хосте.
  `/room/admin` и `/api/*` вне [списка плеера](station/deploy/apache-fm.conf.example) доступны только из частных сетей. Сохраняй проверку `requireAdmin`.
- На хосте станции запрещены отдельные `node`, `tsc` и `npm ci` из-за нехватки памяти.
  Сборка под [сторожем памяти](station/tools/guarded.sh), тесты контроллера в образе. Не редактируй временный клон вручную.

## Перед изменениями
- Для очереди и речи читай [правила контроллера](controller/AGENTS.md) и [эфир](docs/internals/broadcast.md), для подбора и заказов — [музыка](docs/internals/music.md), для настроек — [схемы](docs/internals/schemas.md).
- Для обмена через общий `state/` читай [файлы и их владельцев](docs/internals/architecture.md), для сведения — [Liquidsoap](liquidsoap/AGENTS.md), для Icecast, анализатора и томов — [инфраструктура](docs/internals/infrastructure.md).
- Для плеера, админки и мобильного клиента — [web](web/AGENTS.md) и [app](app/AGENTS.md). Для служб форка — [station](station/AGENTS.md) и соответствующий раздел [граблей станции](station/docs/station-pitfalls.md).
- Музыка не должна останавливаться при сбое LLM или TTS. Не добавляй слушателям перемотку или пропуск треков. Блокировки обязательны и для заказов. Сохраняй поведение старых настроек при обновлении.

## Команды и готовность
Команды из корня на рабочей машине, Node 22 как в CI. Для зависимостей запускай `npm ci` в нужных пакетах. [Подготовка dev и отличия от продакшена](docs/deployment.md#development).
- Локально с корневым `.env` — `docker compose -f docker-compose.dev.yml up -d`, отдельно `npm --prefix web run dev`.
- Сборка dev-образов — `docker compose -f docker-compose.dev.yml build`, с запуском — `npm run rebuild`. Сборка веба — `npm --prefix web run build`.
- Для [CLI](cli/README.md) из клона — `npm start`, мастер — `npm run setup`. Корневой `npm run dev` тоже открывает мастер.
- Линтер и проверка типов — `npm --prefix controller run lint`, `npm --prefix web run lint`, `npm --prefix mcp-subwave run lint`. Для MCP нужны зависимости контроллера.
- Станция — `(cd station && python -m pytest)` в Bash, бюджет 60 с. Веб форка — `npx tsx --tsconfig web/tsconfig.json --test web/lib/*.test.ts`. [Зависимости и режимы](station/README.md#как-тестировать).
- Контроллер — `npm --prefix controller test -- picker` для фильтра по имени, `npm --prefix controller test` перед push изменений контроллера.
  На станции через SSH — `bash station/run-tests.sh --patch` или `bash station/run-tests.sh`, ограничения см. в [описании раннера](station/README.md#как-тестировать).
- По изменённым источникам запускай `npm --prefix controller run gen:schemas`, `npm --prefix controller run gen:themes` и `npm --prefix cli run embed-assets`. [Входы и сверка CI](CONTRIBUTING.md#generated-files). Не редактируй зеркала вручную.
- Готово, когда профильные проверки прошли, линтер без ошибок, генерация воспроизводима, `git diff --check`, `git diff --cached --check` и `python station/tools/sanitize.py --check FILE...` чисты.
  Укажи пропуски и непроверенное. Не оставляй свои правки ночному автокоммиту, чужие не трогай.
