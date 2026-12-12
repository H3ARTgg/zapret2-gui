# Импортированные стратегии: Flowseal 2.0

Источник: [Flowseal/zapret-discord-youtube](https://github.com/Flowseal/zapret-discord-youtube),
релиз [2.0.0](https://github.com/Flowseal/zapret-discord-youtube/releases/tag/2.0.0),
пин-коммит `7c8937de28e0cf6534e565f2ee3820450018e7f0` (2026-12-03, «Version bump»).

С версии 2.0 Flowseal перешёл с движка zapret1 (`winws.exe`) на zapret2
(`winws2.exe`, Lua). Встроенные стратегии `flowseal-*` в программе — это
перевод версии 1.10.4 на старый движок, они остаются как есть. Здесь —
официальные стратегии 2.0 под тот же движок zapret2, что и у программы.

## Что здесь лежит

- 24 оригинальных `.bat` из релиза 2.0.0, байт в байт: `general.bat`,
  ALT…ALT14, EXP, FAKE TLS AUTO (×5), SIMPLE FAKE (×3).
- `service.bat.ref` — `service.bat` релиза, только как источник данных для
  транслятора: из него берутся значения режима YouTube WS по умолчанию.
- `blobs.lua.ref` — `lua/blobs.lua` релиза: таблица «имя блоба → файл».
- `LICENSE` релиза: MIT, копирайты bol-van и Flowseal.

Файлы, которых не было в программе, лежат в `bin/` репозитория:
`quic_initial_www_google_com_2.bin`, `quic_initial_www_google_com_3.bin`,
`tls_clienthello_www_google_com_2.bin`, `tls_clienthello_www_google_com_3.bin`
и Lua-скрипты Flowseal `wssize-compensate.lua`, `wssize-retry.lua`,
`quic-upgrade.lua` (байт в байт из релиза). Остальные блобы релиза совпадают
с уже имеющимися по SHA256.

## Как стратегии попадают в программу

Так же, как сборник kinlay0 (см. `../kinlay0/README.md`): транслятор
`../translate.py` один раз переводит .bat в данные Rust-модуля
`src-tauri/src/engine/imported_strategies.rs`. Отличия формата 2.0:

- **Шаблоны.** `--template=i/h` и `--import=i/h` раскрываются на месте:
  в профиль подставляются строки шаблона (исключения `ipset-exclude` и
  `hostlist-exclude`). Для движка это эквивалентно.
- **YouTube WS.** `%YoutubeWSOptions%` и `%YoutubeWSProfile%` заменяются
  значениями режима по умолчанию из `service.bat` (`ws-disorder` — его
  получает свежая установка Flowseal). Это профиль `googlevideows` первым
  в списке (управление размером TCP-окна для `googlevideo.com` через
  `wssize-*.lua`) и глобальные опции `--wf-tcp-empty=1 --ipcache-hostname=1`.
  `--wf-tcp-empty=1` заставляет движок перехватывать пустые ACK — Flowseal
  включает это ради приёма с окном; нагрузка на процессор при больших
  загрузках выше, чем у стратегий без него.
- **Дополнительные Lua.** `quic-upgrade.lua` (4 стратегии) и встроенная
  строка `zero256=…` (EXP) идут после стоковых библиотек.
- **Блобы.** Регистрируются нашим `--blob=name:@file` по таблице из
  `blobs.lua`; встроенные (`--blob=zero4:0x…`) переносятся как есть,
  `fake_default_tls` встроен в сам движок.
- Как и у kinlay0, вырезаются `--wf-*` (корневые фильтры строит супервизор)
  и игровые секции GameFilter.

Обновление на новый релиз Flowseal: заменить файлы этой папки (и новые
блобы/Lua в `bin/`), поправить пин в `../translate.py`, запустить
`python3 translate.py` из `strategies/imported/`.
