using Microsoft.EntityFrameworkCore;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Dtos;
using UrbanSketch.Financial.Api.Models;
using UrbanSketch.Financial.Api.Validation;

namespace UrbanSketch.Financial.Api.Endpoints;

public static class CashFlowEndpoints
{
    public static IEndpointRouteBuilder MapCashFlowEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var flows = endpoints.MapGroup("/api/financial-models/{id:guid}/cash-flows");
        flows.MapGet("", GetAsync).WithName("GetCashFlows");
        flows.MapPut("", SaveAllocationAsync).WithName("SaveCashFlowAllocation");
        flows.MapPost("/calculate", CalculateAsync).WithName("CalculateCashFlows");
        return endpoints;
    }

    private static async Task<IResult> GetAsync(Guid id, FinancialDbContext db, CancellationToken ct)
    {
        // A single statement reads the model, its inputs and its bounded allocation in one PostgreSQL snapshot.
        var model = await db.FinancialModels.AsNoTracking().AsSingleQuery().Include(model => model.ConceptVariant)
            .Include(model => model.CashFlows.OrderBy(period => period.PeriodNumber).Take(CashFlowCalculationService.MaxPeriods + 1))
            .SingleOrDefaultAsync(model => model.Id == id, ct);
        return model is null ? Results.NotFound() : Results.Ok(Response(model, model.CashFlows.ToArray()));
    }

    private static async Task<IResult> SaveAllocationAsync(Guid id, HttpRequest request, FinancialDbContext db, CancellationToken ct)
    {
        var (input, error) = await CashFlowRequestJson.ReadAsync<SaveCashFlowAllocationRequest>(request, ct);
        if (error is not null) return error;
        if (input!.ExpectedAllocationRevision == Guid.Empty)
            return CashFlowRequestJson.Invalid("expectedAllocationRevision", "Укажите непустой UUID или null при первом сохранении.");
        if (input.Periods is null)
            return CashFlowRequestJson.Invalid("periods", "Требуется массив периодов.");

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            var model = await FinancialModelWriteLock.LoadAsync(db, id, ct);
            if (model is null) return Results.NotFound();
            if (model.ProjectDuration != input.ExpectedDurationYears)
                return Problem(409, "duration_conflict", "Срок проекта изменился. Обновите распределение.");
            if (model.CashFlowAllocationRevision != input.ExpectedAllocationRevision)
                return RevisionConflict();

            var rows = await LoadPeriodsAsync(db, id, ct);
            var state = SavedCashFlow.Read(model, rows);
            if (state.RestrictionCode is not null) return Restricted(state.RestrictionCode);
            if (state.AllocationState == "reconfiguration_required" && !input.ConfirmReconfiguration)
                return ReconfigurationRequired();

            var requested = new CashFlowAllocationPeriod[input.Periods.Length];
            for (var index = 0; index < requested.Length; index++)
            {
                var period = input.Periods[index];
                if (period is null) return CashFlowRequestJson.Invalid($"periods[{index}]", "Требуется объект периода.");
                requested[index] = new(period.PeriodNumber, period.CostShare, period.RevenueShare);
            }

            var issues = CashFlowCalculationService.ValidateAllocation(model.ProjectDuration, requested);
            if (issues.Count != 0) return Validation(issues);
            var ordered = requested.OrderBy(period => period.PeriodNumber).ToArray();
            if (state.AllocationState == "configured" && ordered.SequenceEqual(rows.Select(Allocation)))
                return Results.Ok(Response(model, rows));

            rows = ReplaceAllocation(db, model, rows, ordered);
            await db.SaveChangesAsync(ct);
            var response = Response(model, rows);
            await transaction.CommitAsync(ct);
            return Results.Ok(response);
        }
        catch (Exception exception) when (IsConflict(exception)) { return WriteConflict(); }
    }

    private static async Task<IResult> CalculateAsync(Guid id, HttpRequest request, FinancialDbContext db,
        CashFlowCalculationService calculator, CancellationToken ct)
    {
        var (input, error) = await CashFlowRequestJson.ReadAsync<CalculateCashFlowsRequest>(request, ct);
        if (error is not null) return error;
        if (input!.ExpectedAllocationRevision == Guid.Empty)
            return CashFlowRequestJson.Invalid("expectedAllocationRevision", "Укажите непустой UUID ревизии.");

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            var model = await FinancialModelWriteLock.LoadAsync(db, id, ct);
            if (model is null) return Results.NotFound();
            var rows = await LoadPeriodsAsync(db, id, ct);
            var state = SavedCashFlow.Read(model, rows);
            if (state.RestrictionCode is not null) return Restricted(state.RestrictionCode);
            if (state.AllocationState == "not_configured")
                return Problem(409, "allocation_not_configured", "Сначала сохраните распределение долей.");
            if (model.CashFlowAllocationRevision is Guid revision && revision != input.ExpectedAllocationRevision)
                return RevisionConflict();
            if (state.AllocationState != "configured") return ReconfigurationRequired();

            var missingInputs = MissingInputs(model);
            if (missingInputs.Count != 0)
                return Problem(409, "financial_inputs_incomplete", "Укажите недостающие строительные площади.",
                    new() { ["missingInputs"] = missingInputs });
            if (state.FinancialCalculationState == "stale")
                return Problem(409, "financial_calculation_stale", "Обновите основной финансовый расчёт.");
            if (state.FinancialCalculationState != "current")
                return Problem(409, "financial_calculation_required", "Сначала выполните основной финансовый расчёт.");

            var financial = SavedCalculation.Read(model).Result!;
            if (financial is not { Status: CalculationStatus.Complete, PersistenceIssues: { Count: 0 } })
                return Problem(422, "cash_flow_calculation_failed", "Основные итоги не подходят для расчёта потоков.");
            var allocations = rows.Select(Allocation).ToArray();
            var result = calculator.Calculate(financial.TotalCosts, financial.TotalRevenue, model.ProjectDuration, allocations);
            if (!result.IsSuccessful)
                return Problem(422, "cash_flow_calculation_failed", "Невозможно рассчитать денежные потоки.",
                    new() { ["errors"] = result.Errors });

            for (var index = 0; index < rows.Length; index++)
            {
                var period = result.Periods[index];
                rows[index].PeriodCosts = period.PeriodCosts;
                rows[index].PeriodRevenue = period.PeriodRevenue;
                rows[index].NetCashFlow = period.NetCashFlow;
                rows[index].CumulativeCashFlow = period.CumulativeCashFlow;
            }

            model.CashFlowCalculationHash = CashFlowCalculationFingerprint.Compute(model.CalculationInputHash!,
                financial.TotalCosts!.Value, financial.TotalRevenue!.Value, model.ProjectDuration,
                input.ExpectedAllocationRevision, allocations);
            await db.SaveChangesAsync(ct);
            var response = Response(model, rows);
            await transaction.CommitAsync(ct);
            return Results.Ok(response);
        }
        catch (Exception exception) when (IsConflict(exception)) { return WriteConflict(); }
    }

    private static Task<CashFlow[]> LoadPeriodsAsync(FinancialDbContext db, Guid modelId, CancellationToken ct) =>
        db.CashFlows.Where(period => period.FinancialModelId == modelId).OrderBy(period => period.PeriodNumber)
            .Take(CashFlowCalculationService.MaxPeriods + 1).ToArrayAsync(ct);

    private static CashFlow[] ReplaceAllocation(FinancialDbContext db, FinancialModel model,
        CashFlow[] existing, CashFlowAllocationPeriod[] requested)
    {
        var existingByYear = existing.ToDictionary(period => period.PeriodNumber);
        var rows = new CashFlow[requested.Length];
        for (var index = 0; index < requested.Length; index++)
        {
            var period = requested[index];
            if (!existingByYear.Remove(period.PeriodNumber, out var row))
            {
                row = new CashFlow { FinancialModelId = model.Id, PeriodNumber = period.PeriodNumber };
                db.CashFlows.Add(row);
            }

            row.CostShare = period.CostShare!.Value;
            row.RevenueShare = period.RevenueShare!.Value;
            row.PeriodCosts = row.PeriodRevenue = row.NetCashFlow = row.CumulativeCashFlow = null;
            rows[index] = row;
        }

        db.CashFlows.RemoveRange(existingByYear.Values);
        model.CashFlowAllocationRevision = Guid.NewGuid();
        model.CashFlowConfiguredDuration = model.ProjectDuration;
        model.CashFlowRequiresReconfiguration = false;
        model.CashFlowCalculationHash = null;
        return rows;
    }

    private static CashFlowAllocationPeriod Allocation(CashFlow period) =>
        new(period.PeriodNumber, period.CostShare, period.RevenueShare);

    private static CashFlowResponse Response(FinancialModel model, CashFlow[] rows)
    {
        var state = SavedCashFlow.Read(model, rows);
        var periods = rows.Length > CashFlowCalculationService.MaxPeriods ? []
            : rows.OrderBy(period => period.PeriodNumber).Select(Allocation).ToArray();
        return new(model.Id, model.ProjectDuration, CashFlowCalculationService.MaxPeriods, state.AllocationState,
            model.CashFlowAllocationRevision, model.CashFlowConfiguredDuration, periods, state.FinancialCalculationState,
            MissingInputs(model), state.ResultState, state.Result is null ? null : new(state.Result), state.RestrictionCode);
    }

    private static IReadOnlyList<string> MissingInputs(FinancialModel model)
    {
        var areas = ConstructionAreaResolver.Resolve(model, model.ConceptVariant);
        var missing = new List<string>(2);
        if (areas.ResidentialArea is null) missing.Add("constructionResidentialArea");
        if (areas.CommercialArea is null) missing.Add("constructionCommercialArea");
        return missing;
    }

    private static IResult Validation(IReadOnlyList<CalculationIssue> issues) => Results.ValidationProblem(issues
        .GroupBy(issue => issue.Field).ToDictionary(group => group.Key, group => group.Select(issue => issue.Message).ToArray()));

    private static IResult Restricted(string code) => Problem(422, code, code == "unsupported_duration"
        ? "Срок проекта выходит за пределы, поддерживаемые денежными потоками."
        : "Сохранённое распределение превышает допустимое число периодов.",
        new() { ["maxPeriods"] = CashFlowCalculationService.MaxPeriods });

    private static IResult RevisionConflict() => Problem(409, "allocation_revision_conflict", "Распределение изменилось. Обновите данные.");

    private static IResult ReconfigurationRequired() => Problem(409, "reconfiguration_required", "Подтвердите распределение для текущего срока.");

    private static IResult WriteConflict() => Problem(409, "concurrency_conflict", "Данные меняются другим запросом. Повторите операцию.");

    private static bool IsConflict(Exception error) => error is DbUpdateConcurrencyException || FinancialModelWriteLock.IsConflict(error);

    private static IResult Problem(int status, string code, string title, Dictionary<string, object?>? extensions = null)
    {
        extensions ??= new();
        extensions["code"] = code;
        return Results.Problem(statusCode: status, title: title, extensions: extensions);
    }
}
