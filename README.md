# UrbanSketch — финансовая оценка концепции застройки

Учебный локальный прототип для архитекторов, девелоперов и инвесторов. Он помогает оценить затраты, выручку и прибыль проекта по технико-экономическим показателям (ТЭП) и сравнить варианты застройки. Тестовые ТЭП загружаются из JSON. Проект работает самостоятельно, интеграция с действующей платформой UrbanSketch.pro остаётся перспективой.

**Спринт 4 прошёл техническую приёмку.** Работают финансовые модели, основные расчёты, годовые денежные потоки с таблицей и графиком и сравнение концепций. Экспорт CSV запланирован на спринт 5. [Матрица требований и результаты приёмки](docs/37_sprint_4_acceptance.md)

## Четыре экрана

| Экран | Возможности |
| --- | --- |
| Исходные данные | Выбор проекта и концепции, просмотр ТЭП. Неизвестные значения отображаются отдельно от нулевых. |
| Финансовые параметры | Создание, открытие, редактирование и удаление нескольких моделей концепции. Ручной ввод строительных площадей, тарифов, цен продажи, расходов и срока. |
| Результаты расчёта | Затраты, потенциальная выручка, прибыль, ROI и рентабельность продаж. Годовые доли, рассчитанная таблица и график потоков находятся на этом же экране. |
| Сравнение концепций | Явный выбор одной модели для каждой из 2–20 разных концепций одного проекта, пять критериев, таблица и выделение всех лидеров по выбранному критерию. |

Основной калькулятор использует строительные площади для затрат, реализуемые — для выручки. Актуальность сохранённых снимков проверяется по хешу входов. Для потоков доли затрат и поступлений задаются независимо на каждый год, каждая сумма должна равняться 100%. Сервер считает в `decimal`, распределяет копейки по наибольшим дробным остаткам и сохраняет чистый и накопленный потоки. Сравнение использует актуальные основные результаты, для затрат выбирает минимум, для остальных показателей максимум. При менее чем двух сопоставимых значениях победителя нет. [Финансовые правила](docs/04_financial_rules.md) · [Архитектура](docs/05_architecture.md)

## Стек и структура

Проверенные версии среды и зависимостей приведены для воспроизведения. Диапазоны пакетов .NET заданы в проектах, frontend устанавливается из lock-файла.

| Слой | Версии |
| --- | --- |
| Backend | .NET SDK 10.0.401, ASP.NET Core 10, EF Core и dotnet-ef 10.0.15, Npgsql и провайдер EF Core 10.0.4 |
| Frontend | React 19.3.1, TypeScript 5.9.3, Vite 7.3.7, Tailwind CSS 4.3.3 |
| Локальная среда | Node 24.22.1, npm 11.19.1, PostgreSQL 17.11, Docker Engine 29.9.2, Compose 5.6.1 |
| Проверки | node:test, Chrome/CDP, консольные .NET-наборы, SQLite и PostgreSQL |

```text
backend/UrbanSketch.Financial.Api/
  Calculations/    формулы, сравнение и проверка актуальности
  Data/            EF Core, миграции, импорт ТЭП
  Dtos/            HTTP-контракты
  Endpoints/       REST API
  Models/          сущности
  Validation/      валидация JSON и десятичных значений
frontend/src/      экраны React, API-клиенты, состояние и форматирование
frontend/tests/    unit-тесты и браузерные сценарии
tests/             .NET-тесты расчётов, импорта, сравнения и HTTP
infrastructure/    Docker Compose и шаблон .env
database/seed/     учебные ТЭП из JSON
database/          актуальная ER-диаграмма и описание, исторический DDL
docs/              требования, техническая документация и отчёты
mockups/           исторические макеты спринта 1
```

## Локальный запуск

Команды рассчитаны на PowerShell из корня репозитория. Нужны .NET SDK 10, Node/npm, доступный Docker с Compose и `dotnet-ef`. Для браузерных тестов нужен Chrome.

### PostgreSQL и зависимости

```powershell
if (-not (Test-Path infrastructure/.env)) {
    Copy-Item infrastructure/.env.example infrastructure/.env
}
```

В локальном `.env` задайте пароль вместо шаблона. Имя БД по умолчанию — `urbansketch_financial`, пользователь из шаблона — `urbansketch_local`. Для существующего тома используйте действующие учётные данные, так как редактирование `.env` не меняет пароль в уже инициализированной БД.

```powershell
docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml up -d
docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml ps
dotnet restore backend/UrbanSketch.Financial.Api
Push-Location frontend
npm.cmd ci
Pop-Location
```

Дождитесь `healthy`. PostgreSQL опубликована на `127.0.0.1:5432`, данные находятся в томе Compose `pgdata`. Backend читает строку подключения из User Secrets в Development или из переменной процесса `ConnectionStrings__DefaultConnection`.

### User Secrets

В следующем блоке пароль вводится скрыто, а секрет передаётся по stdin. Значение хранится вне репозитория. Для локальной работы используйте настройку в отдельном терминале PowerShell.

```powershell
$urbanPgUser = Read-Host 'POSTGRES_USER из локальной конфигурации'
$urbanPgPassword = Read-Host 'Действующий POSTGRES_PASSWORD' -AsSecureString
$urbanConnection = [System.Data.Common.DbConnectionStringBuilder]::new()
$urbanPreviousEncoding = $OutputEncoding
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $urbanConnection['Host'] = '127.0.0.1'
    $urbanConnection['Port'] = '5432'
    $urbanConnection['Database'] = 'urbansketch_financial'
    $urbanConnection['Username'] = $urbanPgUser
    $urbanConnection['Password'] = [Net.NetworkCredential]::new('', $urbanPgPassword).Password
    $urbanSecretJson = @{ ConnectionStrings = @{
        DefaultConnection = $urbanConnection.ConnectionString
    }} | ConvertTo-Json -Depth 3 -Compress
    $urbanSecretJson | dotnet user-secrets set --project backend/UrbanSketch.Financial.Api
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось сохранить User Secrets' }
}
finally {
    $OutputEncoding = $urbanPreviousEncoding
    $urbanConnection.Clear()
    Remove-Variable urbanSecretJson, urbanPgPassword, urbanPgUser -ErrorAction SilentlyContinue
}
```

### Миграции и тестовые ТЭП

Сначала проверьте, что строка подключения указывает на предназначенную для запуска локальную БД. Для существующей базы с ценными данными подготовьте резервную копию перед обновлением.

```powershell
$env:ASPNETCORE_ENVIRONMENT = 'Development'
$env:DOTNET_ENVIRONMENT = 'Development'
dotnet ef --version
dotnet ef migrations list --project backend/UrbanSketch.Financial.Api
dotnet ef migrations has-pending-model-changes --project backend/UrbanSketch.Financial.Api
dotnet ef database update --project backend/UrbanSketch.Financial.Api
```

При отсутствии инструмента установите `dotnet tool install --global dotnet-ef --version 10.0.15`. Обновление последовательно применяет четыре миграции до `20261204111338_AddCashFlowMetadata`. При старте backend миграции автоматически не применяются. Структурой управляет EF Core. [Схема и миграции](database/schema.md) · [Исторический DDL спринта 1](database/schema.sql)

Для первой загрузки ТЭП в предназначенную для этого локальную `urbansketch_financial` на порту 5432, после миграций и в Development:

```powershell
dotnet run --project backend/UrbanSketch.Financial.Api --no-launch-profile -- --seed-tep ((Resolve-Path database/seed/concepts.json).Path)
```

Импортёр пропускает существующие идентификаторы без перезаписи. Обычная фикстура содержит А с ТЭП 1000 м² жилья, 200 м² коммерции и 20 машино-местами, Б с 900 м², 300 м² и 25 машино-местами. Для эталона спринта 4 у Б используется отдельная тестовая фикстура 1200 м², 240 м² и 24 места. [Импорт ТЭП](docs/12_tep_json_import.md) · [Демонстрация спринта 4](docs/38_sprint_4_demo_guide.md)

### Backend и frontend

Backend, отдельный терминал из корня:

```powershell
dotnet run --project backend/UrbanSketch.Financial.Api --launch-profile http
```

Frontend, второй терминал:

```powershell
Set-Location frontend
npm.cmd run dev -- --port 5173 --strictPort
```

Приложение доступно на `http://127.0.0.1:5173`, API — на `http://localhost:5079/api`. Для проверки используйте `GET /api/health` и `GET /api/projects`. Health сообщает доступность процесса и информационный номер этапа `sprint: 4`. Проверку чтения PostgreSQL выполняет запрос проектов. Vite проксирует `/api` на backend. При другом порте backend задайте `API_PROXY_TARGET` в терминале Vite. Если работающий процесс удерживает файлы сборки, используйте свободную конфигурацию Debug или Release. Для отдельной сборки можно задать `-p:BaseOutputPath=bin/DocumentationCheck/` в команде `dotnet build`.

## Автоматические проверки

```powershell
dotnet build tests/UrbanSketch.Financial.ApiTests --configuration Release
dotnet run --project tests/UrbanSketch.Financial.CalculationTests --configuration Release --no-launch-profile
dotnet run --project tests/UrbanSketch.Financial.CashFlowTests --configuration Release --no-launch-profile
dotnet run --project tests/UrbanSketch.Financial.SeedTests --configuration Release --no-launch-profile
dotnet run --project tests/UrbanSketch.Financial.ApiTests --configuration Release --no-build --no-launch-profile
foreach ($urbanMode in '--cashflow-sqlite', '--comparison-unit', '--comparison-sqlite') {
    dotnet run --project tests/UrbanSketch.Financial.ApiTests --configuration Release --no-build --no-launch-profile -- $urbanMode
    if ($LASTEXITCODE -ne 0) { throw "Набор завершился с ошибкой: $urbanMode" }
}
Push-Location frontend
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
Pop-Location
```

Интеграционным наборам нужна отдельная PostgreSQL 17 с четырьмя миграциями, БД `urbansketch_migration_test` и loopback-портом, отличным от 5432. Настройте `URBANSKETCH_CALCULATION_TEST_CONNECTION` на эту БД в тестовом терминале. [Подготовка изолированного подключения](docs/38_sprint_4_demo_guide.md#изолированная-среда)

```powershell
foreach ($urbanMode in '--calculation-postgres', '--cashflow-postgres', '--comparison-postgres') {
    dotnet run --project tests/UrbanSketch.Financial.ApiTests --configuration Release --no-build --no-launch-profile -- $urbanMode
    if ($LASTEXITCODE -ne 0) { throw "Набор завершился с ошибкой: $urbanMode" }
}
```

Браузерные сценарии запускаются из `frontend` против отдельного Vite с изолированной БД и пустым списком финансовых моделей. Общий прогон использует штатные ТЭП А и Б. Специальные режимы контрольного сравнения и приёмки используют эталонную фикстуру Б. Пример для отдельного Vite на 5174:

```powershell
$env:FRONTEND_URL = 'http://127.0.0.1:5174'
npm.cmd run test:browser
```

Путь Chrome по умолчанию — `C:/Program Files/Google/Chrome/Application/chrome.exe`. Для другой установки задайте `BROWSER_BINARY`. Режим `npm.cmd run test:browser -- --comparison-only` проверяет сравнение с подменой HTTP на обычной фикстуре. Режим `--comparison-real-only` использует эталонную фикстуру и реальный API. Для полного сценария на той же эталонной фикстуре задайте `URBANSKETCH_ISOLATED_BROWSER_FIXTURE=sprint4-acceptance` и используйте `--sprint4-acceptance-only`. Отдельный режим `--unavailable` запускается с Vite, проксирующим запросы на свободный порт без API. [Результаты проверок](docs/37_sprint_4_acceptance.md#регрессия)

## Ограничения и документация

Потоки поддерживают до 100 лет, сравнение — до 20 моделей одного проекта. Выбор сравнения хранится до перезагрузки вкладки. Для обновления устаревших показателей пользователь запускает расчёт явно. Прототип рассчитан на локальное использование. Авторизация и интеграция с платформой остаются вне этого этапа, CSV относится к спринту 5.

- [Пользовательские сценарии](docs/02_user_scenarios.md), [формулы](docs/04_financial_rules.md) и [архитектура](docs/05_architecture.md).
- [Приёмка спринта 3](docs/27_sprint_3_acceptance.md), [схема БД](database/schema.md) и [ER-диаграмма](database/erd.mmd).
- [Расчёт потоков](docs/30_cashflow_calculation.md), [REST API потоков](docs/31_cashflow_api.md), [редактор](docs/33_cashflow_frontend.md) и [график](docs/34_cashflow_chart.md).
- [REST API сравнения](docs/35_concept_comparison_api.md) и [экран сравнения](docs/36_concept_comparison_frontend.md).
- [Техническая приёмка](docs/37_sprint_4_acceptance.md) и [руководство демонстрации](docs/38_sprint_4_demo_guide.md).
