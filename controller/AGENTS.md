# Контроллер

`src/server.ts` поднимает Express, исходники запускаются через tsx. В импортах ESM сохраняй расширения `.js`. Пути ниже от `controller/`.

- Перед правкой маршрутов и авторизации читай [карту модулей](../docs/internals/controller.md#routes-and-middleware). Не обходи `middleware/startup.ts`, `requireAdmin` и единый `util/request-guard.ts`.
- Для очереди сверь [протокол обмена](../docs/internals/architecture.md#file-exchange) и [изменения форка](../station/docs/controller-changes.md). `sent` подтверждает передачу URI. Воспроизведение подтверждает маркер микшера. Запись `next.txt` только через `drainToLiquidsoap()`.
- Для планирования читай [эфир](../docs/internals/broadcast.md) и [смену передачи](../docs/internals/show-boundary-handoffs.md). Сохрани один `talkTick` и единственный слот `_pendingVoice`. В промпт идут прозвучавшие реплики текущей сессии, `djLog` остаётся журналом всей станции.
- Для подбора читай [правила библиотеки](../docs/internals/music.md) и [особенности заказов](../station/docs/station-pitfalls.md#заказы). Используй `getAnnotatedUri`, записывай `genres`. Минимум длины фильтрует выбор, максимум обрезает звук в эфире.
- Для LLM и промптов читай [стратегии и провайдеры](../docs/internals/controller.md#language-models-and-prompts). Используй `llm/sdk.ts` и `llm/internal/provider/capabilities.ts`. Тексты `src/llm/instructions/*.md` проверяет `scripts/instructions.test.ts`.
- Для озвучки читай [диспетчер TTS](../docs/internals/controller.md#speech). Вызывай `tts.speak(text, {kind})`. Сохраняй `rescueForbidden` и в `resolveEngine`, и в `fallbackChain`.
- Перед добавлением настройки сверь [реестр](../docs/internals/schemas.md#patch-registry) и [сохранение](../docs/internals/controller.md#settings). Нужны default, `update()`, явная композиция в `load()`, выдача `GET /settings`, схема и перечень ключей. Проверь `setCache(null)` → `load()`.
- В зеркалируемых схемах единственный разрешённый импорт — `import { z } from 'zod'`. Все имена уникальны для всего зеркала. Код с побочными эффектами оставь в `*-server.ts`.

## Проверки из controller/
- `npm run dev` запускает контроллер отдельно, `npm run lint` проверяет ESLint и типы.
- `npm test -- settings-patch-schema` фильтрует по имени. `npm test` запускает [раннер](scripts/run-tests.ts) последовательно из-за общих БД, окружения и состояния. Для новых `scripts/*.test.ts` предпочитай `node:test`.
- Для изменений в схемах и темах пересобери зеркала [по правилам CI](../CONTRIBUTING.md#generated-files).
