# Фактическая схема PostgreSQL после спринта 4

Источником схемы являются [миграции EF Core](../backend/UrbanSketch.Financial.Api/Data/Migrations), применённые по порядку, и [конфигурация модели](../backend/UrbanSketch.Financial.Api/Data/FinancialDbContext.cs). [ER-диаграмма](erd.mmd) описывает текущее состояние. [schema.sql](schema.sql) сохраняет проектную схему спринта 1 для истории. Создание и обновление базы выполняются через EF Core.

## Таблицы и поля

| Таблица | Поля | Тип | Допустим NULL |
| --- | --- | --- | --- |
| `projects` | `id` (PK) | `uuid` | Нет |
| | `name` | `text` | Нет |
| | `created_at` | `timestamp with time zone` | Нет |
| `concept_variants` | `id` (PK), `project_id` (FK) | `uuid` | Нет |
| | `name` | `text` | Нет |
| | `residential_sale_area_m2`, `commercial_sale_area_m2` | `numeric(18,2)` | Нет |
| | `residential_construction_area_m2`, `commercial_construction_area_m2`, `social_area_m2` | `numeric(18,2)` | Да |
| | `parking_spaces` | `integer` | Нет |
| | `population`, `buildings_count`, `max_storeys`, `kindergarten_places`, `school_places` | `integer` | Да |
| `financial_models` | `id` (PK), `variant_id` (FK) | `uuid` | Нет |
| | `duration_years` | `integer` | Нет |
| | `residential_construction_cost_per_m2`, `commercial_construction_cost_per_m2`, `parking_construction_cost_each` | `numeric(20,2)` | Нет |
| | `residential_sale_price_per_m2`, `commercial_sale_price_per_m2`, `parking_sale_price_each`, `land_cost`, `additional_costs` | `numeric(20,2)` | Нет |
| | `construction_residential_area_override`, `construction_commercial_area_override` | `numeric(18,2)` | Да |
| | `total_costs`, `total_revenue`, `profit` | `numeric(20,2)` | Да |
| | `roi_percent`, `sales_margin_percent` | `numeric(12,4)` | Да |
| | `calculation_snapshot`, сериализованный JSON основного расчёта | `text` | Да |
| | `calculation_input_hash`, `cash_flow_calculation_hash` | `varchar(64)` | Да |
| | `cash_flow_allocation_revision` | `uuid` | Да |
| | `cash_flow_configured_duration` | `integer` | Да |
| | `cash_flow_requires_reconfiguration` | `boolean DEFAULT false` | Нет |
| `cash_flows` | `id` (PK), `financial_model_id` (FK) | `uuid` | Нет |
| | `period_number` | `integer` | Нет |
| | `expense_percent`, `revenue_percent` | `numeric(7,4)` | Нет |
| | `costs`, `revenue`, `net_flow`, `cumulative_flow` | `numeric(20,2)` | Да |

## Связи и ограничения

- `concept_variants.project_id → projects.id`, `financial_models.variant_id → concept_variants.id`, `cash_flows.financial_model_id → financial_models.id`. Все связи 1:N, обязательны со стороны дочерней записи, с `ON DELETE CASCADE`.
- `IX_concept_variants_project_id` и `IX_financial_models_variant_id` индексируют внешние ключи. Уникальный индекс `ux_cash_flows_financial_model_id_period_number` допускает один период с данным номером у каждой модели.
- `ck_cash_flows_period_number` требует номер года больше нуля. `ck_cash_flows_cost_share` и `ck_cash_flows_revenue_share` требуют каждую долю в диапазоне от 0 до 100 включительно. Непрерывную нумерацию и две независимые суммы по 100% проверяет приложение.
- Ручные строительные площади имеют приоритет над исходными строительными ТЭП. `NULL` в ручном поле означает использование исходного значения, если оно доступно. Реализуемые площади используются для выручки.
- Ревизия идентифицирует сохранённый набор, подтверждённый срок связывает его с продолжительностью проекта, а флаг требует явного повторного подтверждения после смены срока. Хеш годового расчёта связывает результаты с распределением и актуальным основным расчётом.
- За пределами флага перенастройки значения бизнес-операций задаёт приложение. UUID и дата создания проекта инициализируются сущностями. Серверный лимит потоков 100 лет и лимит сравнения 20 моделей являются правилами приложения.

## История миграций

| Миграция | Изменение |
| --- | --- |
| `20261111075406_InitialCreate` | Четыре прикладные таблицы, ключи, индексы, ограничения долей и периода, колонки финансовых итогов |
| `20261124065820_AddFinancialModelConstructionAreaOverrides` | Два поля ручных строительных площадей |
| `20261124075506_AddSavedFinancialCalculations` | Хеш входных данных и JSON-снимок основного расчёта |
| `20261204111338_AddCashFlowMetadata` | Ревизия, подтверждённый срок, флаг перенастройки и хеш расчёта потоков |

EF Core ведёт историю в `__EFMigrationsHistory`. Назначение, HTTP-переходы и правила чтения сохранённых данных описаны в [архитектуре](../docs/05_architecture.md), [документации миграции](../docs/29_cashflow_database.md) и [технической приёмке](../docs/37_sprint_4_acceptance.md).
