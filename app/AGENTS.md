# Нативный плеер iOS и Android

Отдельный проект Expo SDK 56 и React Native. См. [архитектуру](README.md#architecture) перед изменениями плеера и [проверки на устройствах](docs/TESTING.md) до правок нативной конфигурации.

- Базовый URL задаётся при работе приложения через `StationContext` → `createApi(baseUrl)`. Сохраняй адрес без учётных данных. Пароль хранится в Expo SecureStore, AVPlayer получает явный заголовок.
- [Выбор формата](src/lib/streamFormat.ts) зависит от флагов станции и декодера платформы. По умолчанию и для Cast — MP3. AAC поддерживают обе платформы, Opus и FLAC доступны только на Android. Не объявляй поддержку Android Auto ([решение по публикации](README.md#stack)). У `service.ts` только Play, Pause, Stop.
- Обёртка `src/audio/player.ts` изолирует RNTP. New Architecture обязательна для RN 0.85 и Reanimated 4. Сохрани [патч RNTP 4.1.2](patches/react-native-track-player+4.1.2.patch) для двух исходников и `postinstall`, иначе Android падает на первом событии воспроизведения.
- Меняй `app.json`, `assets/` и плагины. `ios/` и `android/` генерируют Expo prebuild и EAS, в Git их не добавляй.
- Live Activity использует `targets/live-activity/` и `modules/live-activity/`. OTA обновит `src/hooks/useLiveActivity.ts`, для SwiftUI нужна новая сборка.
  Сохраняй одинаковые копии `SubwaveLiveAttributes.swift`.

## Команды из app/
- `npm ci`, затем `npm start` для dev client. Локальная сборка и запуск — `npm run android` или `npm run ios` на подходящей машине.
- `npm run lint`, `npm run typecheck` и `npm test`. Тесты сверяют атрибуты Live Activity и хранение учётных данных.
- Перед запрошенной публикацией проверь [условия выпуска](docs/RELEASE.md) и [профили EAS](eas.json).
