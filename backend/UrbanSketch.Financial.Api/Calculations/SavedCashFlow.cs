using UrbanSketch.Financial.Api.Models;

namespace UrbanSketch.Financial.Api.Calculations;

public sealed record SavedCashFlowState(string AllocationState, string FinancialCalculationState, string ResultState,
    IReadOnlyList<CashFlowPeriodResult>? Result, string? RestrictionCode);

public static class SavedCashFlow
{
    public static SavedCashFlowState Read(FinancialModel model, IReadOnlyCollection<CashFlow> periods)
    {
        ArgumentNullException.ThrowIfNull(model);
        ArgumentNullException.ThrowIfNull(periods);
        return Read(model, periods, SavedCalculation.Read(model));
    }

    internal static SavedCashFlowState Read(
        FinancialModel model, IReadOnlyCollection<CashFlow> periods, CalculationResponse financial)
    {

        var allocations = periods.Count <= CashFlowCalculationService.MaxPeriods
            ? periods.Select(period => new CashFlowAllocationPeriod(period.PeriodNumber, period.CostShare, period.RevenueShare)).ToArray()
            : [];
        var (allocationState, restrictionCode) = ReadAllocationState(model, periods, allocations);
        var hasSavedResult = model.CashFlowCalculationHash is not null || periods.Any(HasCalculatedValues);
        var unavailable = new SavedCashFlowState(allocationState, financial.State,
            hasSavedResult ? "stale" : "not_calculated", null, restrictionCode);

        if (allocationState != "configured" || !financial.IsCurrent || model.CashFlowCalculationHash is null
            || financial.Result is not { Status: CalculationStatus.Complete, TotalCosts: decimal costs,
                TotalRevenue: decimal revenue, PersistenceIssues: { Count: 0 } }
            || costs < 0 || !CashFlowCalculationService.IsStorableMoney(costs)
            || revenue < 0 || !CashFlowCalculationService.IsStorableMoney(revenue))
            return unavailable;

        var expectedHash = CashFlowCalculationFingerprint.Compute(model.CalculationInputHash!, costs, revenue,
            model.ProjectDuration, model.CashFlowAllocationRevision!.Value, allocations);
        if (model.CashFlowCalculationHash != expectedHash)
            return unavailable;

        var result = new List<CashFlowPeriodResult>(periods.Count);
        foreach (var period in periods.OrderBy(period => period.PeriodNumber))
        {
            if (period is not { PeriodCosts: decimal periodCosts, PeriodRevenue: decimal periodRevenue,
                    NetCashFlow: decimal net, CumulativeCashFlow: decimal cumulative }
                || periodCosts < 0 || !CashFlowCalculationService.IsStorableMoney(periodCosts)
                || periodRevenue < 0 || !CashFlowCalculationService.IsStorableMoney(periodRevenue)
                || !CashFlowCalculationService.IsStorableMoney(net) || !CashFlowCalculationService.IsStorableMoney(cumulative))
                return unavailable;

            result.Add(new(period.PeriodNumber, periodCosts, periodRevenue, net, cumulative));
        }

        return new(allocationState, financial.State, "current", result.AsReadOnly(), restrictionCode);
    }

    // Call after assigning the new duration, using the previous value read under the write lock.
    public static void MarkDurationChanged(FinancialModel model, int previousDuration)
    {
        ArgumentNullException.ThrowIfNull(model);
        if (model.ProjectDuration == previousDuration || model.CashFlowAllocationRevision is null)
            return;

        model.CashFlowAllocationRevision = Guid.NewGuid();
        model.CashFlowRequiresReconfiguration = true;
    }

    private static (string State, string? RestrictionCode) ReadAllocationState(FinancialModel model,
        IReadOnlyCollection<CashFlow> periods, IReadOnlyList<CashFlowAllocationPeriod> allocations)
    {
        if (model.ProjectDuration is < 1 or > CashFlowCalculationService.MaxPeriods)
            return ("unsupported_duration", "unsupported_duration");
        if (periods.Count > CashFlowCalculationService.MaxPeriods)
            return ("reconfiguration_required", "legacy_allocation_too_large");
        if (periods.Count == 0 && model.CashFlowAllocationRevision is null && !model.CashFlowRequiresReconfiguration)
            return ("not_configured", null);
        if (model.CashFlowRequiresReconfiguration || model.CashFlowAllocationRevision is null
            || model.CashFlowConfiguredDuration != model.ProjectDuration
            || periods.Any(period => period.FinancialModelId != model.Id)
            || CashFlowCalculationService.ValidateAllocation(model.ProjectDuration, allocations).Count != 0)
            return ("reconfiguration_required", null);

        return ("configured", null);
    }

    private static bool HasCalculatedValues(CashFlow period) => period.PeriodCosts.HasValue || period.PeriodRevenue.HasValue
        || period.NetCashFlow.HasValue || period.CumulativeCashFlow.HasValue;
}
