using System.Text.Json;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Dtos;
using UrbanSketch.Financial.Api.Models;

internal static class FinancialComparisonServiceTests
{
    private static readonly Guid ProjectId = Guid.Parse("a18d9b8a-3d42-4b92-b7e0-095b3e1a1000");
    private static readonly FinancialComparisonService Service = new();

    public static async Task RunAsync(Func<string, Func<Task>, Task> test)
    {
        Task CheckCase(string name, Action action) => test(name, () => { action(); return Task.CompletedTask; });
        foreach (var (criterion, direction, winnerIndex, best) in new[]
        {
            (ComparisonCriterion.TotalCosts, ComparisonDirection.Minimize, 0, 100m),
            (ComparisonCriterion.TotalRevenue, ComparisonDirection.Maximize, 2, 660m),
            (ComparisonCriterion.Profit, ComparisonDirection.Maximize, 1, 80m),
            (ComparisonCriterion.Roi, ComparisonDirection.Maximize, 0, 60m),
            (ComparisonCriterion.SalesProfitability, ComparisonDirection.Maximize, 0, 37.5m)
        })
            await CheckCase($"three participants rank by {criterion} only", () =>
            {
                var models = new[] { Current(100m, 160m, 60m, 37.5m), Current(200m, 280m, 40m, 28.5714m),
                    Current(650m, 660m, 1.5385m, 1.5152m) };
                var result = Compare(criterion, models);
                Winners(result, best, 3, models[winnerIndex]);
                Check(result.Direction == direction && result.Criterion == criterion && result.ProjectId == ProjectId);
                Check(result.Items.Select(item => item.ModelId).SequenceEqual(models.Select(model => model.Id)));
            });

        await CheckCase("exact multiple winners retain request order when input is permuted", () =>
        {
            var a = Current(150m, 250m, 66.6667m, 40m);
            var b = Current(180m, 300m, 66.6667m, 40m);
            var c = Current(100m, 101m, 1m, 0.9901m);
            Winners(Compare(ComparisonCriterion.Roi, a, b), 66.6667m, 2, a, b);
            var reversed = Compare(ComparisonCriterion.Roi, c, b, a);
            Winners(reversed, 66.6667m, 3, b, a);
            Check(reversed.Items.Select(item => item.ModelId).SequenceEqual(new[] { c.Id, b.Id, a.Id }));
        });

        await CheckCase("negative profit and both negative ratios use the highest value", () =>
        {
            var loss = Current(100m, 50m, -50m, -100m);
            var lighter = Current(100m, 80m, -20m, -25m);
            Winners(Compare(ComparisonCriterion.Profit, loss, lighter), -20m, 2, lighter);
            Winners(Compare(ComparisonCriterion.Roi, loss, lighter), -20m, 2, lighter);
            Winners(Compare(ComparisonCriterion.SalesProfitability, loss, lighter), -25m, 2, lighter);
        });

        await CheckCase("zero is available and null is excluded only for the chosen criterion", () =>
        {
            var zero = Current(0m, 0m, null, null);
            var earned = Current(0m, 10m, null, 100m);
            var breakEven = Current(10m, 10m, 0m, 0m);
            Winners(Compare(ComparisonCriterion.TotalCosts, zero, earned, breakEven), 0m, 3, zero, earned);
            Winners(Compare(ComparisonCriterion.SalesProfitability, zero, earned, breakEven), 100m, 2, earned);
            Insufficient(Compare(ComparisonCriterion.Roi, zero, earned, breakEven), 1);
            Insufficient(Compare(ComparisonCriterion.Roi, zero, earned), 0);
            Check(Compare(ComparisonCriterion.TotalCosts, zero, earned).Items[0].Metrics is { TotalCosts: 0m, Roi: null });
        });

        await CheckCase("stale and missing snapshots cannot contribute saved model-column amounts", () =>
        {
            var fresh = Current(120m, 200m, 66.6667m, 40m);
            var stale = Current(1m, 400m, 39900m, 99.75m);
            stale.ConceptVariant.ResidentialArea++;
            var missing = Current(1m, 1000m, 99900m, 99.9m);
            missing.CalculationSnapshot = null;
            var response = Compare(ComparisonCriterion.TotalRevenue, fresh, stale, missing);
            Insufficient(response, 1);
            Check(response.Items[0] is { CalculationState: "current", Metrics.TotalRevenue: 200m });
            Check(response.Items[1] is { CalculationState: "stale", Metrics: null });
            Check(response.Items[2] is { CalculationState: "not_calculated", Metrics: null });
            Insufficient(Compare(ComparisonCriterion.TotalRevenue, stale, missing), 0);
        });

        await CheckCase("last decimal place of money and percentages is ranked exactly", () =>
        {
            const decimal maximum = 999999999999999999.99m;
            var a = Current(maximum, maximum - 0.01m, -0.0001m, -0.0002m);
            var b = Current(maximum - 0.01m, maximum, 0.0001m, -0.0001m);
            Winners(Compare(ComparisonCriterion.TotalCosts, a, b), maximum - 0.01m, 2, b);
            Winners(Compare(ComparisonCriterion.TotalRevenue, a, b), maximum, 2, b);
            Winners(Compare(ComparisonCriterion.Profit, a, b), 0.01m, 2, b);
            Winners(Compare(ComparisonCriterion.Roi, a, b), 0.0001m, 2, b);
            Winners(Compare(ComparisonCriterion.SalesProfitability, a, b), -0.0001m, 2, b);
        });

        await CheckCase("twenty participants are supported, including many ties", () =>
        {
            var models = Enumerable.Range(1, 20).Select(number => Current(1m, number <= 10 ? 2m : 3m, 100m, 50m)).ToArray();
            Winners(Compare(ComparisonCriterion.TotalRevenue, models), 3m, 20, models[10..]);
        });

        foreach (var count in new[] { 0, 1, 21 })
            await CheckCase($"rejects {count} models outside selection bounds", () =>
            {
                var models = Enumerable.Range(0, count).Select(_ => Current(1m, 2m, 100m, 50m)).ToArray();
                Check(Service.Compare(ProjectId, models, ComparisonCriterion.Profit) is { Response: null, SelectionError: not null });
            });

        await CheckCase("service rejects several models of the same concept", () =>
        {
            var a = Current(1m, 2m, 100m, 50m);
            var b = Current(1m, 3m, 200m, 66.6667m);
            b.ConceptVariant = a.ConceptVariant;
            b.ConceptVariantId = a.ConceptVariantId;
            Check(Service.Compare(ProjectId, [a, b], ComparisonCriterion.Profit) is { Response: null, SelectionError: not null });
        });

        await CheckCase("service rejects a model outside the selected project", () =>
        {
            var a = Current(1m, 2m, 100m, 50m);
            var b = Current(1m, 3m, 200m, 66.6667m);
            b.ConceptVariant.ProjectId = Guid.NewGuid();
            Check(Service.Compare(ProjectId, [a, b], ComparisonCriterion.Profit) is { Response: null, SelectionError: not null });
        });
    }

    private static FinancialModel Current(decimal costs, decimal revenue, decimal? roi, decimal? profitability)
    {
        var concept = new ConceptVariant { ProjectId = ProjectId, Name = "Fixture concept" };
        var model = new FinancialModel { ConceptVariant = concept, ConceptVariantId = concept.Id, ProjectDuration = 3,
            TotalCosts = costs, TotalRevenue = revenue, Profit = revenue - costs, Roi = roi, SalesProfitability = profitability };
        model.CalculationInputHash = CalculationFingerprint.Compute(model, concept);
        model.CalculationSnapshot = JsonSerializer.Serialize(new CalculationResult(CalculationStatus.Complete,
            new(costs, null, null, null, null), new(revenue, null, null), costs, revenue, model.Profit, roi, profitability,
            [], [], []), SavedCalculation.JsonOptions);
        return model;
    }

    private static CompareResponse Compare(ComparisonCriterion criterion, params FinancialModel[] models) =>
        Service.Compare(ProjectId, models, criterion).Response ?? throw new TestFailure("Comparison unexpectedly rejected.");

    private static void Winners(CompareResponse response, decimal best, int count, params FinancialModel[] models)
    {
        Check(response.State == "ready" && response.BestValue == best && response.ComparableCount == count);
        Check(response.WinnerModelIds.SequenceEqual(models.Select(model => model.Id)));
    }

    private static void Insufficient(CompareResponse response, int count) => Check(response.State == "insufficient_comparable_data"
        && response.ComparableCount == count && response.BestValue is null && response.WinnerModelIds.Count == 0);

    private static void Check(bool condition)
    {
        if (!condition) throw new TestFailure("Comparison service assertion failed.");
    }
}
