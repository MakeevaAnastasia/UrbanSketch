using System.Globalization;
using System.Text;
using Microsoft.VisualBasic.FileIO;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Exports;
using UrbanSketch.Financial.Api.Models;

internal static class FinancialCsvTests
{
    internal static readonly Guid ModelId = Guid.Parse("1ec6b706-4dca-48f9-8d45-a5f4a8137510");

    internal static FinancialModel Model() => new()
    {
        Id = ModelId, ProjectDuration = 3,
        ConceptVariant = new ConceptVariant
        {
            Project = new Project { Name = "Демонстрационный проект — спринт 4" },
            Name = "Концепция А", ResidentialArea = 1000, CommercialArea = 200, ParkingSpaces = 20
        },
        ConstructionResidentialAreaOverride = 1000, ConstructionCommercialAreaOverride = 200,
        ResidentialConstructionCost = 100000, CommercialConstructionCost = 80000, ParkingCost = 500000,
        ResidentialSalePrice = 200000, CommercialSalePrice = 150000, ParkingSalePrice = 1000000,
        LandCost = 14000000, AdditionalCosts = 10000000
    };

    // An authoritative snapshot supplied to the serializer, independent of the calculator.
    private static readonly CalculationResult Result = new(CalculationStatus.Complete,
        new(100000000, 16000000, 10000000, 14000000, 10000000),
        new(200000000, 30000000, 20000000), 150000000, 250000000, 100000000, 66.6667m, 40, [], [], []);
    private static readonly SavedCashFlowState Absent = new("not_configured", "current", "not_calculated", null, null);

    internal static async Task RunAsync(Func<string, Func<Task>, Task> test)
    {
        await test("CSV fixture matches all documented cells, size, order, codes and fixed seven-column layout", () =>
        {
            var model = Model();
            model.CashFlows = [
                new() { PeriodNumber = 3, CostShare = 0, RevenueShare = 80 },
                new() { PeriodNumber = 1, CostShare = 60, RevenueShare = 0 },
                new() { PeriodNumber = 2, CostShare = 40, RevenueShare = 20 }
            ];
            var flows = new SavedCashFlowState("configured", "current", "current", [
                new(2, 60000000, 50000000, -10000000, -100000000),
                new(3, 0, 200000000, 200000000, 100000000),
                new(1, 90000000, 0, -90000000, -90000000)
            ], null);
            CompareControl(Parse(FinancialCsv.Serialize(model, Result, flows)));
            return Task.CompletedTask;
        });

        await test("CSV preserves BOM, UTF-8, strict CRLF, decimal precision and deterministic output across cultures", () =>
        {
            var model = Model();
            var result = Result with
            {
                TotalCosts = 999999999999999999.99m, TotalRevenue = 0, Profit = -999999999999999999.99m,
                Roi = -1.2345m, SalesProfitability = null,
                Costs = Result.Costs with { Residential = 0.0001m, Commercial = 1.234m }
            };
            var original = CultureInfo.CurrentCulture;
            try
            {
                CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("en-US");
                var first = FinancialCsv.Serialize(model, result, Absent);
                CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("ar-SA");
                var second = FinancialCsv.Serialize(model, result, Absent);
                Check(first.SequenceEqual(second), "Culture changed bytes");
                Check(first.AsSpan().StartsWith(new byte[] { 0xEF, 0xBB, 0xBF }), "Missing BOM");
                var text = new UTF8Encoding(false, true).GetString(first.AsSpan(3));
                Check(text.StartsWith("Раздел;Код;Показатель;Год;Единица;Значение;Состояние\r\n", StringComparison.Ordinal), "Invalid header or encoding");
                Check(text.EndsWith("\r\n", StringComparison.Ordinal)
                      && !text.Replace("\r\n", "", StringComparison.Ordinal).Contains('\n'), "Invalid record ending");
                var rows = Parse(second);
                Check(Value(rows, "total_costs") == "999999999999999999,99", "Maximum money");
                Check(Value(rows, "total_revenue") == "0,00" && Value(rows, "profit") == "-999999999999999999,99", "Zero and signed money");
                Check(Value(rows, "roi") == "-1,2345" && Value(rows, "sales_profitability") == "", "Invalid percentage");
                Check(rows.Single(row => row[1] == "sales_profitability")[6] == "Не рассчитывается", "Missing coefficient state");
                Check(Value(rows, "cost_residential") == "0,0001" && Value(rows, "cost_commercial") == "1,234", "Lost detail precision");
            }
            finally { CultureInfo.CurrentCulture = original; }
            return Task.CompletedTask;
        });

        foreach (var (allocation, result, expected) in new[]
        {
            ("not_configured", "not_calculated", "not_configured"),
            ("configured", "not_calculated", "not_calculated"),
            ("configured", "stale", "stale"),
            ("reconfiguration_required", "stale", "reconfiguration_required"),
            ("unsupported_duration", "stale", "unsupported_duration")
        })
            await test($"CSV preserves the main result and omits unavailable annual rows ({expected})", () =>
            {
                var rows = Parse(FinancialCsv.Serialize(Model(), Result, new(allocation, "current", result, null, null)));
                Check(Value(rows, "cash_flow_state") == expected && Value(rows, "profit") == "100000000,00", expected);
                Check(rows.Length == 32 && rows.All(row => row.Length == 7) && rows.Skip(1).All(row => row[3] == ""), "Unexpected year fields");
                return Task.CompletedTask;
            });

        foreach (var value in new[] { "=Тест", "+Тест", "-Тест", "@Тест", "'=Тест", " \t=Тест",
                     "\u200B=Тест", "\u0001Тест", "\u00A0Тест", "＝Тест", "＋Тест", "－Тест", "＠Тест", "Текст: Исходный" })
            await test($"CSV neutralizes Unicode text prefix U+{(int)value[0]:X4} and keeps it reversible", () =>
            {
                var model = Model();
                model.ConceptVariant.Name = value + ";\"Жилой 🏠\"\r\nстрока";
                var rows = Parse(FinancialCsv.Serialize(model, Result, Absent));
                Check(Value(rows, "concept") == "Текст: " + model.ConceptVariant.Name, "Lost protected text");
                Check(rows.Length == 32 && rows.All(row => row.Length == 7), "Text created cells or rows");
                return Task.CompletedTask;
            });

        await test("CSV escapes ordinary names, uses supplied snapshot without a calculation and does not mutate inputs", () =>
        {
            var model = Model();
            model.ConceptVariant.Name = "Деталь; \"дом 🏠\"\r\nА";
            model.ResidentialSalePrice = 0;
            var rows = Parse(FinancialCsv.Serialize(model, Result, Absent));
            Check(Value(rows, "concept") == model.ConceptVariant.Name, "Ordinary name changed");
            Check(Value(rows, "residential_sale_price") == "0,00" && Value(rows, "total_revenue") == "250000000,00", "Serializer recalculated a supplied result");
            Check(model.CalculationSnapshot is null && model.CalculationInputHash is null && model.CashFlows.Count == 0, "Serializer mutated model");
            return Task.CompletedTask;
        });
    }

    internal static string[][] Parse(byte[] bytes)
    {
        using var stream = new MemoryStream(bytes);
        using var parser = new TextFieldParser(stream, new UTF8Encoding(false, true));
        parser.SetDelimiters(";");
        parser.HasFieldsEnclosedInQuotes = true;
        parser.TrimWhiteSpace = false;
        var rows = new List<string[]>();
        while (!parser.EndOfData)
            rows.Add(parser.ReadFields()!);
        return rows.ToArray();
    }

    internal static void CompareControl(string[][] actual)
    {
        var doc = File.ReadAllText("docs/39_sprint_5_implementation_plan.md").Replace("\r\n", "\n");
        var expectedCsv = doc.Split("```csv\n")[1].Split("\n```")[0];
        var expected = Parse(Encoding.UTF8.GetBytes(expectedCsv));
        Check(actual.Length == 50 && expected.Length == actual.Length, "Incorrect number of CSV records");
        for (var index = 0; index < actual.Length; index++)
            Check(actual[index].Length == 7 && actual[index].SequenceEqual(expected[index]),
                $"Spreadsheet record {index + 1} differs from control fixture");
    }

    internal static string Value(string[][] rows, string code, string year = "") =>
        rows.Single(row => row[1] == code && row[3] == year)[5];

    internal static void Check(bool condition, string message)
    {
        if (!condition) throw new TestFailure(message);
    }
}
