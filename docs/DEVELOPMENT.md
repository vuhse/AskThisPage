# Разработка и проверки

## Требования

- Node.js 20+ (проверено на 24.24.0) — только для запуска тестов, runtime-зависимостей нет.
- Python 3.11+ (проверено на 3.15.3) — для тестов, скриптов проверки и генерации иконок. Используется только стандартная библиотека плюс `pytest`.
- Опционально: Edge, Chrome или Chromium для headless-смоук-теста страниц расширения.

## Окружение

Рекомендуется держать Python-зависимости в виртуальном окружении:

```powershell
# Windows PowerShell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
```

```bash
# POSIX
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
```

Node можно установить системно или положить портативную сборку в `.venv/node/node-*/`. Скрипт `scripts/run_checks.py` ищет `node` в переменной `NODE`, затем в `PATH`, затем в `.venv/node`.

## Запуск тестов

```powershell
# только JavaScript (Node test runner)
.\.venv\node\node-v24.24.0-win-x64\node.exe --test tests/js/*.test.mjs

# только Python
.\.venv\Scripts\python.exe -m pytest

# всё сразу (Node + pytest)
.\.venv\Scripts\python.exe scripts\run_checks.py

# только одна часть
.\.venv\Scripts\python.exe scripts\run_checks.py --js-only
.\.venv\Scripts\python.exe scripts\run_checks.py --python-only
```

В `package.json` также есть npm-скрипты:

```bash
npm test              # node --test tests/js/*.test.mjs
npm run check         # python scripts/run_checks.py
npm run check:browser # python scripts/run_browser_checks.py
```

Node-тесты не требуют установки пакетов: используются встроенные `node:test`, `node:assert/strict` и `node:vm`. Content scripts загружаются в `vm` с минимальными фейковыми DOM/Chrome API; провайдеры тестируются с внедрённым `fetchImpl`.

## Browser smoke test

```powershell
.\.venv\Scripts\python.exe scripts\run_browser_checks.py
.\.venv\Scripts\python.exe scripts\run_browser_checks.py --browser "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

Скрипт:

1. запускает Edge/Chromium в headless-режиме с временным профилем и загруженным распакованным расширением;
2. ждёт появления target сервис-воркера `src/background/service-worker.js` в DevTools и получает ID расширения;
3. открывает `options.html`, `popup.html` и `panel.html` через `--dump-dom` и проверяет, что скрипты выполнились, локализация применилась, а быстрые действия отрисованы.

Если браузер не найден, проверка выводит `SKIP` и завершается успешно. Флаги `--require-browser` или `--browser путь` делают отсутствие браузера ошибкой.

## Генерация иконок

Иконки `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` и `icon.svg` генерируются без Pillow и других зависимостей:

```powershell
.\.venv\Scripts\python.exe scripts\generate_icons.py
.\.venv\Scripts\python.exe scripts\generate_icons.py --out dist/icons
```

Генератор использует SDF-геометрию и 4×4 суперсэмплинг. Python-тесты проверяют CRC, размеры, RGBA-структуру и воспроизводимость PNG, а также соответствие `icon.svg` шаблону.

## Сборка пакета расширения

```powershell
.\.venv\Scripts\python.exe scripts\package_extension.py
.\.venv\Scripts\python.exe scripts\package_extension.py --out dist\askthispage.zip --json
```

Скрипт собирает воспроизводимый ZIP (фиксированные даты и права файлов, сортировка записей) только из runtime-файлов: `manifest.json`, `icons/`, `_locales/`, `src/` и `LICENSE`. Тесты, документация, скрипты, `package.json`, `pyproject.toml` и служебные файлы в пакет не попадают. По умолчанию архив создаётся в `dist/askthispage-<версия из manifest>.zip`.

Для локальной проверки распакуйте архив и загрузите папку через «Загрузить распакованное расширение» в режиме разработчика. Для публикации ZIP прикладывается к релизу или загружается в Chrome Web Store / Edge Add-ons.

## Структура проекта

```
manifest.json               манифест MV3
_locales/{ru,en}/           строки манифеста и Chrome API
icons/                      сгенерированные PNG и SVG
scripts/                    генератор иконок и скрипты проверок
src/background/             service worker, агент, инструменты, провайдеры
src/content/                чтение и действия над страницей
src/panel/                  боковая панель
src/popup/                  popup на иконке
src/options/                страница настроек
src/shared/                 константы, i18n, настройки, Markdown, провайдеры
src/styles/                 общие CSS-токены и базовые стили
tests/js/                   Node-тесты (*.test.mjs)
tests/python/               pytest-тесты (test_*.py)
```

## Соглашения

- Никаких сборщиков и внешних runtime-библиотек: сервис-воркер и страницы расширения — ES-модули, content scripts — классические скрипты, разделяющие `globalThis.__AskThisPage`.
- Общие модули (`src/shared/`) не обращаются к браузерным API на верхнем уровне, чтобы их можно было импортировать в Node-тестах.
- Провайдеры в `src/background/providers/` не используют `chrome.*` и принимают `fetchImpl`/`signal`; это позволяет тестировать их изолированно.
- Все тексты интерфейса добавляются в оба каталога `src/shared/i18n.js` (`ru` и `en`); строки manifest — в `_locales/{ru,en}/messages.json`.
- Новые элементы интерфейса с `id` должны иметь соответствующие ссылки в HTML; тест `tests/js/extension.test.mjs` проверяет это, отсутствие inline-скриптов и разрешение относительных импортов.
- Ключи API никогда не коммитятся и не попадают в экспорт настроек.
- Проверки должны проходить перед слиянием: `python scripts/run_checks.py` и, при наличии браузера, `python scripts/run_browser_checks.py`.

## CI (GitHub Actions)

Workflow `.github/workflows/ci.yml` запускается при push в `main`/`develop`, на pull request и вручную (`workflow_dispatch`):

- **python** — `pytest`, сборка ZIP через `scripts/package_extension.py` и выгрузка архива как artifact `askthispage-extension`;
- **javascript** — `node --test tests/js/*.test.mjs` на Node 20, 22 и 24;
- **browser** — установка Chrome через `browser-actions/setup-chrome`, `python scripts/run_checks.py` и headless-смоук `scripts/run_browser_checks.py --require-browser` с `BROWSER`, указывающим на установленный Chrome.

Секреты в workflow не используются, разрешения ограничены `contents: read`.

## Git-процесс

- Разработка ведётся в отдельных ветках `feat/...`, `fix/...`, `ci/...`.
- Ветки сливаются в `develop` через `--no-ff`, чтобы сохранять историю изменений.
- `main` обновляется только после проверки `develop`.
- Сообщения коммитов — в повелительном/описательном стиле (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
