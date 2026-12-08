using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Models;

internal static class CashFlowApiTests
{
    private const string Models = "/api/financial-models";
    private const string Standard = """
        [{"periodNumber":1,"costShare":60,"revenueShare":0},{"periodNumber":2,"costShare":40,"revenueShare":20},{"periodNumber":3,"costShare":0,"revenueShare":80}]
        """;
    private const string TwoYears = """
        [{"periodNumber":1,"costShare":60,"revenueShare":0},{"periodNumber":2,"costShare":40,"revenueShare":100}]
        """;

    public static async Task RunAsync(Func<string, Func<Task>, Task> test, string connection, bool postgres = false)
    {
        var failAfterSave = new FailAfterSave();
        FinancialDbContext Context()
        {
            var options = new DbContextOptionsBuilder<FinancialDbContext>().AddInterceptors(failAfterSave);
            return postgres ? new FinancialDbContext(options.UseNpgsql(connection).Options)
                : new SqliteTestContext(options.UseSqlite(connection).Options);
        }

        var project = new Project { Name = "Cash flow API fixture" };
        var concept = new ConceptVariant { Project = project, Name = "Cash flow API concept", ResidentialArea = 1000m,
            CommercialArea = 200m, ConstructionResidentialArea = 1000m, ConstructionCommercialArea = 200m, ParkingSpaces = 20 };
        await using (var db = Context())
        {
            db.ConceptVariants.Add(concept);
            await db.SaveChangesAsync();
        }

        try
        {
            await using var host = await ApiTestHost.StartAsync(connection, contextFactory: Context);
            var client = host.Client;
            string Parameters(int duration, decimal land = 14000000m) => FormattableString.Invariant($$"""
                "residentialConstructionCost":100000,"commercialConstructionCost":80000,"parkingCost":500000,
                "residentialSalePrice":200000,"commercialSalePrice":150000,"parkingSalePrice":1000000,
                "landCost":{{land}},"additionalCosts":10000000,"projectDuration":{{duration}}
                """);
            async Task<Guid> Create(int duration = 3) => (await Send(client, HttpMethod.Post, Models,
                $$"""{"conceptVariantId":"{{concept.Id}}",{{Parameters(duration)}}}""", 201)).GetProperty("id").GetGuid();
            Task<JsonElement> Update(Guid model, int duration, decimal land = 14000000m, int status = 200) =>
                Send(client, HttpMethod.Put, Model(model), "{" + Parameters(duration, land) + "}", status);
            Task<JsonElement> Get(Guid model) => Send(client, HttpMethod.Get, Flows(model));
            Task<JsonElement> Save(Guid model, Guid? revision = null, string periods = Standard, int duration = 3,
                bool confirm = false, int status = 200) => Send(client, HttpMethod.Put, Flows(model),
                    Allocation(revision, periods, duration, confirm), status);
            Task<JsonElement> Calculate(Guid model, Guid revision, int status = 200) =>
                Send(client, HttpMethod.Post, Flows(model) + "/calculate", RevisionBody(revision), status);
            Task<JsonElement> CalculateFinancial(Guid model, int status = 200) =>
                Send(client, HttpMethod.Post, Model(model) + "/calculate", status: status);

            async Task<(Guid Model, Guid Revision)> Configured(bool calculated = false)
            {
                var model = await Create();
                var revision = Revision(await Save(model));
                if (calculated)
                {
                    await CalculateFinancial(model);
                    await Calculate(model, revision);
                }

                return (model, revision);
            }

            await test("cash flow GET leaves an unconfigured model untouched and returns explicit absence", async () =>
            {
                var model = await Create();
                await using var before = Context();
                var original = await before.FinancialModels.AsNoTracking().SingleAsync(item => item.Id == model);
                var response = await Get(model);
                State(response, "not_configured", "not_calculated", "not_calculated");
                Check(response.GetProperty("modelId").GetGuid() == model && response.GetProperty("maxPeriods").GetInt32() == 100);
                Check(response.GetProperty("periods").GetArrayLength() == 0 && response.GetProperty("allocationRevision").ValueKind == JsonValueKind.Null);
                await using var after = Context();
                var stored = await after.FinancialModels.AsNoTracking().SingleAsync(item => item.Id == model);
                Check(!await after.CashFlows.AnyAsync(row => row.FinancialModelId == model));
                Check(stored.CashFlowAllocationRevision == original.CashFlowAllocationRevision && stored.CalculationInputHash == original.CalculationInputHash);
                Check(stored.CashFlowCalculationHash == original.CashFlowCalculationHash && stored.CashFlowConfiguredDuration == original.CashFlowConfiguredDuration);
                Check(stored.CashFlowRequiresReconfiguration == original.CashFlowRequiresReconfiguration && stored.CalculationSnapshot == original.CalculationSnapshot);
            });

            await test("all cash flow operations return 404 for an absent model", async () =>
            {
                var missing = Guid.NewGuid();
                await Send(client, HttpMethod.Get, Flows(missing), status: 404);
                await Save(missing, status: 404);
                await Calculate(missing, Guid.NewGuid(), 404);
            });

            await test("first allocation is persisted with a new revision and reopened before financial calculation", async () =>
            {
                var model = await Create();
                var saved = await Save(model);
                State(saved, "configured", "not_calculated", "not_calculated");
                Check(Revision(saved) != Guid.Empty && saved.GetProperty("configuredDuration").GetInt32() == 3);
                Check(JsonElement.DeepEquals(saved, await Get(model)));
            });

            await test("full HTTP control example and deterministic reopening", async () =>
            {
                var model = await Create();
                var financial = (await CalculateFinancial(model)).GetProperty("result");
                Check(financial.GetProperty("totalCosts").GetDecimal() == 150000000m && financial.GetProperty("totalRevenue").GetDecimal() == 250000000m);
                var revision = Revision(await Save(model));
                var result = await Calculate(model, revision);
                State(result, "configured", "current", "current");
                var years = result.GetProperty("result").GetProperty("periods").EnumerateArray().ToArray();
                var expected = new[] { (90000000m, 0m, -90000000m, -90000000m), (60000000m, 50000000m, -10000000m, -100000000m),
                    (0m, 200000000m, 200000000m, 100000000m) };
                for (var index = 0; index < expected.Length; index++)
                {
                    var year = years[index];
                    Check(year.GetProperty("periodNumber").GetInt32() == index + 1);
                    Check((year.GetProperty("periodCosts").GetDecimal(), year.GetProperty("periodRevenue").GetDecimal(),
                        year.GetProperty("netCashFlow").GetDecimal(), year.GetProperty("cumulativeCashFlow").GetDecimal()) == expected[index]);
                }
                Check(JsonElement.DeepEquals(result, await Get(model)));
                Check(JsonElement.DeepEquals(result, await Calculate(model, revision)));
            });

            await test("fractional shares, exponent and trailing zero tokens preserve their exact values", async () =>
            {
                var model = await Create();
                var fractional = Standard.Replace("60", "6.00001e1").Replace("40", "39.99990000");
                await Save(model, periods: fractional);
                var rows = (await Get(model)).GetProperty("periods");
                Check(rows[0].GetProperty("costShare").GetDecimal() == 60.0001m && rows[1].GetProperty("costShare").GetDecimal() == 39.9999m);
            });

            await test("identical normalized allocation retains revision, row IDs and current result", async () =>
            {
                var (model, revision) = await Configured(true);
                await using var db = Context();
                var rowIds = await db.CashFlows.Where(row => row.FinancialModelId == model).OrderBy(row => row.PeriodNumber).Select(row => row.Id).ToArrayAsync();
                var before = await Get(model);
                using var allocation = JsonDocument.Parse(Standard);
                var reordered = "[" + string.Join(",", allocation.RootElement.EnumerateArray().Reverse().Select(row => row.GetRawText())) + "]";
                var saved = await Save(model, revision, reordered.Replace("60", "60.0000"));
                Check(JsonElement.DeepEquals(before, saved) && Revision(saved) == revision);
                var reopenedIds = await db.CashFlows.Where(row => row.FinancialModelId == model).OrderBy(row => row.PeriodNumber).Select(row => row.Id).ToArrayAsync();
                Check(rowIds.SequenceEqual(reopenedIds));
            });

            foreach (var (name, periods, field) in new[]
            {
                ("wrong cost sum", Standard.Replace("60", "59.9999"), "costShareSum"),
                ("wrong revenue sum", Standard.Replace("80", "80.0001"), "revenueShareSum"),
                ("negative share", Standard.Replace("60", "-60"), "periods[0].costShare"),
                ("share over 100", Standard.Replace("60", "100.0001"), "periods[0].costShare"),
                ("missing share", Standard.Replace("\"costShare\":60,", ""), "periods[0].costShare"),
                ("tiny nonzero excess precision", Standard.Replace("60", "60.000000000000000000000000001"), "periods[0].costShare"),
                ("nonzero exponent underflow", Standard.Replace("60", "1e-1000"), "periods[0].costShare"),
                ("string instead of number", Standard.Replace("60", "\"60\""), "periods[0].costShare"),
                ("duplicate and missing period", Standard.Replace("\"periodNumber\":2", "\"periodNumber\":1"), "periods[1].periodNumber"),
                ("too few periods", TwoYears, "periods"),
                ("out-of-range year", Standard.Replace("\"periodNumber\":3", "\"periodNumber\":4"), "periods[2].periodNumber")
            })
                await test($"{name} yields validation problem without changing configured rows", async () =>
                {
                    var (model, revision) = await Configured(true);
                    var before = await Get(model);
                    var problem = await Save(model, revision, periods, status: 400);
                    Check(problem.GetProperty("errors").TryGetProperty(field, out _), $"Expected error field {field}.");
                    Check(JsonElement.DeepEquals(before, await Get(model)));
                });

            await test("invalid JSON, unknown, duplicate or omitted contract fields are rejected", async () =>
            {
                var model = await Create();
                foreach (var invalid in new[] { "{", "null", "{}", Allocation(null).Replace("\"expectedAllocationRevision\":null,", ""),
                    Allocation(null).Replace("\"periods\":", "\"periods\":null,\"periods\":"),
                    Allocation(null).Replace("\"periods\":", "\"extra\":true,\"periods\":") })
                    await Send(client, HttpMethod.Put, Flows(model), invalid, 400);
                await Send(client, HttpMethod.Post, Flows(model) + "/calculate", "{}", 400);
                State(await Get(model), "not_configured", "not_calculated", "not_calculated");
            });

            await test("64 KiB limit also rejects streamed requests", async () =>
            {
                var model = await Create();
                var oversized = Allocation(null) + new string(' ', 64 * 1024);
                Code(await Send(client, HttpMethod.Put, Flows(model), oversized, 413), "body_too_large");
                Code(await Send(client, HttpMethod.Put, Flows(model), oversized, 413, chunked: true), "body_too_large");
                State(await Get(model), "not_configured", "not_calculated", "not_calculated");
            });

            await test("flow limit is independent of 250-year model CRUD and primary calculation", async () =>
            {
                var model = await Create(250);
                Check((await Update(model, 250)).GetProperty("projectDuration").GetInt32() == 250);
                Check((await CalculateFinancial(model)).GetProperty("state").GetString() == "current");
                State(await Get(model), "unsupported_duration", "current", "not_calculated");
                Code(await Save(model, duration: 250, status: 422), "unsupported_duration");
                Code(await Calculate(model, Guid.NewGuid(), 422), "unsupported_duration");
            });

            await test("POST distinguishes unconfigured allocation, missing primary result and missing effective inputs", async () =>
            {
                var model = await Create();
                Code(await Calculate(model, Guid.NewGuid(), 409), "allocation_not_configured");
                var revision = Revision(await Save(model));
                Code(await Calculate(model, revision, 409), "financial_calculation_required");
                await using var db = Context();
                var source = await db.ConceptVariants.FindAsync(concept.Id) ?? throw new TestFailure("Missing concept.");
                try
                {
                    source.ConstructionCommercialArea = null;
                    await db.SaveChangesAsync();
                    Code(await Calculate(model, revision, 409), "financial_inputs_incomplete");
                    Check((await Get(model)).GetProperty("missingInputs")[0].GetString() == "constructionCommercialArea");
                }
                finally
                {
                    source.ConstructionCommercialArea = 200m;
                    await db.SaveChangesAsync();
                }
            });

            await test("unrepresentable financial basis gives safe 422 and no annual rows are updated", async () =>
            {
                var (model, revision) = await Configured();
                await CalculateFinancial(model);
                await using (var db = Context())
                {
                    var stored = await db.FinancialModels.Include(item => item.ConceptVariant).SingleAsync(item => item.Id == model);
                    var basis = SavedCalculation.Read(stored).Result!;
                    stored.CalculationSnapshot = JsonSerializer.Serialize(basis with { TotalCosts = 0.001m }, SavedCalculation.JsonOptions);
                    await db.SaveChangesAsync();
                }
                var before = await Get(model);
                Code(await Calculate(model, revision, 422), "cash_flow_calculation_failed");
                Check(JsonElement.DeepEquals(before, await Get(model)));
            });

            await test("stale revision and expected duration cannot overwrite a current allocation", async () =>
            {
                var (model, revision) = await Configured(true);
                var before = await Get(model);
                Code(await Save(model, status: 409), "allocation_revision_conflict");
                Code(await Save(model, revision, duration: 4, status: 409), "duration_conflict");
                Code(await Calculate(model, Guid.NewGuid(), 409), "allocation_revision_conflict");
                Check(JsonElement.DeepEquals(before, await Get(model)));
            });

            await test("new shares clear previous sums and produce new matching results after calculation", async () =>
            {
                var (model, revision) = await Configured(true);
                var saved = await Save(model, revision, Standard.Replace("60", "70").Replace("40", "30"));
                var next = Revision(saved);
                Check(next != revision);
                State(saved, "configured", "current", "not_calculated");
                await using var db = Context();
                Check(!await db.CashFlows.AnyAsync(row => row.FinancialModelId == model && (row.PeriodCosts != null || row.PeriodRevenue != null
                    || row.NetCashFlow != null || row.CumulativeCashFlow != null)));
                Check((await Calculate(model, next)).GetProperty("result").GetProperty("periods")[0].GetProperty("periodCosts").GetDecimal() == 105000000m);
            });

            await test("financial edits preserve shares, hide stale results and require a new primary then annual calculation", async () =>
            {
                var (model, revision) = await Configured(true);
                await Update(model, 3, 15000000m);
                var stale = await Get(model);
                State(stale, "configured", "stale", "stale");
                Check(Revision(stale) == revision && stale.GetProperty("periods").GetArrayLength() == 3);
                Code(await Calculate(model, revision, 409), "financial_calculation_stale");
                await CalculateFinancial(model);
                State(await Get(model), "configured", "current", "stale");
                var result = await Calculate(model, revision);
                Check(result.GetProperty("result").GetProperty("periods")[2].GetProperty("cumulativeCashFlow").GetDecimal() == 99000000m);
            });

            await test("source TEP changes hide annual results without rewriting stored hashes or rows", async () =>
            {
                var (model, revision) = await Configured(true);
                await using var db = Context();
                var source = await db.ConceptVariants.FindAsync(concept.Id) ?? throw new TestFailure("Missing concept.");
                try
                {
                    source.ResidentialArea = 1100m;
                    await db.SaveChangesAsync();
                    State(await Get(model), "configured", "stale", "stale");
                    Code(await Calculate(model, revision, 409), "financial_calculation_stale");
                    Check(await db.CashFlows.CountAsync(row => row.FinancialModelId == model && row.NetCashFlow != null) == 3);
                }
                finally
                {
                    source.ResidentialArea = 1000m;
                    await db.SaveChangesAsync();
                }
            });

            await test("duration changes and return to previous duration require explicit confirmation", async () =>
            {
                var (model, revision) = await Configured(true);
                await Update(model, 2);
                var shortened = await Get(model);
                State(shortened, "reconfiguration_required", "stale", "stale");
                Check(shortened.GetProperty("configuredDuration").GetInt32() == 3 && shortened.GetProperty("periods").GetArrayLength() == 3);
                Check(Revision(shortened) != revision);
                Code(await Calculate(model, revision, 409), "allocation_revision_conflict");
                await Update(model, 3);
                var returned = await Get(model);
                State(returned, "reconfiguration_required", "current", "stale");
                Check(Revision(returned) != Revision(shortened));
                Code(await Save(model, Revision(returned), status: 409), "reconfiguration_required");
                Code(await Calculate(model, Revision(returned), 409), "reconfiguration_required");
                var confirmed = await Save(model, Revision(returned), confirm: true);
                State(confirmed, "configured", "current", "not_calculated");
                await Calculate(model, Revision(confirmed));
            });

            await test("confirmed shortening deletes only obsolete years and preserves common row identities", async () =>
            {
                var (model, _) = await Configured(true);
                await using var db = Context();
                var original = await db.CashFlows.Where(row => row.FinancialModelId == model).OrderBy(row => row.PeriodNumber).Select(row => row.Id).ToArrayAsync();
                await Update(model, 2);
                var revision = Revision(await Get(model));
                Code(await Save(model, revision, TwoYears, duration: 2, status: 409), "reconfiguration_required");
                var saved = await Save(model, revision, TwoYears, duration: 2, confirm: true);
                State(saved, "configured", "stale", "not_calculated");
                Check(saved.GetProperty("configuredDuration").GetInt32() == 2);
                Check(original.Take(2).SequenceEqual(await db.CashFlows.Where(row => row.FinancialModelId == model).OrderBy(row => row.PeriodNumber).Select(row => row.Id).ToArrayAsync()));
            });

            await test("legacy rows without revision need explicit confirmation and hide saved amounts", async () =>
            {
                var model = await Create();
                await using var db = Context();
                db.CashFlows.Add(new CashFlow { FinancialModelId = model, PeriodNumber = 1, CostShare = 100m,
                    RevenueShare = 100m, PeriodCosts = 5m });
                await db.SaveChangesAsync();
                var existing = await Get(model);
                State(existing, "reconfiguration_required", "not_calculated", "stale");
                Check(existing.GetProperty("periods").GetArrayLength() == 1);
                Code(await Save(model, status: 409), "reconfiguration_required");
                State(await Save(model, confirm: true), "configured", "not_calculated", "not_calculated");
            });

            await test("oversized legacy allocation is restricted without returning truncated years", async () =>
            {
                var model = await Create(100);
                await using var db = Context();
                db.CashFlows.AddRange(Enumerable.Range(1, 101).Select(period => new CashFlow
                    { FinancialModelId = model, PeriodNumber = period }));
                await db.SaveChangesAsync();
                var existing = await Get(model);
                State(existing, "reconfiguration_required", "not_calculated", "not_calculated");
                Check(existing.GetProperty("periods").GetArrayLength() == 0);
                Check(existing.GetProperty("restrictionCode").GetString() == "legacy_allocation_too_large");
                Code(await Save(model, duration: 100, confirm: true, status: 422), "legacy_allocation_too_large");
                Code(await Calculate(model, Guid.NewGuid(), 422), "legacy_allocation_too_large");
                Check(await db.CashFlows.CountAsync(row => row.FinancialModelId == model) == 101);
            });

            await test("failure after SQL writes rolls back allocation rows, results and metadata", async () =>
            {
                var (model, revision) = await Configured(true);
                var before = await Get(model);
                failAfterSave.FailNext = true;
                var error = await Save(model, revision, Standard.Replace("60", "61").Replace("40", "39"), status: 500);
                Check(error.GetProperty("status").GetInt32() == 500 && !error.GetRawText().Contains(FailAfterSave.Sentinel));
                Check(JsonElement.DeepEquals(before, await Get(model)));
            });

            await test("failure after calculation SQL rolls back all amounts and the annual hash", async () =>
            {
                var (model, revision) = await Configured();
                await CalculateFinancial(model);
                var before = await Get(model);
                failAfterSave.FailNext = true;
                await Calculate(model, revision, 500);
                Check(JsonElement.DeepEquals(before, await Get(model)));
                await Calculate(model, revision);
            });

            await test("model deletion cascades to its cash flow rows", async () =>
            {
                var (model, _) = await Configured(true);
                await Send(client, HttpMethod.Delete, Model(model), status: 204);
                await Send(client, HttpMethod.Get, Flows(model), status: 404);
                await using var db = Context();
                Check(!await db.CashFlows.AnyAsync(row => row.FinancialModelId == model));
            });

            if (postgres)
                await CashFlowPostgresScenarios.RunAsync(test, client, connection, Context, Configured, Get, Update, CalculateFinancial);
        }
        finally
        {
            await using var db = Context();
            var owned = await db.Projects.FindAsync(project.Id);
            if (owned is not null)
            {
                db.Projects.Remove(owned);
                await db.SaveChangesAsync();
            }
        }
    }

    internal static string Model(Guid id) => $"{Models}/{id}";
    internal static string Flows(Guid id) => Model(id) + "/cash-flows";
    internal static string RevisionBody(Guid revision) => $$"""{"expectedAllocationRevision":"{{revision}}"}""";
    internal static string Allocation(Guid? revision, string periods = Standard, int duration = 3, bool confirm = false) =>
        $$"""{"expectedAllocationRevision":{{JsonSerializer.Serialize(revision)}},"expectedDurationYears":{{duration}},"confirmReconfiguration":{{JsonSerializer.Serialize(confirm)}},"periods":{{periods}}}""";

    internal static async Task<JsonElement> Send(HttpClient client, HttpMethod method, string path, string? json = null,
        int status = 200, bool chunked = false)
    {
        using var request = new HttpRequestMessage(method, path);
        if (json is not null) request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        if (chunked) request.Headers.TransferEncodingChunked = true;
        using var response = await client.SendAsync(request);
        Check((int)response.StatusCode == status, $"{method} expected {status}, got {(int)response.StatusCode}.");
        if (status >= 400 && status != 404)
            Check(response.Content.Headers.ContentType?.MediaType == "application/problem+json", "Expected ProblemDetails.");
        var payload = await response.Content.ReadAsStringAsync();
        if (payload.Length == 0) return default;
        using var document = JsonDocument.Parse(payload);
        return document.RootElement.Clone();
    }

    internal static Guid Revision(JsonElement response) => response.GetProperty("allocationRevision").GetGuid();

    internal static void Code(JsonElement response, string code) =>
        Check(response.GetProperty("code").GetString() == code, $"Expected code {code}.");

    private static void State(JsonElement response, string allocation, string financial, string result)
    {
        Check(response.GetProperty("allocationState").GetString() == allocation, $"Expected allocation: {allocation}.");
        Check(response.GetProperty("financialCalculationState").GetString() == financial, $"Expected financial state: {financial}.");
        Check(response.GetProperty("resultState").GetString() == result, $"Expected result: {result}.");
        Check((response.GetProperty("result").ValueKind == JsonValueKind.Object) == (result == "current"));
    }

    internal static void Check(bool condition, string message = "Cash flow API assertion failed.")
    {
        if (!condition) throw new TestFailure(message);
    }

    private sealed class FailAfterSave : SaveChangesInterceptor
    {
        public const string Sentinel = "PRIVATE_CASH_FLOW_PERSISTENCE_SENTINEL";
        public bool FailNext { get; set; }
        public override ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result,
            CancellationToken cancellationToken = default)
        {
            if (FailNext)
            {
                FailNext = false;
                throw new InvalidOperationException(Sentinel);
            }
            return new(result);
        }
    }
}
