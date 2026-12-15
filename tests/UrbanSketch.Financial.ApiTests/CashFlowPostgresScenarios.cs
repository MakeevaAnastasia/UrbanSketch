using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using static CashFlowApiTests;

internal static class CashFlowPostgresScenarios
{
    public static async Task RunAsync(Func<string, Func<Task>, Task> test, HttpClient client, string connection,
        Func<FinancialDbContext> context, Func<bool, Task<(Guid Model, Guid Revision)>> configured,
        Func<Guid, Task<JsonElement>> get, Func<Guid, int, decimal, int, Task<JsonElement>> update,
        Func<Guid, int, Task<JsonElement>> calculateFinancial)
    {
        await test("PostgreSQL competing PUT fixture preserves a revision containing 60 and 40", () =>
        {
            var revision = Guid.Parse("60406040-6040-4040-8040-604060406040");
            using var json = JsonDocument.Parse(ChangedAllocation(revision, 61m));
            Check(json.RootElement.GetProperty("expectedAllocationRevision").GetGuid() == revision);
            var periods = json.RootElement.GetProperty("periods");
            Check(periods[0].GetProperty("costShare").GetDecimal() == 61m);
            Check(periods[1].GetProperty("costShare").GetDecimal() == 39m);
            return Task.CompletedTask;
        });

        await test("PostgreSQL competing PUTs for one revision have exactly one winner", async () =>
        {
            var (model, revision) = await configured(true);
            async Task<int> Put(decimal costShare)
            {
                using var content = new StringContent(ChangedAllocation(revision, costShare), Encoding.UTF8, "application/json");
                using var response = await client.PutAsync(Flows(model), content);
                return (int)response.StatusCode;
            }
            var statuses = await Task.WhenAll(Put(61m), Put(62m));
            Check(statuses.Order().SequenceEqual(new[] { 200, 409 }), $"Expected one successful PUT and one conflict, got {string.Join(", ", statuses)}.");
            var saved = await get(model);
            Check(Revision(saved) != revision && saved.GetProperty("result").ValueKind == JsonValueKind.Null);
            Check(saved.GetProperty("periods")[0].GetProperty("costShare").GetDecimal() == (statuses[0] == 200 ? 61m : 62m));
            Check(saved.GetProperty("periods").GetArrayLength() == 3);
        });

        foreach (var lockConcept in new[] { true, false })
            await test($"PostgreSQL {(lockConcept ? "concept/TEP" : "financial model")} lock blocks all writes in the same order", async () =>
            {
                var (model, revision) = await configured(true);
                var before = await get(model);
                await using var db = context();
                var conceptId = await db.FinancialModels.Where(item => item.Id == model).Select(item => item.ConceptVariantId).SingleAsync();
                await using var blocker = new NpgsqlConnection(connection);
                await blocker.OpenAsync();
                await using var transaction = await blocker.BeginTransactionAsync();
                // Use constant table names and parameterize the owned fixture ID.
                await using var command = new NpgsqlCommand(lockConcept
                    ? "SELECT id FROM concept_variants WHERE id=@id FOR UPDATE"
                    : "SELECT id FROM financial_models WHERE id=@id FOR UPDATE", blocker, transaction);
                command.Parameters.AddWithValue("id", lockConcept ? conceptId : model);
                Check(await command.ExecuteScalarAsync() is Guid);

                Code(await Send(client, HttpMethod.Put, Flows(model), Allocation(revision), 409), "concurrency_conflict");
                Code(await Send(client, HttpMethod.Post, Flows(model) + "/calculate", RevisionBody(revision), 409), "concurrency_conflict");
                Code(await update(model, 2, 14000000m, 409), "concurrency_conflict");
                Code(await Send(client, HttpMethod.Delete, Model(model), status: 409), "concurrency_conflict");
                await calculateFinancial(model, 409);
                Check(JsonElement.DeepEquals(before, await get(model)));
                await transaction.RollbackAsync();
                await Send(client, HttpMethod.Post, Flows(model) + "/calculate", RevisionBody(revision));
            });

        await test("PostgreSQL GET sees only committed matching revision, shares and results", async () =>
        {
            var (model, revision) = await configured(true);
            var before = await get(model);
            await using var db = context();
            await using var transaction = await db.Database.BeginTransactionAsync();
            var entity = await db.FinancialModels.Include(item => item.CashFlows).SingleAsync(item => item.Id == model);
            var newRevision = Guid.NewGuid();
            entity.CashFlowAllocationRevision = newRevision;
            entity.CashFlowCalculationHash = null;
            foreach (var row in entity.CashFlows)
            {
                row.CostShare += row.PeriodNumber == 1 ? 1m : row.PeriodNumber == 2 ? -1m : 0m;
                row.PeriodCosts = row.PeriodRevenue = row.NetCashFlow = row.CumulativeCashFlow = null;
            }
            await db.SaveChangesAsync();

            var concurrent = await get(model);
            Check(Revision(concurrent) == revision && JsonElement.DeepEquals(before, concurrent));
            await transaction.CommitAsync();
            var after = await get(model);
            Check(Revision(after) == newRevision && after.GetProperty("periods")[0].GetProperty("costShare").GetDecimal() == 61m);
            Check(after.GetProperty("resultState").GetString() == "not_calculated" && after.GetProperty("result").ValueKind == JsonValueKind.Null);
        });

        await test("PostgreSQL changes TEP in a concurrent transaction and refuses old financial inputs", async () =>
        {
            var (model, revision) = await configured(true);
            await using var db = context();
            var entity = await db.FinancialModels.Include(item => item.ConceptVariant).SingleAsync(item => item.Id == model);
            var concept = entity.ConceptVariant;
            var originalArea = concept.ResidentialArea;
            try
            {
                await using (var transaction = await db.Database.BeginTransactionAsync())
                {
                    concept.ResidentialArea++;
                    await db.SaveChangesAsync();
                    Code(await Send(client, HttpMethod.Post, Flows(model) + "/calculate", RevisionBody(revision), 409), "concurrency_conflict");
                    Check((await get(model)).GetProperty("resultState").GetString() == "current");
                    await transaction.CommitAsync();
                }
                Code(await Send(client, HttpMethod.Post, Flows(model) + "/calculate", RevisionBody(revision), 409), "financial_calculation_stale");
                Check((await get(model)).GetProperty("result").ValueKind == JsonValueKind.Null);
            }
            finally
            {
                concept.ResidentialArea = originalArea;
                await db.SaveChangesAsync();
            }
        });

        await test("PostgreSQL duration update racing with allocation cannot publish old years as current", async () =>
        {
            var (model, revision) = await configured(true);
            using var content = new StringContent(ChangedAllocation(revision, 61m),
                Encoding.UTF8, "application/json");
            var updateBody = """{"residentialConstructionCost":100000,"commercialConstructionCost":80000,"parkingCost":500000,"residentialSalePrice":200000,"commercialSalePrice":150000,"parkingSalePrice":1000000,"landCost":14000000,"additionalCosts":10000000,"projectDuration":2}""";
            using var parameters = new StringContent(updateBody, Encoding.UTF8, "application/json");
            var writes = await Task.WhenAll(client.PutAsync(Flows(model), content), client.PutAsync(Model(model), parameters));
            try
            {
                Check(writes.All(response => (int)response.StatusCode is 200 or 409) && writes.Any(response => response.IsSuccessStatusCode));
                if (!writes[1].IsSuccessStatusCode) await update(model, 2, 14000000m, 200);
                var state = await get(model);
                Check(state.GetProperty("projectDuration").GetInt32() == 2 && state.GetProperty("periods").GetArrayLength() == 3);
                Check(state.GetProperty("allocationState").GetString() == "reconfiguration_required" && state.GetProperty("result").ValueKind == JsonValueKind.Null);
            }
            finally
            {
                foreach (var response in writes) response.Dispose();
            }
        });

        await test("PostgreSQL racing DELETE and annual calculation leave no orphan rows", async () =>
        {
            var (model, revision) = await configured(true);
            using var request = new StringContent(RevisionBody(revision), Encoding.UTF8, "application/json");
            var writes = await Task.WhenAll(client.PostAsync(Flows(model) + "/calculate", request), client.DeleteAsync(Model(model)));
            try
            {
                Check((int)writes[0].StatusCode is 200 or 404 or 409);
                Check((int)writes[1].StatusCode is 204 or 409);
                if (!writes[1].IsSuccessStatusCode) await Send(client, HttpMethod.Delete, Model(model), status: 204);
                await Send(client, HttpMethod.Get, Flows(model), status: 404);
                await using var db = context();
                Check(!await db.CashFlows.AnyAsync(row => row.FinancialModelId == model));
            }
            finally
            {
                foreach (var response in writes) response.Dispose();
            }
        });
    }

    private static string ChangedAllocation(Guid revision, decimal firstCostShare) =>
        Allocation(revision, JsonSerializer.Serialize(new CashFlowAllocationPeriod[]
        {
            new(1, firstCostShare, 0m), new(2, 100m - firstCostShare, 20m), new(3, 0m, 80m)
        }, JsonSerializerOptions.Web));
}
