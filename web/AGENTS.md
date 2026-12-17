# Веб-плеер и админка

Next.js 16 App Router и Tailwind. Перед работой с экраном читай [маршруты и авторизацию](../docs/internals/web.md#routes) и [изменения форка](../station/docs/web-changes.md).

- [Плеер и скины](../docs/internals/web.md#player) используют `PlayerCore` и `useTuneInGate`. У `<audio>` оставь `ref={attachAudio}` для повторного монтирования. Все запросы к станции идут через `lib/stationClient.ts`.
- `PAGE_SKINS` ограничивает выбор слушателя классическим скином. Сохрани выбор оператора и полный реестр для встраивания. Переводи подписи в месте показа, сохраняя исходные ключи API.
- [Выбор кодека](../docs/internals/web.md#browser-codecs) начинается с MP3. Переход на Opus возможен только при следующем подключении. Учитывай задержку `stream.bufferSeconds` на экранах слушателя.
- Для PWA оставь `manifest` и `og:image` в `<head>` вручную из-за `force-dynamic`. [Проверяй установимость через CDP](../station/docs/station-pitfalls.md#сборка-и-образы).
- Для админки читай [правила кеша](../docs/internals/web.md#admin-queries) и [форм](../docs/internals/web.md#form-controls). Нормализуй в `queryFn`, передавай `signal`, сохраняй выбор уведомлений об ошибке. `fieldAria` задаёт связи доступности. Сортируй представление, сохраняя индексы полей.
- `lib/*.generated.ts` создают [генераторы контроллера](../CONTRIBUTING.md#generated-files). В [next.config.js](next.config.js) оставь `agentRules` и `experimental.agentUpgrade` выключенными, чтобы Next не дописывал инструкции.
  `next-env.d.ts` пишет Next.js. Переход между dev и build меняет пути типов. Не редактируй их вручную и не включай такой шум в коммит.

## Проверки
- В `web/` запускай `npm run dev`, `npm run build` и `npm run lint`. Для [аудита запросов](scripts/audit-admin-query.mjs) — `node scripts/audit-admin-query.mjs` и `node --test scripts/audit-admin-query.test.mjs`.
- Из корня `npx tsx --tsconfig web/tsconfig.json --test web/lib/*.test.ts` запускает тесты библиотеки. Цикл с `|| break` скрывает ошибку.
- После правки формы запускай [verify-forms.py](scripts/verify-forms.py) только с явно разрешённой разрушительной проверкой на изолированном стеке. [Условия запуска](../docs/internals/web.md#form-controls).
- Для закладок и квитанций — [изолированная проверка в Chromium и WebKit](../docs/internals/web.md#listener-checks). Для смены вида скина — [проверка галереи](../docs/internals/web.md#gallery).
