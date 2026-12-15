# Итоговая инструкция локального запуска

Инструкция рассчитана на Windows и PowerShell. Для работы нужны Git, .NET SDK 10, Node.js 24 с npm, Docker Desktop с Docker Compose и браузер. Chrome нужен для браузерных тестов, Excel — для ручного просмотра CSV. [Проверенные версии](../README.md#стек-и-архитектура)

## 1. Получение исходников

После публикации клонируйте репозиторий и откройте ветку или ревизию, указанную в материалах сдачи. До публикации используйте переданную рабочую копию спринта 5 и начните с её корня.

```powershell
git clone https://github.com/MakeevaAnastasia/UrbanSketch.git
Set-Location UrbanSketch
dotnet --version
node --version
npm.cmd --version
dotnet ef --version
```

Если инструмент EF отсутствует, установите проверенную версию:

```powershell
dotnet tool install --global dotnet-ef --version 10.0.15
```

Команды backend ниже выполняются из корня репозитория в одном терминале, чтобы сохранить настройку подключения. Для frontend понадобится второй терминал.

## 2. Docker и PostgreSQL

Запустите Docker Desktop и дождитесь работающего Linux Engine.

```powershell
docker version
docker compose version
if (-not (Test-Path infrastructure/.env)) {
    Copy-Item infrastructure/.env.example infrastructure/.env
}
```

Откройте `infrastructure/.env` в редакторе и замените шаблон `POSTGRES_PASSWORD` собственным локальным паролем. Для первого запуска оставьте `POSTGRES_DB=urbansketch_financial` и `POSTGRES_USER=urbansketch_local`. Для уже инициализированного тома используйте действующие учётные данные. Изменение `.env` само по себе пароль в БД не меняет.

```powershell
docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml up -d
docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml ps
```

Дождитесь `healthy`. Compose публикует PostgreSQL на `127.0.0.1:5432` и хранит данные в томе `pgdata`.

## 3. Подключение backend и миграции

Введите имя из `POSTGRES_USER` и тот же пароль, что задали в локальном `.env`. Пароль вводится скрыто, подключение хранится в окружении текущего процесса. Для отдельного Dev-терминала настройте подключение повторно или используйте .NET User Secrets.

```powershell
$urbanUser = Read-Host 'POSTGRES_USER'
$urbanPassword = Read-Host 'POSTGRES_PASSWORD' -AsSecureString
$urbanConnection = [System.Data.Common.DbConnectionStringBuilder]::new()
try {
    $urbanConnection['Host'] = '127.0.0.1'
    $urbanConnection['Port'] = '5432'
    $urbanConnection['Database'] = 'urbansketch_financial'
    $urbanConnection['Username'] = $urbanUser
    $urbanConnection['Password'] = [Net.NetworkCredential]::new('', $urbanPassword).Password
    $env:ConnectionStrings__DefaultConnection = $urbanConnection.ConnectionString
}
finally {
    $urbanConnection.Clear()
    Remove-Variable urbanPassword, urbanUser
}
$env:ASPNETCORE_ENVIRONMENT = 'Development'
$env:DOTNET_ENVIRONMENT = 'Development'

dotnet restore backend/UrbanSketch.Financial.Api
dotnet ef database update --project backend/UrbanSketch.Financial.Api
dotnet ef migrations list --project backend/UrbanSketch.Financial.Api
dotnet ef migrations has-pending-model-changes --project backend/UrbanSketch.Financial.Api
```

При установке с нуля применяются четыре миграции. Список после обновления заканчивается на `20261204111338_AddCashFlowMetadata`, ожидающих миграций нет. Запуск приложения автоматически их не применяет. [Полный список миграций и актуальная схема](../database/schema.md#история-миграций)

## 4. Импорт ТЭП и старт backend

В том же терминале выполните команды по очереди. CLI-импортёр работает в `Development` с локальной `urbansketch_financial` на порту `5432`. Повторный запуск пропускает существующие идентификаторы.

```powershell
dotnet run --project backend/UrbanSketch.Financial.Api --no-launch-profile -- --seed-tep ((Resolve-Path database/seed/concepts.json).Path)
dotnet run --project backend/UrbanSketch.Financial.Api --no-launch-profile -- --urls http://127.0.0.1:5079
```

В пустой БД импорт даёт один проект и две концепции без сохранённых финансовых моделей. Создание моделей, расчёт и сохранение потоков выполняются в UI. Для контрольной пары с ожидаемыми результатами А и Б используйте [отдельную демонстрационную среду](45_final_demo_guide.md#подготовка-данных-до-демонстрации).

## 5. Старт frontend и проверка

Во втором терминале из корня:

```powershell
Set-Location frontend
$env:API_PROXY_TARGET = 'http://127.0.0.1:5079'
npm.cmd ci
npm.cmd run dev -- --port 5173 --strictPort
```

Откройте `http://127.0.0.1:5173/`. В третьем терминале или в браузере проверьте:

```powershell
Invoke-RestMethod 'http://127.0.0.1:5079/api/health'
Invoke-RestMethod 'http://127.0.0.1:5173/api/projects'
```

Health отвечает `status: ok` и `sprint: 5`. Запрос проектов через Vite подтверждает также прокси и доступность PostgreSQL. В интерфейсе появится «Демонстрационный жилой комплекс».

## 6. Остановка и диагностика

Остановите frontend и backend сочетанием Ctrl+C в их терминалах. Затем из корня выполните:

```powershell
docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml stop
Remove-Item Env:ConnectionStrings__DefaultConnection -ErrorAction SilentlyContinue
```

В последней строке удаляется переменная только текущего терминала. Docker volume сохраняется при `stop`. **Удаление volume, в том числе через `docker compose down -v`, приводит к потере локальных данных.**

| Проблема | Проверка и действие |
| --- | --- |
| Docker Engine недоступен | Проверьте раздел Server в `docker version`. Запустите Docker Desktop и дождитесь запуска Linux Engine. |
| PostgreSQL не запущена | Проверьте `docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml ps`. Запустите Compose, дождитесь `healthy`. Если БД сразу останавливается, проверьте её логи и локальную конфигурацию. |
| Порт занят | Проверьте слушателей через `Get-NetTCPConnection -State Listen -LocalPort 5432,5079,5173`. Для отдельного backend укажите свободный URL и согласуйте `API_PROXY_TARGET`. Для frontend укажите свободный порт через `--port`. Для штатного CLI-импорта сохраните доступ к предназначенной БД на 5432. |
| Backend недоступен | Проверьте терминал backend и `GET /api/health`. При доступном health и ошибке проектов проверьте фактическое подключение, состояние PostgreSQL и миграции. |
| Frontend недоступен | Проверьте результат `npm.cmd ci`, адрес, напечатанный Vite, и `API_PROXY_TARGET`. Перезапустите свой процесс Vite после смены адреса прокси. |
| Не применены миграции | В терминале с тем же подключением посмотрите `dotnet ef migrations list --project backend/UrbanSketch.Financial.Api`, затем выполните команду обновления из шага 3. |
| Нет тестовых проектов | Если health и запрос проектов работают, а список пуст, проверьте результат CLI-импорта и что импорт и backend использовали одну БД. Повторите шаг 4 на предназначенной учебной БД. |

## 7. Интеграционные и браузерные проверки

Используйте [отдельный контейнер и миграции](38_sprint_4_demo_guide.md#изолированная-среда). Сначала на чистой БД с четырьмя миграциями и настроенной `URBANSKETCH_CALCULATION_TEST_CONNECTION` выполните из корня:

```powershell
foreach ($urbanMode in '--calculation-postgres', '--cashflow-postgres', '--comparison-postgres', '--csv-postgres') {
    dotnet run --project tests/UrbanSketch.Financial.ApiTests -- $urbanMode
    if ($LASTEXITCODE -ne 0) { throw "Набор завершился с ошибкой: $urbanMode" }
}
```

Для общего браузерного набора заполните **отдельную пустую** тестовую БД обычными ТЭП, применив SQL-блок из руководства по изолированной среде без трёх переопределений Б. Для специальных режимов сравнения и приёмки используйте ту же процедуру с переопределениями Б на новой пустой БД. Перед каждым записывающим прогоном список финансовых моделей фикстуры должен быть пуст. Запустите отдельные backend и Vite в соответствии с тем же руководством. Остальные команды — из каталога `frontend`:

```powershell
$env:FRONTEND_URL = 'http://127.0.0.1:5174'
# Штатная JSON-фикстура:
npm.cmd run test:browser
# На отдельной контрольной фикстуре:
npm.cmd run test:browser -- --comparison-real-only
$env:URBANSKETCH_ISOLATED_BROWSER_FIXTURE = 'sprint4-acceptance'
npm.cmd run test:browser -- --sprint4-acceptance-only
```

Для проверки отключённого API запустите отдельный Vite с прокси на свободный порт **без backend**, укажите его URL в `FRONTEND_URL` и выполните `npm.cmd run test:browser -- --unavailable`. Если Chrome установлен по нестандартному пути, задайте `BROWSER_BINARY` в терминале тестов. [Результаты технической приёмки](43_sprint_5_acceptance.md#автоматические-тесты-текущего-прогона)
