using System.Text.Json.Serialization;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Validation;

namespace UrbanSketch.Financial.Api.Dtos;

internal sealed record SaveCashFlowAllocationRequest
{
    public required Guid? ExpectedAllocationRevision { get; init; }
    public required int ExpectedDurationYears { get; init; }
    public bool ConfirmReconfiguration { get; init; }
    public required CashFlowAllocationPeriodRequest?[]? Periods { get; init; }
}

internal sealed record CashFlowAllocationPeriodRequest
{
    public required int PeriodNumber { get; init; }
    [JsonConverter(typeof(CashFlowShareJsonConverter))]
    public decimal? CostShare { get; init; }
    [JsonConverter(typeof(CashFlowShareJsonConverter))]
    public decimal? RevenueShare { get; init; }
}

internal sealed record CalculateCashFlowsRequest
{
    public required Guid ExpectedAllocationRevision { get; init; }
}

internal sealed record CashFlowResponse(Guid ModelId, int ProjectDuration, int MaxPeriods, string AllocationState,
    Guid? AllocationRevision, int? ConfiguredDuration, IReadOnlyList<CashFlowAllocationPeriod> Periods,
    string FinancialCalculationState, IReadOnlyList<string> MissingInputs, string ResultState,
    CashFlowResultResponse? Result, string? RestrictionCode);

internal sealed record CashFlowResultResponse(IReadOnlyList<CashFlowPeriodResult> Periods);
