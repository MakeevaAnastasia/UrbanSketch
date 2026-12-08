using Microsoft.EntityFrameworkCore;
using Npgsql;
using UrbanSketch.Financial.Api.Models;

namespace UrbanSketch.Financial.Api.Data;

internal static class FinancialModelWriteLock
{
    // The caller owns the transaction. Acquire the concept lock before the model lock on PostgreSQL.
    public static async Task<FinancialModel?> LoadAsync(FinancialDbContext db, Guid id, CancellationToken cancellationToken)
    {
        if (!db.Database.IsNpgsql())
            return await db.FinancialModels.Include(model => model.ConceptVariant)
                .SingleOrDefaultAsync(model => model.Id == id, cancellationToken);

        var conceptId = await db.FinancialModels.AsNoTracking().Where(model => model.Id == id)
            .Select(model => (Guid?)model.ConceptVariantId).SingleOrDefaultAsync(cancellationToken);
        if (conceptId is null)
            return null;

        var concept = await db.ConceptVariants.FromSqlInterpolated(
            $"SELECT * FROM concept_variants WHERE id={conceptId.Value} FOR UPDATE NOWAIT").SingleOrDefaultAsync(cancellationToken);
        if (concept is null)
            return null;

        var model = await db.FinancialModels.FromSqlInterpolated(
            $"SELECT * FROM financial_models WHERE id={id} FOR UPDATE NOWAIT").SingleOrDefaultAsync(cancellationToken);
        if (model is null)
            return null;
        if (model.ConceptVariantId != concept.Id)
            throw new ConceptChangedException();

        model.ConceptVariant = concept;
        return model;
    }

    public static bool IsConflict(Exception error)
    {
        // EF Core or the execution strategy can wrap PostgreSQL failures.
        for (Exception? issue = error; issue is not null; issue = issue.InnerException)
            if (issue is ConceptChangedException or PostgresException
                { SqlState: PostgresErrorCodes.LockNotAvailable or PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected })
                return true;

        return false;
    }

    private sealed class ConceptChangedException : Exception;
}
