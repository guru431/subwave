# Микшер Liquidsoap

Перед правкой [radio.liq](radio.liq) прочти [цепочку обработки](../docs/internals/liquidsoap.md#pipeline) и [протокол обмена](../docs/internals/architecture.md#file-exchange).

- `on_metadata` остаётся на `music_meta` до `cross`. После сведения события дублируются. У джинглов, подложек и пауз свои маркеры.
- В `thread.run` перехватывай исключения, иначе поток остановится навсегда. Каждой атомарной записи нужен `temp_dir` на томе состояния и свой `ensure_tmp_dir`.
- Сохраняй [порядок подтверждений](../docs/internals/liquidsoap.md#markers-and-queues). При паузе голос идёт в `voice_queue`. Подтверждай принятие только после `push`, начало — по первому сэмплу.
- [Защита от тишины](../docs/internals/liquidsoap.md#continuity) стоит после `cross` до любого `add`. Переключай источник сразу, наращивай уровень плавно. Проверяй содержимое ответа `subhttp:` даже при HTTP 200.
- [Переходы](../docs/internals/liquidsoap.md#transitions) используют полную длину буфера `cross` для обоих фейдов. При `liq_show_fade` отключай эффекты по обе стороны стыка.
- Приглушение через `smooth_add`. `p` задаёт остаток музыки, для `voice` это 0.22, для `intro` 0.30 по умолчанию. Сохрани обязательный MP3.

## Проверка
- После изменения `radio.liq` в локальном dev из корня выполни `docker compose -f docker-compose.dev.yml restart broadcast`.
  Настройки `liquidsoap_*.txt` читаются при запуске.
- В образе исходники запечены. [Пересборка и проверка звука](../docs/deployment.md#rebuilds) нужны при изменении образа.
