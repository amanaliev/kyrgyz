# ololo live котормо

Живые субтитры со сцены с переводом в треугольнике кыргызский / русский / английский. Зрители сканируют QR, открывают страницу, приложение ставить не нужно, аккаунт не нужен

## Как работает

Звук с пульта → ноутбук оператора (Chrome, страница /operator) → сервер → распознавание (Soniox для ru+en вперемешку, ElevenLabs для кыргызской речи) → перевод Claude на все три языка → WebSocket → телефоны

- `/` — страница зрителя: сверху оригинал, снизу перевод, язык выбирает сам зритель
- `/#screen` — экран сцены: крупный текст и QR
- `/operator` — пульт: старт/стоп, источник звука, движок распознавания, глоссарий, ручной ввод

## Деплой на Render (10 минут)

1. render.com → New → Blueprint → выбрать этот репозиторий (подхватит render.yaml, регион Frankfurt)
2. Вписать ключи:
   - `ANTHROPIC_API_KEY` — console.anthropic.com
   - `SONIOX_API_KEY` — soniox.com
   - `ELEVENLABS_API_KEY` — elevenlabs.io (нужен только для кыргызских спикеров)
   - `OPERATOR_KEY` — сгенерируется сам, посмотреть в Environment
3. DNS домена: CNAME `translate` → `<сервис>.onrender.com`. HTTPS Render выпустит сам
4. Открыть `https://translate.amanaliev.com/operator`, ввести OPERATOR_KEY, нажать «Старт»

Тариф Starter ($7/мес): на бесплатном сервис засыпает и рвет соединения

## Локально

```
npm install
OPERATOR_KEY=123 ANTHROPIC_API_KEY=... SONIOX_API_KEY=... node server.js
```

## Глоссарий

По строке: `термин = перевод` или `термин = KEEP` (оставить как есть). Термины уходят и в распознавание как подсказки

## Переменные

| Переменная | По умолчанию |
|---|---|
| ANTHROPIC_MODEL | claude-sonnet-5-5 |
| SONIOX_MODEL | stt-rt-v6 |
| ELEVENLABS_MODEL | scribe_v2_realtime |
