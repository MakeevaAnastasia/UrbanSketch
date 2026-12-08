namespace UrbanSketch.Financial.Api.Dtos;

internal sealed record CompareRequest
{
    public required Guid ProjectId { get; init; }
    public required Guid[]? ModelIds { get; init; }
    public required string? Criterion { get; init; }
}

public enum ComparisonCriterion { TotalCosts, TotalRevenue, Profit, Roi, SalesProfitability }
public enum ComparisonDirection { Minimize, Maximize }

public sealed record ComparisonMetrics(decimal? TotalCosts, decimal? TotalRevenue, decimal? Profit,
    decimal? Roi, decimal? SalesProfitability);

public sealed record ComparisonItem(Guid ConceptId, string ConceptName, Guid ModelId, string CalculationState,
    ComparisonMetrics? Metrics);

public sealed record CompareResponse(Guid ProjectId, ComparisonCriterion Criterion, ComparisonDirection Direction,
    string State, int ComparableCount, decimal? BestValue, IReadOnlyList<Guid> WinnerModelIds, IReadOnlyList<ComparisonItem> Items);
