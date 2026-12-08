# REST API денежных потоков

API связывает сохранённое годовое распределение с расчётом спринта 3 и сохраняет денежные потоки в PostgreSQL. Реализация использует `CashFlowCalculationService`, `CashFlowCalculationFingerprint` и `SavedCashFlow`. [План](28_sprint_4_implementation_plan.md) · [Схема](29_cashflow_database.md) · [Калькулятор](30_cashflow_calculation.md)

## Маршруты и DTO

Все маршруты относятся к модели `id` (UUID). Запросы записи используют `Content-Type: application/json`, ответы — JSON camelCase. Доли и денежные суммы передаются числовыми JSON-токенами.

| Маршрут | Операция |
| --- | --- |
| `GET /api/financial-models/{id}/cash-flows` | Читает сохранённые доли и состояния. Возвращает `CashFlowResponse` с суммами только для актуального результата. |
| `PUT /api/financial-models/{id}/cash-flows` | Принимает `SaveCashFlowAllocationRequest`, проверяет полный набор и сохраняет его одной транзакцией. Возвращает `CashFlowResponse`. |
| `POST /api/financial-models/{id}/cash-flows/calculate` | Принимает `CalculateCashFlowsRequest` с ожидаемой ревизией. Берёт подтверждённое распределение и актуальный основной снимок, сохраняет результат и возвращает `CashFlowResponse`. |

[Маршруты и сохранение](../backend/UrbanSketch.Financial.Api/Endpoints/CashFlowEndpoints.cs) · [Контракты](../backend/UrbanSketch.Financial.Api/Dtos/CashFlowContracts.cs)

Пример первого PUT для трёхлетней модели. В последующих запросах отправлять UUID из `allocationRevision` последнего ответа.

```json
{
  "expectedAllocationRevision": null,
  "expectedDurationYears": 3,
  "confirmReconfiguration": false,
  "periods": [
    { "periodNumber": 1, "costShare": 60, "revenueShare": 0 },
    { "periodNumber": 2, "costShare": 40, "revenueShare": 20 },
    { "periodNumber": 3, "costShare": 0, "revenueShare": 80 }
  ]
}
```

`expectedAllocationRevision` является обязательным свойством. `null` допустим, пока у модели нет подтверждённой ревизии. `expectedDurationYears` — срок, который клиент прочитал перед редактированием. `confirmReconfiguration` надо явно установить в `true` при смене срока и при подтверждении ранее существовавших строк без метаданных. POST расчёта принимает только UUID ревизии:

```json
{ "expectedAllocationRevision": "6bd3b930-71a1-4bd0-8d55-777d24fa943b" }
```

Пример `CashFlowResponse` для трёхлетней модели, потоки рассчитаны. Элементы `periods` описывают доли, элементы `result.periods` — денежные суммы. Их общий ключ — `periodNumber`.

```json
{
  "modelId": "9a61bd01-3d5d-4c93-b9d5-3cbcdc57aa47",
  "projectDuration": 3,
  "maxPeriods": 100,
  "allocationState": "configured",
  "allocationRevision": "6bd3b930-71a1-4bd0-8d55-777d24fa943b",
  "configuredDuration": 3,
  "periods": [
    { "periodNumber": 1, "costShare": 60, "revenueShare": 0 },
    { "periodNumber": 2, "costShare": 40, "revenueShare": 20 },
    { "periodNumber": 3, "costShare": 0, "revenueShare": 80 }
  ],
  "financialCalculationState": "current",
  "missingInputs": [],
  "resultState": "current",
  "result": {
    "periods": [
      { "periodNumber": 1, "periodCosts": 90000000, "periodRevenue": 0, "netCashFlow": -90000000, "cumulativeCashFlow": -90000000 },
      { "periodNumber": 2, "periodCosts": 60000000, "periodRevenue": 50000000, "netCashFlow": -10000000, "cumulativeCashFlow": -100000000 },
      { "periodNumber": 3, "periodCosts": 0, "periodRevenue": 200000000, "netCashFlow": 200000000, "cumulativeCashFlow": 100000000 }
    ]
  },
  "restrictionCode": null
}
```

## Состояния и актуальность

| Поле | Значения |
| --- | --- |
| `allocationState` | `not_configured`, `configured`, `reconfiguration_required`, `unsupported_duration`. Для старого набора свыше 100 строк применяется `reconfiguration_required` с `restrictionCode: legacy_allocation_too_large`. API скрывает весь такой массив, чтобы клиент не принял усечённый набор за полный. |
| `financialCalculationState` | `not_calculated`, `stale`, `current` по `SavedCalculation`. `missingInputs` перечисляет недостающие эффективные строительные площади. |
| `resultState` | `not_calculated`, `stale`, `current` по `SavedCashFlow`. Только `current` возвращает денежные значения в `result`. Доли доступны и при устаревшем расчёте или перенастройке в пределах размера поддерживаемого набора. |

GET выполняет один SQL-запрос с моделью, концепцией и максимум 101 годовой строкой. Одна команда PostgreSQL читает согласованный снимок без блокировки редакторов. GET не рассчитывает, не сохраняет и не создаёт периоды. Если долей ещё нет, `periods` пуст, поля ревизии и подтверждённого срока обычно `null`.

`POST …/cash-flows/calculate` повторно проверяет сохранённый результат спринта 3 под блокировками. Самостоятельно основной расчёт не запускается. При недостающих входах, отсутствующем или устаревшем основном снимке запрос завершается с `409`. После пересчёта основной модели годовые суммы появляются только при совпадении годового хеша или после отдельного расчёта потоков. Изменения финансовых параметров, ТЭП, срока и ревизии используют существующие механизмы проверки. Неудачный POST не публикует и не записывает частичные суммы.

## Валидация и ошибки

Сначала проверяются MIME-тип, размер тела до 64 КиБ и форма JSON. Неизвестные и повторяющиеся свойства запрещены. Доли проверяются по исходному числовому токену до `decimal`. Числовые строки, потери ненулевых знаков после четвёртого и исчезновение ненулевых значений из-за экспоненты отклоняются. Конечные нули и эквивалентная экспоненциальная запись допустимы. Внутри транзакции PUT сверяет срок и ревизию, затем валидирует набор годов `1…N`, обязательность долей, диапазон 0–100 и две отдельные суммы ровно по 100%. Предел 100 лет относится только к потокам. CRUD и основной калькулятор поддерживают прежние сроки.

| Статус | Условие и формат |
| --- | --- |
| `200` | Состояние `CashFlowResponse`, в том числе пустое, устаревшее или ограниченное для GET. |
| `400` | `ValidationProblem` с `errors`. Ошибки адресуются полям `body`, `periods`, `periods[i].periodNumber`, `periods[i].costShare`, `periods[i].revenueShare`, `costShareSum` и `revenueShareSum` либо полю ревизии. |
| `404` | Модель отсутствует или удалена до её получения в корректном запросе. |
| `409` | `ProblemDetails` с `code`. `duration_conflict`, `allocation_revision_conflict`, `concurrency_conflict`, `allocation_not_configured`, `reconfiguration_required`, `financial_calculation_required`, `financial_calculation_stale`, `financial_inputs_incomplete`. Последний также включает `missingInputs`. |
| `413` | `ProblemDetails` с `code: body_too_large`, включая превышение размера при потоковой передаче корректного JSON. |
| `422` | `ProblemDetails` с `code: unsupported_duration`, `legacy_allocation_too_large` или `cash_flow_calculation_failed`. Для ограничений возвращается `maxPeriods`, для ошибки валидации суммы калькулятором — `errors`. |
| `500` | Общий безопасный `ProblemDetails` при непредвиденном сбое, в том числе при ошибке сохранения. Внутренние сообщения, PostgreSQL-диагностика, SQL и строки подключения в ответ не включаются. |

Пример конфликта ревизии:

```json
{
  "status": 409,
  "title": "Распределение изменилось. Обновите данные.",
  "code": "allocation_revision_conflict"
}
```

## Транзакции и изменение продолжительности

Запись потоков, PUT и DELETE модели и основной `/calculate` используют общий порядок блокировки PostgreSQL `FOR UPDATE NOWAIT`. Сначала блокируется концепция, затем финансовая модель. После этого операции потоков читают годовые строки и сверяют ожидаемую ревизию с текущей. Конфликты блокировки, сериализации и дедлоки возвращают `409`. Если конкурентное удаление уже завершилось, запрос получает `404`.

- PUT распределения обновляет совпадающие годы на месте, добавляет отсутствующие и удаляет лишние только при подтверждённой смене конфигурации. Меняется ревизия, сохраняется текущий срок, снимается флаг перенастройки и сбрасываются старые вычисленные суммы и хеш. Повтор идентичного нормализованного набора с той же ревизией сохраняет существующие идентификаторы строк, ревизию и текущий расчёт.
- POST вычисляет все годы существующим сервисом. Четыре денежных поля на год и годовой хеш записываются вместе. Ошибка до завершения транзакции откатывает записи целиком.
- PUT модели меняет ревизию и ставит признак перенастройки при изменении срока подтверждённого набора. Старые строки, доли и сохранённый срок распределения остаются доступны. Возврат к прежнему сроку не снимает признак. После явного подтверждения нового полного набора GET показывает сохранённые доли и состояние `not_calculated` годовых сумм. Удаление модели каскадно удаляет её годовые строки.

[Общий порядок блокировки](../backend/UrbanSketch.Financial.Api/Data/FinancialModelWriteLock.cs) · [CRUD моделей](../backend/UrbanSketch.Financial.Api/Endpoints/FinancialModelsEndpoints.cs) · [Чтение точных JSON-токенов](../backend/UrbanSketch.Financial.Api/Validation/CashFlowRequestJson.cs)

## Контрольный цикл и тестирование

Интеграционный тест через HTTP создаёт модель, запускает основной расчёт с затратами **150 млн ₽** и выручкой **250 млн ₽**, сохраняет доли, рассчитывает потоки и перечитывает их через GET. Суммы совпадают с JSON-примером выше. Годовые чистые потоки составляют **−90, −10 и +200 млн ₽**, накопленные — **−90, −100 и +100 млн ₽**.

Новые тесты запускаются командами `dotnet run --project tests/UrbanSketch.Financial.ApiTests -- --cashflow-sqlite` и `dotnet run --project tests/UrbanSketch.Financial.ApiTests -- --cashflow-postgres`. Для PostgreSQL требуется явное подключение через `URBANSKETCH_CALCULATION_TEST_CONNECTION` к отдельной БД `urbansketch_migration_test` на `127.0.0.1` с портом, отличным от 5432. [HTTP-сценарии](../tests/UrbanSketch.Financial.ApiTests/CashFlowApiTests.cs) · [Конкурентные сценарии PostgreSQL](../tests/UrbanSketch.Financial.ApiTests/CashFlowPostgresScenarios.cs)

| Проверка | Результат |
| --- | --- |
| Новые HTTP-сценарии | SQLite 33 из 33, PostgreSQL 40 из 40. PostgreSQL повторяет 33 сценария и дополнительно выполняет 7 сценариев конкурентной записи и чтения. |
| PostgreSQL 17.11 | В одноразовой БД применены и сверены все четыре миграции, последняя — `20261204111338_AddCashFlowMetadata`. Подтверждены единственный победитель при двух PUT одной ревизии, общий порядок блокировки по концепции и модели, чтение согласованного снимка во время записи, обновление ТЭП, гонки со сменой срока и с DELETE. |
| Проверка отката | Тестируемый сбой после выполнения SQL и до commit приводит к безопасному `500`. На SQLite и PostgreSQL проверено, что доли, суммы, ревизия и хеш сохраняют состояние до запроса. |
| Предыдущие .NET-наборы | 62 из 62 тестов потоков, 44 из 44 тестов основного калькулятора, 30 из 30 тестов импортёра. |
| Предыдущие HTTP-наборы | 122 из 122 на SQLite и 19 из 19 на PostgreSQL. |
| Frontend | 114 из 114 unit-тестов, TypeScript прошёл, 46 из 46 сценариев Chrome с отдельной тестовой PostgreSQL. |
| Сборка backend и HTTP-тестов | Успешна, 0 предупреждений и 0 ошибок. |

## Подключение frontend и границы

Хранить ревизию и ожидаемый срок вместе с отредактированными долями. Для денег и долей использовать существующий точный JSON-разбор на frontend. После успешного PUT взять ревизию из ответа и использовать её для расчёта. При `409` обновить серверное состояние и сохранить локальный черновик для повторного согласования. После тайм-аута PUT сначала перечитать сохранённый набор и сравнить доли. При смене срока показать сохранённые доли и годы, удаляемые при замене, и отправлять `confirmReconfiguration: true` только после явного действия пользователя. Отображать деньги из `result` при `resultState: current`, а при отсутствующем или устаревшем основном расчёте дать переход к существующему экрану расчётов.

В PostgreSQL блокировка концепции кратковременно сериализует записи моделей одной концепции. Это сознательно сохраняет единый порядок для новых и существующих операций. Версия распределения защищает доли и результаты потоков. API финансовых моделей сохраняет прежний формат PUT и не вводит версионирование его полей. Код frontend и финансовые формулы сохранены, сравнение и CSV относятся к следующим этапам. Новых миграций не добавлено, основная локальная PostgreSQL не использовалась.
