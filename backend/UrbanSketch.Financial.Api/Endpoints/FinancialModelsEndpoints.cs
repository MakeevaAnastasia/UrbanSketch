using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Dtos;
using UrbanSketch.Financial.Api.Models;
using UrbanSketch.Financial.Api.Validation;

namespace UrbanSketch.Financial.Api.Endpoints;

public static class FinancialModelsEndpoints
{
    public static IEndpointRouteBuilder MapFinancialModelsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var models = endpoints.MapGroup("/api/financial-models");
        models.MapFinancialExport();
        models.MapPost("", CreateAsync).WithName("CreateFinancialModel");
        models.MapGet("/{id:guid}", GetAsync).WithName("GetFinancialModel");
        models.MapPut("/{id:guid}", UpdateAsync).WithName("UpdateFinancialModel");
        models.MapDelete("/{id:guid}", DeleteAsync).WithName("DeleteFinancialModel");
        endpoints.MapGet("/api/concepts/{id:guid}/financial-models", ListAsync).WithName("GetConceptFinancialModels");
        return endpoints;
    }

    private static async Task<Results<Created<FinancialModelResponse>, ValidationProblem, NotFound>> CreateAsync(
        HttpRequest request, FinancialDbContext db, CancellationToken cancellationToken)
    {
        var (input, errors) = await FinancialModelValidation.ReadAsync<CreateFinancialModelRequest>(request, cancellationToken);
        if (errors.Count != 0) return TypedResults.ValidationProblem(errors);
        var conceptId = input!.ConceptVariantId!.Value;
        if (!await db.ConceptVariants.AsNoTracking().AnyAsync(v => v.Id == conceptId, cancellationToken))
            return TypedResults.NotFound();
        var model = new FinancialModel { ConceptVariantId = conceptId };
        FinancialModelValidation.Apply(input, model);
        db.FinancialModels.Add(model);
        try { await db.SaveChangesAsync(cancellationToken); }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.ForeignKeyViolation })
        {
            // The concept can disappear between the existence check and INSERT.
            return TypedResults.NotFound();
        }
        return TypedResults.Created($"/api/financial-models/{model.Id}", FinancialModelResponseMapping.FromEntity(model));
    }

    private static async Task<Results<Ok<FinancialModelResponse>, NotFound>> GetAsync(
        Guid id, FinancialDbContext db, CancellationToken cancellationToken)
    {
        var model = await db.FinancialModels.AsNoTracking().Include(m => m.ConceptVariant).Where(m => m.Id == id).SingleOrDefaultAsync(cancellationToken);
        return model == null ? TypedResults.NotFound() : TypedResults.Ok(FinancialModelResponseMapping.FromEntity(model));
    }

    private static async Task<Results<Ok<List<FinancialModelResponse>>, NotFound>> ListAsync(
        Guid id, FinancialDbContext db, CancellationToken cancellationToken)
    {
        if (!await db.ConceptVariants.AsNoTracking().AnyAsync(v => v.Id == id, cancellationToken))
            return TypedResults.NotFound();
        var models = await db.FinancialModels.AsNoTracking().Include(m => m.ConceptVariant).Where(m => m.ConceptVariantId == id)
            .OrderBy(m => m.Id).ToListAsync(cancellationToken);
        return TypedResults.Ok(models.Select(FinancialModelResponseMapping.FromEntity).ToList());
    }

    private static async Task<IResult> UpdateAsync(
        Guid id, HttpRequest request, FinancialDbContext db, CancellationToken cancellationToken)
    {
        var (input, errors) = await FinancialModelValidation.ReadAsync<UpdateFinancialModelRequest>(request, cancellationToken);
        if (errors.Count != 0)
            return await db.FinancialModels.AnyAsync(model => model.Id == id, cancellationToken)
                ? TypedResults.ValidationProblem(errors) : TypedResults.NotFound();

        await using var transaction = db.Database.IsNpgsql() ? await db.Database.BeginTransactionAsync(cancellationToken) : null;
        try
        {
            var model = await FinancialModelWriteLock.LoadAsync(db, id, cancellationToken);
            if (model is null) return TypedResults.NotFound();
            var previousDuration = model.ProjectDuration;
            FinancialModelValidation.Apply(input!, model);
            SavedCashFlow.MarkDurationChanged(model, previousDuration);
            await db.SaveChangesAsync(cancellationToken);
            if (transaction is not null) await transaction.CommitAsync(cancellationToken);
            return TypedResults.Ok(FinancialModelResponseMapping.FromEntity(model));
        }
        catch (DbUpdateConcurrencyException) { return TypedResults.NotFound(); }
        catch (Exception error) when (FinancialModelWriteLock.IsConflict(error)) { return WriteConflict(); }
    }

    private static async Task<IResult> DeleteAsync(
        Guid id, FinancialDbContext db, CancellationToken cancellationToken)
    {
        await using var transaction = db.Database.IsNpgsql() ? await db.Database.BeginTransactionAsync(cancellationToken) : null;
        try
        {
            var model = await FinancialModelWriteLock.LoadAsync(db, id, cancellationToken);
            if (model is null) return TypedResults.NotFound();
            db.FinancialModels.Remove(model);
            await db.SaveChangesAsync(cancellationToken);
            if (transaction is not null) await transaction.CommitAsync(cancellationToken);
            return TypedResults.NoContent();
        }
        catch (DbUpdateConcurrencyException) { return TypedResults.NotFound(); }
        catch (Exception error) when (FinancialModelWriteLock.IsConflict(error)) { return WriteConflict(); }
    }

    private static IResult WriteConflict() => Results.Problem(statusCode: 409, title: "Конкурентное изменение данных.",
        extensions: new Dictionary<string, object?> { ["code"] = "concurrency_conflict" });
}
