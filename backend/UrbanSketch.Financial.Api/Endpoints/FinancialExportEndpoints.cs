using Microsoft.EntityFrameworkCore;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Exports;

namespace UrbanSketch.Financial.Api.Endpoints;

internal static class FinancialExportEndpoints
{
    internal static void MapFinancialExport(this RouteGroupBuilder models)
    {
        models.MapGet("/{id:guid}/export.csv", ExportAsync);
    }

    private static async Task<IResult> ExportAsync(
        Guid id, HttpContext context, FinancialDbContext db, CancellationToken cancellationToken)
    {
        context.Response.OnStarting(() =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Task.CompletedTask;
        });
        var model = await db.FinancialModels.AsNoTracking().AsSingleQuery()
            .Include(model => model.ConceptVariant).ThenInclude(concept => concept.Project)
            .Include(model => model.CashFlows)
            .SingleOrDefaultAsync(model => model.Id == id, cancellationToken);
        if (model is null)
            return Problem(404, "model_not_found", "Финансовая модель не найдена.");

        var calculation = SavedCalculation.Read(model);
        if (calculation.State == "not_calculated")
            return Problem(409, "calculation_not_calculated", "Сначала выполните основной финансовый расчёт.");
        if (calculation.State == "stale")
            return Problem(409, "calculation_stale", "Основной расчёт устарел. Выполните его повторно.");
        if (!calculation.IsCurrent || calculation.Result is not
            {
                CanPersistToCurrentSchema: true,
                TotalCosts: not null, TotalRevenue: not null, Profit: not null,
                Costs: { Residential: not null, Commercial: not null, Parking: not null, Land: not null, Additional: not null },
                Revenue: { Residential: not null, Commercial: not null, Parking: not null }
            } result)
            throw new InvalidOperationException("Invalid stored calculation result.");

        var cashFlows = SavedCashFlow.Read(model, model.CashFlows.ToArray(), calculation);
        var csv = FinancialCsv.Serialize(model, result, cashFlows);
        return Results.File(csv, "text/csv; charset=utf-8", $"urbansketch-{model.Id:D}.csv");
    }

    private static IResult Problem(int status, string code, string title) =>
        Results.Problem(type: "about:blank", statusCode: status, title: title,
            extensions: new Dictionary<string, object?> { ["code"] = code });
}
