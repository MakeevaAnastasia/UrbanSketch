# Демонстрация спринта 4

Цель — пройти четыре экрана, рассчитать две модели, показать распределение, график и сравнение. Для повторения используйте отдельную пустую PostgreSQL 17 с четырьмя миграциями. Контрольные параметры воспроизводят [браузерный сценарий приёмки](../frontend/tests/sprint4Acceptance.browser.mjs) и [серверный пример](35_concept_comparison_api.md).

## Изолированная среда

PowerShell из корня репозитория. Следующий блок создаёт отдельную БД без постоянного тома и оставляет подключение только в процессе терминала. Используйте этот же терминал для запуска проверочного backend или HTTP-тестов. При занятых портах backend или frontend выберите свободную пару и синхронизируйте адрес прокси.

```powershell
$env:POSTGRES_PASSWORD = [Guid]::NewGuid().ToString('N')
try {
    $urbanDemoPg = docker run --detach --rm --name urbansketch-sprint4-demo --label urbansketch.purpose=sprint4-demo --publish 127.0.0.1::5432 --env POSTGRES_PASSWORD --env POSTGRES_DB=urbansketch_migration_test postgres:17
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать отдельную PostgreSQL' }
    $urbanDemoMapping = docker port $urbanDemoPg 5432/tcp
    if ($urbanDemoMapping -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Ожидался отдельный loopback-порт' }
    $urbanDemoPort = [int]$Matches[1]
    if ($urbanDemoPort -eq 5432) { throw 'Порт 5432 зарезервирован для основной БД' }
    $env:ConnectionStrings__DefaultConnection = "Host=127.0.0.1;Port=$urbanDemoPort;Database=urbansketch_migration_test;Username=postgres;Password=$env:POSTGRES_PASSWORD"
    $env:URBANSKETCH_CALCULATION_TEST_CONNECTION = $env:ConnectionStrings__DefaultConnection
}
finally {
    Remove-Item Env:POSTGRES_PASSWORD -ErrorAction SilentlyContinue
}

$urbanDemoReady = $false
for ($urbanAttempt = 0; $urbanAttempt -lt 30; $urbanAttempt++) {
    docker exec $urbanDemoPg pg_isready -q -h 127.0.0.1 -U postgres -d urbansketch_migration_test
    if ($LASTEXITCODE -eq 0) { $urbanDemoReady = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $urbanDemoReady) { throw 'Тестовая PostgreSQL не готова' }

$env:ASPNETCORE_ENVIRONMENT = 'Production'
$env:DOTNET_ENVIRONMENT = 'Production'
dotnet ef database update --project backend/UrbanSketch.Financial.Api
if ($LASTEXITCODE -ne 0) { throw 'Миграции тестовой БД не применены' }
```

Для HTTP-тестов PostgreSQL из README достаточно миграций. Для ручной демонстрации загрузите ТЭП следующим блоком. Он заимствует исходную JSON-фикстуру, заменяет три значения Б в памяти и добавляет только проект и концепции в подтверждённый тестовый контейнер. CLI-импортёр проекта рассчитан на обычную локальную БД `urbansketch_financial:5432`, поэтому для отдельного порта используется SQL-вставка тестовой фикстуры. Запускайте блок один раз на пустой демонстрационной БД. Для обычного браузерного набора `npm run test:browser` используйте отдельную копию этой БД с исходными ТЭП из JSON: пропустите три присваивания для Б.

```powershell
$urbanDemoLabel = docker inspect --format '{{json .Config.Labels}}' $urbanDemoPg
if ($LASTEXITCODE -ne 0 -or ($urbanDemoLabel | ConvertFrom-Json).'urbansketch.purpose' -ne 'sprint4-demo') {
    throw 'Ожидался контейнер демонстрации'
}
$urbanTep = Get-Content -LiteralPath database/seed/concepts.json -Raw -Encoding UTF8 | ConvertFrom-Json
$urbanConceptB = $urbanTep.variants[1]
$urbanConceptB.residentialArea = 1200
$urbanConceptB.commercialArea = 240
$urbanConceptB.parkingSpaces = 24
$urbanTepJson = $urbanTep | ConvertTo-Json -Depth 6 -Compress
$urbanSeedSql = @'
BEGIN;
WITH fixture AS (SELECT $tep$__TEP_JSON__$tep$::jsonb AS data)
INSERT INTO projects (id, name, created_at)
SELECT (data->>'id')::uuid, data->>'name', now() FROM fixture;
WITH fixture AS (SELECT $tep$__TEP_JSON__$tep$::jsonb AS data)
INSERT INTO concept_variants (id, project_id, name, residential_sale_area_m2, commercial_sale_area_m2, parking_spaces)
SELECT (variant->>'id')::uuid, (data->>'id')::uuid, variant->>'name',
    (variant->>'residentialArea')::numeric, (variant->>'commercialArea')::numeric, (variant->>'parkingSpaces')::int
FROM fixture CROSS JOIN LATERAL jsonb_array_elements(data->'variants') AS variant;
COMMIT;
'@
$urbanDemoEncoding = $OutputEncoding
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $urbanSeedSql.Replace('__TEP_JSON__', $urbanTepJson) | docker exec -i $urbanDemoPg psql -X -v ON_ERROR_STOP=1 -U postgres -d urbansketch_migration_test
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось добавить ТЭП в тестовую БД' }
}
finally {
    $OutputEncoding = $urbanDemoEncoding
}
dotnet run --project backend/UrbanSketch.Financial.Api --no-launch-profile -- --urls http://127.0.0.1:5190
```

Во втором терминале из корня:

```powershell
Set-Location frontend
$env:API_PROXY_TARGET = 'http://127.0.0.1:5190'
npm.cmd run dev -- --port 5174 --strictPort
```

Откройте `http://127.0.0.1:5174`. После демонстрации остановите оба процесса сочетанием Ctrl+C. В исходном терминале завершите только созданный контейнер и очистите переменные тестового подключения.

```powershell
docker stop $urbanDemoPg
Remove-Item Env:ConnectionStrings__DefaultConnection, Env:URBANSKETCH_CALCULATION_TEST_CONNECTION -ErrorAction SilentlyContinue
```

## Исходные данные двух моделей

Обе концепции относятся к проекту «Демонстрационный жилой комплекс». В тестовой фикстуре исходные строительные площади, количество жителей и зданий, максимальная этажность, площадь соцобъектов и места в ДОУ и школах отсутствуют. Строительные площади задаются вручную в финансовых параметрах. Денежные значения указаны в рублях.

| Параметр | Концепция А | Концепция Б |
| --- | ---: | ---: |
| Реализуемое жильё, м² | 1 000 | 1 200 |
| Реализуемая коммерция, м² | 200 | 240 |
| Машино-места, шт. | 20 | 24 |
| Строительная площадь жилья, м² | 1 000 | 1 200 |
| Строительная площадь коммерции, м² | 200 | 240 |
| Строительство жилья, ₽/м² | 100 000 | 100 000 |
| Строительство коммерции, ₽/м² | 80 000 | 80 000 |
| Себестоимость машино-места, ₽/шт. | 500 000 | 500 000 |
| Продажа жилья, ₽/м² | 200 000 | 200 000 |
| Продажа коммерции, ₽/м² | 150 000 | 150 000 |
| Продажа машино-места, ₽/шт. | 1 000 000 | 1 000 000 |
| Земля, ₽ | 14 000 000 | 16 800 000 |
| Дополнительные расходы, ₽ | 10 000 000 | 12 000 000 |
| Срок, лет | 3 | 3 |

## Сценарий по экранам

1. В **«Исходных данных»** выберите проект и концепцию А. Покажите реализуемые площади и места и отметьте неизвестные исходные строительные площади.
2. В **«Финансовых параметрах»** нажмите «Создать модель», заполните параметры А из таблицы, включая обе ручные площади и срок. Нажмите «Сохранить».
3. В **«Результатах расчёта»** нажмите «Рассчитать». Для А ожидаются затраты 150 млн ₽, выручка 250 млн ₽, прибыль 100 млн ₽, ROI 66,6667% и рентабельность 40%.
4. В редакторе денежных потоков введите доли из таблицы ниже, проверьте обе суммы по 100%, нажмите «Сохранить распределение» и «Рассчитать денежные потоки». Покажите годовую таблицу, затем график. Выберите по очереди каждый год в списке подсказки и сопоставьте его суммы с таблицей.
5. Вернитесь в исходные данные, выберите Б, создайте финансовую модель с параметрами Б и выполните основной расчёт. Для сравнения достаточно основного расчёта Б.
6. Откройте **«Сравнение концепций»**, добавьте А и Б и выберите сохранённую модель для каждой. По очереди выберите все пять критериев и запускайте сравнение. Для ROI включите «Проценты до 4 знаков».
7. Для показа устаревания измените цену продажи жилья Б на 210 000 ₽/м² и сохраните модель. В сравнении по прибыли у Б появится состояние «Расчёт устарел», а общего победителя не будет. Пересчитайте Б в результатах и повторите сравнение. Прибыль Б станет 132 млн ₽. Исходные параметры эталона можно восстановить с повторным расчётом.

| Год | Доли затрат / поступлений | Затраты | Поступления | Чистый поток | Накопленный поток |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 60% / 0% | 90 000 000 ₽ | 0 ₽ | −90 000 000 ₽ | −90 000 000 ₽ |
| 2 | 40% / 20% | 60 000 000 ₽ | 50 000 000 ₽ | −10 000 000 ₽ | −100 000 000 ₽ |
| 3 | 0% / 80% | 0 ₽ | 200 000 000 ₽ | +200 000 000 ₽ | +100 000 000 ₽ |

| Критерий | А | Б | Лучшие варианты |
| --- | ---: | ---: | --- |
| Общие затраты | 150 000 000 ₽ | 180 000 000 ₽ | А |
| Потенциальная выручка | 250 000 000 ₽ | 300 000 000 ₽ | Б |
| Прибыль | 100 000 000 ₽ | 120 000 000 ₽ | Б |
| ROI | 66,6667% | 66,6667% | А и Б |
| Рентабельность продаж | 40,0000% | 40,0000% | А и Б |

## Материалы для учебного отчёта

| Раздел | Источник |
| --- | --- |
| Задачи, требования и итог | [План](28_sprint_4_implementation_plan.md), [приёмка и матрица](37_sprint_4_acceptance.md) |
| Архитектура и БД | [Архитектура](05_architecture.md), [колонки, связи и миграции](../database/schema.md), [ERD](../database/erd.mmd) |
| Финансовые формулы и контрольные числа | [Формулы](04_financial_rules.md), [алгоритм потоков](30_cashflow_calculation.md), контрольные таблицы выше |
| REST API | [Основной расчёт](24_financial_calculation_api.md), [потоки](31_cashflow_api.md), [сравнение](35_concept_comparison_api.md) |
| Интерфейс | [Доли и таблица](33_cashflow_frontend.md), [график](34_cashflow_chart.md), [экран сравнения](36_concept_comparison_frontend.md) |
| Тесты, найденные проблемы и действия | [Результаты технической приёмки](37_sprint_4_acceptance.md), итог текущего этапа и актуальная настройка запуска в [README](../README.md) |

Скриншоты сделаны на изолированной фикстуре при технической приёмке. Пути ниже ведут в локальный Git-игнорируемый каталог `frontend/node_modules/.cache/urbansketch-browser`.

- [Редактор распределения](../frontend/node_modules/.cache/urbansketch-browser/sprint4-allocation-editor.png), [рассчитанная таблица](../frontend/node_modules/.cache/urbansketch-browser/sprint4-cash-flow-table.png), [график 390 px](../frontend/node_modules/.cache/urbansketch-browser/cash-flow-chart-390.png), [768 px](../frontend/node_modules/.cache/urbansketch-browser/cash-flow-chart-768.png), [1440 px](../frontend/node_modules/.cache/urbansketch-browser/cash-flow-chart-1440.png).
- [Выбор концепций и моделей](../frontend/node_modules/.cache/urbansketch-browser/sprint4-comparison-selection.png), [сравнение по прибыли](../frontend/node_modules/.cache/urbansketch-browser/comparison-profit.png), [равенство по ROI](../frontend/node_modules/.cache/urbansketch-browser/comparison-roi-tie.png), [недостаточно данных](../frontend/node_modules/.cache/urbansketch-browser/comparison-insufficient.png).
