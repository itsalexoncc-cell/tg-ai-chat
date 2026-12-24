---
description: Рабочий процесс после правок — подтверждение «Применить» с автоматическим commit и push
---

# Правила работы с репозиторием

1. **Кеш-бастинг**: при изменении файлов в `css/` или `js/` увеличивай параметр версии `?v=...` у соответствующих подключений в `index.html`.
2. **Подтверждение «Применить» после правок**:
   - После внесения и проверки любых правок в коде **всегда** вызывай `ask_question`, чтобы показать пользователю интерактивное подтверждение:
     - Вопрос: кратко перечисли изменённые файлы (ссылками) и предлагаемое сообщение коммита в стиле `feat: ...` / `fix: ...` / `chore: ...`.
     - Варианты ответа:
       - `(Recommended) Применить (commit + push)`
       - `Не коммитить, доработать`
   - Если пользователь выбрал **Применить**:
     - Выполни `git add` для изменённых/новых файлов задачи.
     - Выполни `git commit -m "<сообщение>"`.
     - Выполни `git push origin <текущая ветка>` (обычно `dev`).
     - Сообщи краткий результат (ветка и хеш коммита).
   - Если пользователь выбрал доработку или оставил комментарий — не делай коммит и внеси правки.

# Карта ключевых мест (для будущих правок)

- **Тарифы и кредиты**: `Worker/src/services/credits.js` (`getUserCredits`, `grantWelcomeBonus`, `expireWelcomeTier`, `settleUsage`, `recordTurnSpendTx`), `Worker/src/services/billingConfig.js` (коэффициенты, курс, бюджет), `Worker/src/db/schema.js` (колонка `user_balances.tier_source`: `welcome` | `admin` | ``).
- **Правила**: коэффициент применяется ровно один раз в `settleUsage` (категория `general` / `voice` / `image`); приветственный BASIC живёт на `tier_source='welcome'` и снимается `expireWelcomeTier` только при нулевом балансе, без безлимита и без админского тарифа.
- **Служебные модели STT/TTS/Image**: `Worker/src/services/media.js` (`MEDIA_DEFAULTS`, `resolveMedia`: свой ключ → системная по подписке → бесплатный резерв; `MEDIA_POLICY.ownKeyFirst` меняет порядок двух первых шагов). Бесплатный резерв допускает только модели OpenRouter с суффиксом `:free` (проверяется в `/admin/finance/media-free`).
- **Гейты моделей по тарифам**: `Worker/src/services/ai/proxy.js` (FREE/BASIC — только `:free` OpenRouter), конвертация PDF в текст — PRO/ULTRA в `js/chat.js` (`send`, `mediaCheck`).
- **Документы**: `js/docgen.js` (структурированный JSON от модели → PDF/DOCX/TXT, шрифты `assets/fonts/pt-sans-*.ttf` для кириллицы), подключение в `js/chat.js` (`createDocumentFile`, режим `documentMode`).
- **Админка пользователей**: список — `js/finance.js` (`renderFinUsers`), карточка — `#fbUser` (`openFinUser`), обработчики — `js/admin.js`.
- **Проверки**: `cd Worker && npm run check` (синтаксис всех файлов Worker), `node --check js/*.js`.
