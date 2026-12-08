using UrbanSketch.Financial.Api.Dtos;
using UrbanSketch.Financial.Api.Models;

namespace UrbanSketch.Financial.Api.Calculations;

public sealed class FinancialComparisonService
{
    public const int MinModels = 2;
    public const int MaxModels = 20;
    internal static readonly string ModelCountError = $"Выберите от {MinModels} до {MaxModels} моделей.";

    public (CompareResponse? Response, string? SelectionError) Compare(Guid projectId,
        IReadOnlyList<FinancialModel> models, ComparisonCriterion criterion)
    {
        if (models.Count is < MinModels or > MaxModels) return (null, ModelCountError);
        if (models.Any(model => model.ConceptVariant.ProjectId != projectId))
            return (null, "Все модели должны принадлежать выбранному проекту.");
        if (models.Select(model => model.ConceptVariantId).Distinct().Count() != models.Count)
            return (null, "Выберите одну финансовую модель для каждой концепции.");

        (ComparisonDirection Direction, Func<ComparisonMetrics, decimal?> Value) rule = criterion switch
        {
            ComparisonCriterion.TotalCosts => (ComparisonDirection.Minimize, metrics => metrics.TotalCosts),
            ComparisonCriterion.TotalRevenue => (ComparisonDirection.Maximize, metrics => metrics.TotalRevenue),
            ComparisonCriterion.Profit => (ComparisonDirection.Maximize, metrics => metrics.Profit),
            ComparisonCriterion.Roi => (ComparisonDirection.Maximize, metrics => metrics.Roi),
            ComparisonCriterion.SalesProfitability => (ComparisonDirection.Maximize, metrics => metrics.SalesProfitability),
            _ => throw new ArgumentOutOfRangeException(nameof(criterion))
        };

        var items = models.Select(ReadItem).ToArray();
        var eligible = items.Where(item => item.Metrics is not null)
            .Select(item => (item.ModelId, Value: rule.Value(item.Metrics!)))
            .Where(item => item.Value.HasValue).ToArray();
        if (eligible.Length < MinModels)
            return (new(projectId, criterion, rule.Direction, "insufficient_comparable_data", eligible.Length, null, [], items), null);

        var best = rule.Direction == ComparisonDirection.Minimize ? eligible.Min(item => item.Value) : eligible.Max(item => item.Value);
        var winners = eligible.Where(item => item.Value == best).Select(item => item.ModelId).ToArray();
        return (new(projectId, criterion, rule.Direction, "ready", eligible.Length, best, winners, items), null);
    }

    private static ComparisonItem ReadItem(FinancialModel model)
    {
        var calculation = SavedCalculation.Read(model);
        ComparisonMetrics? metrics = null;
        if (calculation.IsCurrent)
        {
            if (calculation.Result is not { Status: CalculationStatus.Complete, CanPersistToCurrentSchema: true } result)
                throw new InvalidOperationException("Invalid persisted financial result.");
            metrics = new(result.TotalCosts, result.TotalRevenue, result.Profit, result.Roi, result.SalesProfitability);
        }

        return new(model.ConceptVariantId, model.ConceptVariant.Name, model.Id, calculation.State, metrics);
    }
}
