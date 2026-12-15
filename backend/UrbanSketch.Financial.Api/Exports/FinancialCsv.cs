using System.Globalization;
using System.Text;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Models;

namespace UrbanSketch.Financial.Api.Exports;

public static class FinancialCsv
{
    private const string TextPrefix = "Текст: ";
    private const string Rubles = "руб.";
    private static readonly CultureInfo NumericCulture = CultureInfo.GetCultureInfo("ru-RU");
    private static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: true, throwOnInvalidBytes: true);

    public static byte[] Serialize(FinancialModel model, CalculationResult calculation, SavedCashFlowState cashFlows)
    {
        var csv = new StringBuilder("Раздел;Код;Показатель;Год;Единица;Значение;Состояние\r\n");
        var section = "Идентификация";
        void Row(string code, string label, string unit, string value, string state = "", string year = "",
            bool quoteValue = false)
        {
            csv.Append(section).Append(';').Append(code).Append(';').Append(label).Append(';')
                .Append(year).Append(';').Append(unit).Append(';').Append(Escape(value, quoteValue))
                .Append(';').Append(state).Append("\r\n");
        }

        void Number(string code, string label, string unit, decimal? value, string format = "0.00", string year = "") =>
            Row(code, label, unit, value?.ToString(format, NumericCulture) ?? "", year: year);

        void Name(string code, string label, string value)
        {
            var protect = RequiresTextPrefix(value);
            Row(code, label, "", protect ? TextPrefix + value : value, quoteValue: protect);
        }

        void Percentage(string code, string label, decimal? value)
        {
            Row(code, label, "%", value?.ToString("0.0000", NumericCulture) ?? "",
                value.HasValue ? "" : "Не рассчитывается");
        }

        // Two decimals at minimum, with all additional significant digits from the snapshot.
        const string detailFormat = "0.00##########################";
        void Detail(string code, string label, decimal? value) => Number(code, label, Rubles, value, detailFormat);

        var concept = model.ConceptVariant;
        var areas = ConstructionAreaResolver.Resolve(model, concept);
        Name("project", "Проект", concept.Project.Name);
        Name("concept", "Концепция", concept.Name);
        Row("model_id", "Идентификатор модели", "", model.Id.ToString("D"));
        Number("project_duration", "Продолжительность", "лет", model.ProjectDuration, "0");

        section = "Исходные данные";
        Number("construction_residential_area", "Строительная площадь жилья", "м²", areas.ResidentialArea);
        Number("construction_commercial_area", "Строительная площадь коммерции", "м²", areas.CommercialArea);
        Number("sale_residential_area", "Реализуемая площадь жилья", "м²", concept.ResidentialArea);
        Number("sale_commercial_area", "Реализуемая площадь коммерции", "м²", concept.CommercialArea);
        Number("parking_spaces", "Машино-места", "шт.", concept.ParkingSpaces, "0");
        Number("residential_construction_rate", "Строительство жилья", "руб./м²", model.ResidentialConstructionCost);
        Number("commercial_construction_rate", "Строительство коммерции", "руб./м²", model.CommercialConstructionCost);
        Number("parking_construction_rate", "Себестоимость машино-места", "руб./шт.", model.ParkingCost);
        Number("residential_sale_price", "Цена продажи жилья", "руб./м²", model.ResidentialSalePrice);
        Number("commercial_sale_price", "Цена продажи коммерции", "руб./м²", model.CommercialSalePrice);
        Number("parking_sale_price", "Цена продажи машино-места", "руб./шт.", model.ParkingSalePrice);
        Number("land_cost", "Затраты на земельный участок", Rubles, model.LandCost);
        Number("additional_costs", "Дополнительные расходы", Rubles, model.AdditionalCosts);

        section = "Основные показатели";
        Number("total_costs", "Общие затраты", Rubles, calculation.TotalCosts);
        Number("total_revenue", "Потенциальная выручка", Rubles, calculation.TotalRevenue);
        Number("profit", "Прибыль", Rubles, calculation.Profit);
        Percentage("roi", "ROI", calculation.Roi);
        Percentage("sales_profitability", "Рентабельность продаж", calculation.SalesProfitability);

        section = "Детализация затрат";
        Detail("cost_residential", "Строительство жилья", calculation.Costs.Residential);
        Detail("cost_commercial", "Строительство коммерческой недвижимости", calculation.Costs.Commercial);
        Detail("cost_parking", "Строительство парковок", calculation.Costs.Parking);
        Detail("cost_land", "Земельный участок", calculation.Costs.Land);
        Detail("cost_additional", "Дополнительные расходы", calculation.Costs.Additional);

        section = "Детализация выручки";
        Detail("revenue_residential", "Продажа жилья", calculation.Revenue.Residential);
        Detail("revenue_commercial", "Продажа коммерческой недвижимости", calculation.Revenue.Commercial);
        Detail("revenue_parking", "Продажа машино-мест", calculation.Revenue.Parking);

        section = "Денежные потоки";
        var (code, state) = (cashFlows.AllocationState, cashFlows.ResultState) switch
        {
            ("unsupported_duration", _) => ("unsupported_duration", "Срок не поддерживается"),
            ("reconfiguration_required", _) => ("reconfiguration_required", "Требуется перенастройка"),
            ("configured", "current") => ("current", "Актуален"),
            (_, "stale") => ("stale", "Расчёт устарел"),
            ("not_configured", "not_calculated") => ("not_configured", "Распределение отсутствует"),
            ("configured", "not_calculated") => ("not_calculated", "Расчёт отсутствует"),
            _ => throw new InvalidOperationException("Unknown cash flow state.")
        };
        Row("cash_flow_state", "Состояние годового расчёта", "", code, state);
        if (code == "current")
        {
            var allocations = model.CashFlows.ToDictionary(row => row.PeriodNumber);
            foreach (var period in cashFlows.Result!.OrderBy(period => period.PeriodNumber))
            {
                var year = period.PeriodNumber.ToString(CultureInfo.InvariantCulture);
                var allocation = allocations[period.PeriodNumber];
                Number("cost_share", "Доля затрат", "%", allocation.CostShare, "0.0000", year);
                Number("revenue_share", "Доля поступлений", "%", allocation.RevenueShare, "0.0000", year);
                Number("period_costs", "Затраты за период", Rubles, period.PeriodCosts, year: year);
                Number("period_revenue", "Поступления за период", Rubles, period.PeriodRevenue, year: year);
                Number("net_cash_flow", "Чистый денежный поток", Rubles, period.NetCashFlow, year: year);
                Number("cumulative_cash_flow", "Накопленный денежный поток", Rubles, period.CumulativeCashFlow, year: year);
            }
        }

        var preamble = Utf8.GetPreamble();
        var content = csv.ToString();
        var bytes = new byte[preamble.Length + Utf8.GetByteCount(content)];
        preamble.CopyTo(bytes, 0);
        Utf8.GetBytes(content.AsSpan(), bytes.AsSpan(preamble.Length));
        return bytes;
    }

    private static string Escape(string value, bool alwaysQuote) =>
        alwaysQuote || value.AsSpan().ContainsAny(";\"\r\n")
            ? "\"" + value.Replace("\"", "\"\"", StringComparison.Ordinal) + "\""
            : value;

    private static bool RequiresTextPrefix(string value)
    {
        if (value.StartsWith(TextPrefix, StringComparison.Ordinal))
            return true;
        // Inspect both the original and the compatibility form, preserving the original in the CSV.
        return HasUnsafeStart(value) || HasUnsafeStart(value.Normalize(NormalizationForm.FormKC));
    }

    private static bool HasUnsafeStart(string value)
    {
        if (value.Length == 0)
            return false;
        var rune = Rune.GetRuneAt(value, 0);
        return Rune.IsWhiteSpace(rune)
            || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control or UnicodeCategory.Format
            || rune.Value is '=' or '+' or '-' or '@' or '\'';
    }
}
