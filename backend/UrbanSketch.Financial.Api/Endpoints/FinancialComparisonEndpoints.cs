using Microsoft.EntityFrameworkCore;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Dtos;
using UrbanSketch.Financial.Api.Validation;

namespace UrbanSketch.Financial.Api.Endpoints;

public static class FinancialComparisonEndpoints
{
    public static IEndpointRouteBuilder MapFinancialComparisonEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/financial-models/compare", CompareAsync).WithName("CompareFinancialModels");
        return endpoints;
    }

    private static async Task<IResult> CompareAsync(HttpRequest request, FinancialDbContext db,
        FinancialComparisonService comparison, CancellationToken cancellationToken)
    {
        var (input, error) = await ApiRequestJson.ReadAsync<CompareRequest>(request, cancellationToken);
        if (error is not null) return error;

        var errors = new Dictionary<string, string[]>();
        var projectId = input!.ProjectId;
        var ids = input.ModelIds;
        if (projectId == Guid.Empty) errors["projectId"] = ["Укажите непустой UUID проекта."];
        if (ids is not { Length: >= FinancialComparisonService.MinModels and <= FinancialComparisonService.MaxModels })
            errors["modelIds"] = [FinancialComparisonService.ModelCountError];
        else if (ids.Contains(Guid.Empty) || ids.Distinct().Count() != ids.Length)
            errors["modelIds"] = ["Идентификаторы моделей должны быть непустыми и уникальными."];

        ComparisonCriterion? criterion = input.Criterion switch
        {
            "totalCosts" => ComparisonCriterion.TotalCosts,
            "totalRevenue" => ComparisonCriterion.TotalRevenue,
            "profit" => ComparisonCriterion.Profit,
            "roi" => ComparisonCriterion.Roi,
            "salesProfitability" => ComparisonCriterion.SalesProfitability,
            _ => null
        };
        if (criterion is null) errors["criterion"] = ["Выберите поддерживаемый финансовый критерий."];
        if (errors.Count != 0) return Results.ValidationProblem(errors);

        // One statement reads the selected project's existence, models, snapshots and source TEP together.
        var rows = await db.FinancialModels.AsNoTracking().AsSingleQuery().Include(model => model.ConceptVariant)
            .Where(model => ids!.Contains(model.Id))
            .Select(model => new { Model = model, ProjectExists = db.Projects.Any(project => project.Id == projectId) })
            .ToListAsync(cancellationToken);
        if (rows.Count != ids!.Length || !rows[0].ProjectExists) return Results.NotFound();

        var byId = rows.ToDictionary(row => row.Model.Id, row => row.Model);
        var (response, selectionError) = comparison.Compare(projectId, ids.Select(id => byId[id]).ToArray(), criterion!.Value);
        return selectionError is not null ? ApiRequestJson.Invalid("modelIds", selectionError)
            : Results.Json(response, SavedCalculation.JsonOptions);
    }
}
