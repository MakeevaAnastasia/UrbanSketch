using System.Globalization;
using System.Text.Json;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Models;
using static CashFlowTestAssertions;

internal static class SavedCashFlowChecks
{
    public static void Run(Action<string, Action> test)
    {
        test("no allocation or primary snapshot", () => State(new FinancialModel { ProjectDuration = 3 },
            "not_configured", "not_calculated", "not_calculated"));

        test("confirmed allocation can be saved before the primary calculation", () =>
        {
            var model = Fixture(withFlows: false);
            model.CalculationSnapshot = null;
            model.CalculationInputHash = null;
            State(model, "configured", "not_calculated", "not_calculated");
        });

        test("confirmed allocation with primary result can await flow calculation", () =>
            State(Fixture(withFlows: false), "configured", "current", "not_calculated"));

        test("published rows require current inputs and are sorted even with unordered loaded entities", () =>
        {
            var model = Fixture();
            var state = SavedCashFlow.Read(model, model.CashFlows.Reverse().ToArray());
            Equal("configured", state.AllocationState);
            Equal("current", state.FinancialCalculationState);
            Equal("current", state.ResultState);
            Sequence(new[] { 1, 2, 3 }, state.Result!.Select(period => period.PeriodNumber));
            Equal(100000000m, state.Result![^1].CumulativeCashFlow);
        });

        test("changed financial parameters invalidate even if both saved hashes remain unchanged", () =>
        {
            var model = Fixture();
            var primaryHash = model.CalculationInputHash;
            var flowHash = model.CashFlowCalculationHash;
            model.LandCost++;
            Equal(primaryHash, model.CalculationInputHash);
            Equal(flowHash, model.CashFlowCalculationHash);
            State(model, "configured", "stale", "stale");
        });

        test("changed source TEP invalidate flows before the primary recalculation", () =>
        {
            var model = Fixture();
            model.ConceptVariant.ResidentialArea++;
            State(model, "configured", "stale", "stale");
        });

        test("missing primary snapshot hides previously calculated flows", () =>
        {
            var model = Fixture();
            model.CalculationSnapshot = null;
            State(model, "configured", "not_calculated", "stale");
        });

        test("a persisted partial snapshot cannot authorize annual sums", () =>
        {
            var model = Fixture();
            var basis = SavedCalculation.Read(model).Result!;
            model.CalculationSnapshot = JsonSerializer.Serialize(basis with { Status = CalculationStatus.Incomplete },
                SavedCalculation.JsonOptions);
            State(model, "configured", "current", "stale");
        });

        test("a repeated identical primary calculation preserves current flows", () =>
        {
            var model = Fixture();
            SavePrimaryCalculation(model);
            State(model, "configured", "current", "current");
        });

        test("new primary calculation requires new annual results", () =>
        {
            var model = Fixture();
            model.LandCost++;
            SavePrimaryCalculation(model);
            State(model, "configured", "current", "stale");
        });

        test("primary totals are in the annual hash in addition to the primary fingerprint", () =>
        {
            var model = Fixture();
            var basis = SavedCalculation.Read(model).Result!;
            model.CalculationSnapshot = JsonSerializer.Serialize(basis with { TotalRevenue = basis.TotalRevenue + 1m },
                SavedCalculation.JsonOptions);
            State(model, "configured", "current", "stale");
        });

        test("nullable ratios do not make a complete zero-denominator model unavailable", () =>
        {
            var model = Fixture();
            model.LandCost = 0;
            var basis = SavePrimaryCalculation(model);
            Equal<decimal?>(null, basis.Roi);
            SaveAnnualCalculation(model, basis);
            State(model, "configured", "current", "current");
        });

        test("normalized algebraically equal shares, ordering and culture preserve fingerprint", () =>
        {
            CashFlowAllocationPeriod[] input = [new(1, 1.2300m, 100m), new(2, 98.7700m, 0m)];
            CashFlowAllocationPeriod[] equivalent = [new(2, 98.77m, 0.00000m), new(1, 1.23m, 100.00000m)];
            var revision = Guid.Parse("ebfefb62-5b58-4c0a-aad2-b16962f27293");
            var previousCulture = CultureInfo.CurrentCulture;
            try
            {
                CultureInfo.CurrentCulture = new("en-US");
                var fingerprint = CashFlowCalculationFingerprint.Compute("ABC", 10.50m, 0m, 2, revision, input);
                CultureInfo.CurrentCulture = new("ru-RU");
                Equal(fingerprint, CashFlowCalculationFingerprint.Compute("ABC", 10.5m, 0.00m, 2, revision, equivalent));
                Check(fingerprint.Length == 64 && fingerprint.All(Uri.IsHexDigit));
            }
            finally
            {
                CultureInfo.CurrentCulture = previousCulture;
            }
        });

        test("changing only the allocation revision invalidates the saved flow hash", () =>
        {
            var model = Fixture();
            model.CashFlowAllocationRevision = Guid.NewGuid();
            State(model, "configured", "current", "stale");
        });

        test("changed shares invalidate even when their sum and the revision are unchanged", () =>
        {
            var model = Fixture();
            var periods = model.CashFlows.ToArray();
            periods[0].CostShare--;
            periods[1].CostShare++;
            State(model, "configured", "current", "stale");
        });

        test("a hash produced with an earlier annual algorithm version is stale", () =>
        {
            var model = Fixture();
            var basis = SavedCalculation.Read(model).Result!;
            model.CashFlowCalculationHash = CashFlowCalculationFingerprint.Compute(model.CalculationInputHash!,
                basis.TotalCosts!.Value, basis.TotalRevenue!.Value, model.ProjectDuration,
                model.CashFlowAllocationRevision!.Value, Allocations(model), "cash-flow-test-previous-version");
            State(model, "configured", "current", "stale");
        });

        test("duration is part of the fingerprint independently from the primary hash and allocation", () =>
        {
            var model = Fixture();
            var basis = SavedCalculation.Read(model).Result!;
            var hashForDifferentDuration = CashFlowCalculationFingerprint.Compute(model.CalculationInputHash!,
                basis.TotalCosts!.Value, basis.TotalRevenue!.Value, 4, model.CashFlowAllocationRevision!.Value, Allocations(model));
            Check(hashForDifferentDuration != model.CashFlowCalculationHash);
        });

        test("duration changes preserve rows and keep reconfiguration required after change back", () =>
        {
            var model = Fixture();
            var revision = model.CashFlowAllocationRevision;
            var allocations = Allocations(model);
            var ids = model.CashFlows.Select(period => period.Id).ToArray();
            var savedHash = model.CashFlowCalculationHash;
            model.ProjectDuration = 2;
            SavedCashFlow.MarkDurationChanged(model, 3);
            State(model, "reconfiguration_required", "stale", "stale");
            var shortenedRevision = model.CashFlowAllocationRevision;
            Check(revision != shortenedRevision && model.CashFlowRequiresReconfiguration);

            model.ProjectDuration = 3;
            SavedCashFlow.MarkDurationChanged(model, 2);
            Check(shortenedRevision != model.CashFlowAllocationRevision && model.CashFlowRequiresReconfiguration);
            Equal<int?>(3, model.CashFlowConfiguredDuration);
            Equal(savedHash, model.CashFlowCalculationHash);
            Sequence(allocations, Allocations(model));
            Sequence(ids, model.CashFlows.Select(period => period.Id));
            Equal<decimal?>(100000000m, model.CashFlows.Last().CumulativeCashFlow);
            State(model, "reconfiguration_required", "current", "stale");
        });

        test("reading mismatched duration is protected before the write hook is connected", () =>
        {
            var model = Fixture();
            model.ProjectDuration++;
            State(model, "reconfiguration_required", "stale", "stale");
        });

        test("no-op duration update preserves current flows and revision", () =>
        {
            var model = Fixture();
            var revision = model.CashFlowAllocationRevision;
            SavedCashFlow.MarkDurationChanged(model, model.ProjectDuration);
            Equal(revision, model.CashFlowAllocationRevision);
            Check(!model.CashFlowRequiresReconfiguration);
            State(model, "configured", "current", "current");
        });

        test("changing the duration of a new model does not manufacture an allocation", () =>
        {
            var model = new FinancialModel { ProjectDuration = 2 };
            SavedCashFlow.MarkDurationChanged(model, 3);
            Equal<Guid?>(null, model.CashFlowAllocationRevision);
            Check(!model.CashFlowRequiresReconfiguration && model.CashFlows.Count == 0);
            State(model, "not_configured", "not_calculated", "not_calculated");
        });

        test("legacy duration above limit does not prevent reading a current primary result", () =>
        {
            var model = Fixture();
            model.ProjectDuration = 250;
            SavePrimaryCalculation(model);
            Equal("unsupported_duration", State(model, "unsupported_duration", "current", "stale").RestrictionCode);
        });

        test("legacy rows without metadata are retained for reconfiguration, with amounts hidden", () =>
        {
            var model = Fixture();
            model.CashFlowAllocationRevision = null;
            model.CashFlowConfiguredDuration = null;
            model.CashFlowCalculationHash = null;
            State(model, "reconfiguration_required", "current", "stale");
            Equal(3, model.CashFlows.Count);
        });

        test("oversized legacy allocation reports a restriction instead of publishing rows", () =>
        {
            var model = new FinancialModel { ProjectDuration = 100 };
            foreach (var number in Enumerable.Range(1, 101))
                model.CashFlows.Add(new CashFlow { FinancialModelId = model.Id, PeriodNumber = number });
            Equal("legacy_allocation_too_large", State(model, "reconfiguration_required", "not_calculated", "not_calculated").RestrictionCode);
        });

        test("incomplete annual result is stale even when the annual hash matches", () =>
        {
            var model = Fixture();
            model.CashFlows.First().NetCashFlow = null;
            State(model, "configured", "current", "stale");
        });

        test("missing hash hides saved values without deleting them", () =>
        {
            var model = Fixture();
            model.CashFlowCalculationHash = null;
            State(model, "configured", "current", "stale");
            Equal<decimal?>(100000000m, model.CashFlows.Last().CumulativeCashFlow);
        });

        test("wrong model or missing annual row prevents publication", () =>
        {
            var model = Fixture();
            var last = model.CashFlows.Last();
            last.FinancialModelId = Guid.NewGuid();
            State(model, "reconfiguration_required", "current", "stale");
            model.CashFlows.Remove(last);
            State(model, "reconfiguration_required", "current", "stale");
        });

        test("unrepresentable stored amounts cannot be published", () =>
        {
            var model = Fixture();
            model.CashFlows.First().CumulativeCashFlow = decimal.MinValue;
            State(model, "configured", "current", "stale");
        });
    }

    private static SavedCashFlowState State(FinancialModel model, string allocation, string financial, string result)
    {
        var state = SavedCashFlow.Read(model, model.CashFlows.ToArray());
        Equal(allocation, state.AllocationState);
        Equal(financial, state.FinancialCalculationState);
        Equal(result, state.ResultState);
        Equal(result == "current", state.Result is not null);
        return state;
    }

    private static FinancialModel Fixture(bool withFlows = true)
    {
        var concept = new ConceptVariant { ResidentialArea = 1000, CommercialArea = 200,
            ConstructionResidentialArea = 1000, ConstructionCommercialArea = 200 };
        var model = new FinancialModel { ConceptVariantId = concept.Id, ConceptVariant = concept,
            ProjectDuration = 3, CashFlowConfiguredDuration = 3, CashFlowAllocationRevision = Guid.NewGuid(),
            LandCost = 150000000m, ResidentialSalePrice = 250000m };
        model.CashFlows = new List<CashFlow>
        {
            new() { FinancialModelId = model.Id, PeriodNumber = 1, CostShare = 60, RevenueShare = 0 },
            new() { FinancialModelId = model.Id, PeriodNumber = 2, CostShare = 40, RevenueShare = 20 },
            new() { FinancialModelId = model.Id, PeriodNumber = 3, CostShare = 0, RevenueShare = 80 }
        };
        var basis = SavePrimaryCalculation(model);
        if (withFlows)
            SaveAnnualCalculation(model, basis);
        return model;
    }

    private static CashFlowAllocationPeriod[] Allocations(FinancialModel model) => model.CashFlows
        .Select(flow => new CashFlowAllocationPeriod(flow.PeriodNumber, flow.CostShare, flow.RevenueShare)).ToArray();

    private static CalculationResult SavePrimaryCalculation(FinancialModel model)
    {
        var result = new FinancialCalculationService().Calculate(model, model.ConceptVariant);
        Check(result.CanPersistToCurrentSchema);
        model.CalculationInputHash = CalculationFingerprint.Compute(model, model.ConceptVariant);
        model.CalculationSnapshot = JsonSerializer.Serialize(result, SavedCalculation.JsonOptions);
        return result;
    }

    private static void SaveAnnualCalculation(FinancialModel model, CalculationResult basis)
    {
        var allocations = Allocations(model);
        var result = new CashFlowCalculationService().Calculate(basis.TotalCosts, basis.TotalRevenue, model.ProjectDuration, allocations);
        Check(result.IsSuccessful);
        foreach (var period in result.Periods)
        {
            var row = model.CashFlows.Single(flow => flow.PeriodNumber == period.PeriodNumber);
            row.PeriodCosts = period.PeriodCosts;
            row.PeriodRevenue = period.PeriodRevenue;
            row.NetCashFlow = period.NetCashFlow;
            row.CumulativeCashFlow = period.CumulativeCashFlow;
        }

        model.CashFlowCalculationHash = CashFlowCalculationFingerprint.Compute(model.CalculationInputHash!,
            basis.TotalCosts!.Value, basis.TotalRevenue!.Value, model.ProjectDuration, model.CashFlowAllocationRevision!.Value, allocations);
    }
}
