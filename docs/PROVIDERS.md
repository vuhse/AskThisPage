# Провайдеры ИИ

AskThisPage поддерживает четыре облачных провайдера и собственный OpenAI-совместимый endpoint. Для каждого провайдера ключ, модель и базовый URL хранятся отдельно, поэтому переключение между ними не сбрасывает остальные настройки.

## Встроенные провайдеры

| Провайдер | Тип адаптера | Базовый URL по умолчанию | Модель по умолчанию | Ключ |
| --- | --- | --- | --- | --- |
| Google Gemini | `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` | обязателен |
| OpenAI | `openai-compatible` | `https://api.openai.com/v1` | `gpt-4.1-mini` | обязателен |
| Anthropic Claude | `anthropic` | `https://api.anthropic.com` | `claude-sonnet-4-5-20250929` | обязателен |
| DeepSeek | `openai-compatible` | `https://api.deepseek.com` | `deepseek-chat` | обязателен |
| Custom OpenAI-compatible API | `openai-compatible` | задаётся вручную | задаётся вручную | необязателен |

### Google Gemini

- Адаптер: `src/background/providers/gemini.js`.
- Запрос: `POST {baseUrl}/models/{model}:generateContent`, ключ в заголовке `x-goog-api-key`.
- Поддерживаемые модели в подсказках: `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.5-flash-lite`.
- Ключ можно получить в [Google AI Studio](https://aistudio.google.com/app/apikey).

### OpenAI

- Адаптер: `src/background/providers/openai.js`.
- Запрос: `POST {baseUrl}/chat/completions`, заголовок `Authorization: Bearer {apiKey}`.
- Модели в подсказках: `gpt-4.1-mini`, `gpt-4.1`, `gpt-4o-mini`, `o4-mini`.
- Ключ создаётся на [platform.openai.com](https://platform.openai.com/api-keys).

### Anthropic Claude

- Адаптер: `src/background/providers/anthropic.js`.
- Запрос: `POST {baseUrl}/v1/messages` (если базовый URL уже заканчивается на `/v1`, используется `{baseUrl}/messages`).
- Заголовки: `x-api-key`, `anthropic-version`.
- Модели в подсказках: `claude-sonnet-4-5-20250929`, `claude-haiku-4-5-20251001`, `claude-opus-4-1-20250805`.
- Ключ создаётся в [Anthropic Console](https://console.anthropic.com/settings/keys).

### DeepSeek

- Использует OpenAI-совместимый адаптер: `POST {baseUrl}/chat/completions`.
- Базовый URL: `https://api.deepseek.com`.
- Модели в подсказках: `deepseek-chat`, `deepseek-reasoner`.
- Ключ создаётся на [platform.deepseek.com](https://platform.deepseek.com/api_keys).

### Custom OpenAI-compatible API

Подходит для локальных и сторонних серверов, реализующих `POST /chat/completions` в формате OpenAI (например, совместимые шлюзы, vLLM, Ollama с OpenAI-совместимым слоем, OpenRouter и т. п.).

- Обязательны базовый URL (абсолютный `http://` или `https://`) и имя модели.
- API-ключ можно не указывать, если сервер не требует авторизации; если указан, отправляется как `Authorization: Bearer {apiKey}`.
- Если базовый URL не содержит `/v1`, укажите полный префикс, например `https://host.example/v1`: адаптер добавляет только `/chat/completions`.

## Проверка подключения

На странице настроек кнопка **Проверить подключение** отправляет минимальный запрос (`ping`) без инструментов и без содержимого страницы. Проверяются:

- наличие обязательных полей и корректность URL;
- доступность API;
- валидность ключа и модели.

Результат показывает модель, провайдера и задержку ответа. Тест подключения использует тот же service worker и не требует открытой вкладки.

## Инструменты и провайдеры

Все адаптеры получают единый набор инструментов (`get_page_context`, `find_on_page`, `scroll_page`, `click_element`, `type_text`, `select_option`, `press_key`, `navigate`) и возвращают унифицированные события:

- `status` — этап работы;
- `tool_start` / `tool_result` — вызов и результат инструмента;
- `confirmation_request` — запрос подтверждения изменяющего действия;
- `done` — финальный текст ответа;
- `error` — ошибка с кодом (`MISSING_API_KEY`, `AUTH`, `RATE_LIMIT`, `QUOTA`, `TIMEOUT`, `NETWORK`, `ABORTED` и др.).

Адаптеры не используют браузерные API и принимают `fetchImpl`, что позволяет тестировать их в Node с подменённым `fetch`.

## Ошибки и лимиты

- HTTP-ошибки классифицируются в `src/background/providers/errors.js` (например, `401/403` → `AUTH`, `429` → `RATE_LIMIT`, `402` или сообщения о квоте → `QUOTA`, `404` → `MODEL_NOT_FOUND`).
- Ответы об ошибках провайдера сокращаются и показываются в интерфейсе с понятным кодом.
- Запрос можно отменить кнопкой остановки в боковой панели; отмена прерывает `AbortController` и ожидающие подтверждения.
- Число шагов агента ограничивается настройкой `maxSteps` (по умолчанию 8, максимум 16).
