using System.Data.Common;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Models;

internal static class FinancialComparisonApiTests
{
    private const string Models = "/api/financial-models";
    private const string CompareRoute = Models + "/compare";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static async Task RunAsync(Func<string, Func<Task>, Task> test, string connection, bool postgres = false)
    {
        var commands = new ReadCommands();
        FinancialDbContext Context()
        {
            var options = new DbContextOptionsBuilder<FinancialDbContext>().AddInterceptors(commands);
            return postgres ? new FinancialDbContext(options.UseNpgsql(connection).Options)
                : new SqliteTestContext(options.UseSqlite(connection).Options);
        }

        var project = new Project { Name = "Comparison fixture" };
        var otherProject = new Project { Name = "Unrelated comparison fixture" };
        var variants = Enumerable.Range(1, 21).Select(index => new ConceptVariant
        {
            Project = project, Name = $"Variant {index}", ResidentialArea = index == 2 ? 1200m : 1000m,
            CommercialArea = index == 2 ? 240m : 200m, ParkingSpaces = index == 2 ? 24 : 20,
            ConstructionResidentialArea = index == 21 ? null : index == 2 ? 1200m : 1000m,
            ConstructionCommercialArea = index == 2 ? 240m : 200m
        }).ToArray();
        var separate = new ConceptVariant { Project = otherProject, Name = "Separate variant" };
        await using (var db = Context())
        {
            db.ConceptVariants.AddRange(variants);
            db.ConceptVariants.Add(separate);
            await db.SaveChangesAsync();
        }

        try
        {
            await using var host = await ApiTestHost.StartAsync(connection, contextFactory: Context);
            var client = host.Client;

            async Task<Guid> Create(ConceptVariant concept, decimal land = 14000000m, decimal additional = 10000000m, bool zero = false)
            {
                var parameters = Parameters(land, additional, zero).TrimEnd();
                var body = parameters[..^1] + $",\"conceptVariantId\":\"{concept.Id}\"}}";
                return (await Send(client, HttpMethod.Post, Models, body, 201)).GetProperty("id").GetGuid();
            }
            Task<JsonElement> Calculate(Guid id) => Send(client, HttpMethod.Post, $"{Models}/{id}/calculate");
            Task<JsonElement> Compare(string criterion, params Guid[] ids) => Send(client, HttpMethod.Post, CompareRoute,
                Request(project.Id, ids, criterion));

            var a = await Create(variants[0]);
            var b = await Create(variants[1], 16800000m, 12000000m);
            var firstCalculation = await Calculate(a);
            var secondCalculation = await Calculate(b);

            await test("HTTP control fixture uses the real calculator and preserves the exact comparison contract", async () =>
            {
                var response = await Compare("profit", a, b);
                Check(response.GetProperty("projectId").GetGuid() == project.Id);
                Check(Keys(response).SequenceEqual(new[] { "bestValue", "comparableCount", "criterion", "direction", "items", "projectId", "state", "winnerModelIds" }));
                Ready(response, 120000000m, 2, b);
                var items = response.GetProperty("items");
                Check(items.GetArrayLength() == 2);
                Check(items[0].GetProperty("conceptId").GetGuid() == variants[0].Id);
                Check(items[0].GetProperty("conceptName").GetString() == variants[0].Name);
                Check(Keys(items[0]).SequenceEqual(new[] { "calculationState", "conceptId", "conceptName", "metrics", "modelId" }));
                Check(Keys(items[0].GetProperty("metrics")).SequenceEqual(new[] { "profit", "roi", "salesProfitability", "totalCosts", "totalRevenue" }));
                AssertMetrics(items[0], a, firstCalculation, 150000000m, 250000000m, 100000000m);
                AssertMetrics(items[1], b, secondCalculation, 180000000m, 300000000m, 120000000m);
            });

            foreach (var (criterion, direction, best, winners) in new[]
            {
                ("totalCosts", "minimize", 150000000m, new[] { a }),
                ("totalRevenue", "maximize", 300000000m, new[] { b }),
                ("profit", "maximize", 120000000m, new[] { b }),
                ("roi", "maximize", 66.6667m, new[] { b, a }),
                ("salesProfitability", "maximize", 40m, new[] { b, a })
            })
                await test($"HTTP uses {direction} for {criterion} and preserves ties in request order", async () =>
                {
                    var comparison = await Compare(criterion, b, a);
                    Check(comparison.GetProperty("criterion").GetString() == criterion);
                    Check(comparison.GetProperty("direction").GetString() == direction);
                    Check(comparison.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("modelId").GetGuid())
                        .SequenceEqual(new[] { b, a }));
                    Ready(comparison, best, 2, winners);
                });

            await test("HTTP compares 20 arbitrary concepts including results that are unavailable", async () =>
            {
                var ids = new List<Guid> { a, b };
                foreach (var variant in variants.Skip(2).Take(18)) ids.Add(await Create(variant));
                var response = await Compare("totalRevenue", ids.ToArray());
                Check(response.GetProperty("items").GetArrayLength() == 20);
                Check(response.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("modelId").GetGuid()).SequenceEqual(ids));
                Ready(response, 300000000m, 2, b);
            });

            await test("HTTP rejects invalid counts, repeated IDs and empty UUIDs", async () =>
            {
                foreach (var ids in new[] { Array.Empty<Guid>(), new[] { a }, Enumerable.Range(0, 21).Select(_ => Guid.NewGuid()).ToArray(),
                    new[] { a, a }, new[] { a, Guid.Empty } })
                    await Invalid(client, Request(project.Id, ids, "profit"), "modelIds");
                await Invalid(client, Request(Guid.Empty, [a, b], "profit"), "projectId");
            });

            await test("HTTP rejects malformed JSON, unknown properties, duplicate fields and invalid UUID types", async () =>
            {
                var valid = Request(project.Id, [a, b], "profit");
                foreach (var invalid in new[] { "{", "[]", "null", "{}", valid.Replace("profit\"}", "profit\",\"extra\":true}"),
                    valid.Replace("profit\"}", "profit\",\"criterion\":\"roi\"}"), valid.Replace(a.ToString(), "bad-uuid"),
                    valid.Replace(project.Id.ToString(), "bad-uuid"), valid.Replace("\"projectId\"", "\"ProjectId\""),
                    valid.Replace("\"profit\"", "3") })
                    await Invalid(client, invalid, "body");
            });

            await test("HTTP recognizes only the exact five criterion keys", async () =>
            {
                foreach (var criterion in new string?[] { null, "", "ROI", "0", "combined" })
                    await Invalid(client, Request(project.Id, [a, b], criterion), "criterion");
            });

            await test("HTTP body is limited to 64 KiB with declared or streamed lengths", async () =>
            {
                var input = Request(project.Id, [a, b], "profit") + new string(' ', 64 * 1024);
                foreach (var chunked in new[] { false, true })
                {
                    var error = await Send(client, HttpMethod.Post, CompareRoute, input, 413, chunked);
                    Check(error.GetProperty("code").GetString() == "body_too_large");
                }
            });

            await test("HTTP 404 means missing project or at least one requested model", async () =>
            {
                await Send(client, HttpMethod.Post, CompareRoute, Request(Guid.NewGuid(), [a, b], "profit"), 404);
                await Send(client, HttpMethod.Post, CompareRoute, Request(project.Id, [a, Guid.NewGuid()], "profit"), 404);
                await Send(client, HttpMethod.Post, CompareRoute, Request(project.Id, [Guid.NewGuid(), Guid.NewGuid()], "profit"), 404);
            });

            await test("HTTP rejects multiple models of one concept and cross-project selections", async () =>
            {
                var anotherModel = await Create(variants[0]);
                var otherModel = await Create(separate);
                await Invalid(client, Request(project.Id, [a, anotherModel], "profit"), "modelIds");
                await Invalid(client, Request(project.Id, [a, otherModel], "profit"), "modelIds");
                await Invalid(client, Request(otherProject.Id, [a, b], "profit"), "modelIds");
            });

            await test("missing inputs and unsaved primary calculations yield no metrics and no solo winner", async () =>
            {
                var unknown = await Create(variants[^1]);
                var uncalculated = await Create(variants[2]);
                Check((await Calculate(unknown)).GetProperty("state").GetString() == "incomplete");
                var comparison = await Compare("profit", a, unknown, uncalculated);
                Insufficient(comparison, 1);
                State(comparison.GetProperty("items")[1], "not_calculated", JsonValueKind.Null);
                State(comparison.GetProperty("items")[2], "not_calculated", JsonValueKind.Null);
                Insufficient(await Compare("profit", unknown, uncalculated), 0);
            });

            await test("current null ROI excludes only that criterion and zero sums remain comparable", async () =>
            {
                var zero = await Create(variants[2], 0m, 0m, true);
                await Calculate(zero);
                var comparison = await Compare("roi", a, zero);
                Insufficient(comparison, 1);
                var item = comparison.GetProperty("items")[1];
                State(item, "current", JsonValueKind.Object);
                Check(item.GetProperty("metrics").GetProperty("roi").ValueKind == JsonValueKind.Null);
                Check(item.GetProperty("metrics").GetProperty("salesProfitability").ValueKind == JsonValueKind.Null);
                Ready(await Compare("totalCosts", a, zero), 0m, 2, zero);
            });

            await test("model edit hides stale values and recalculating restores comparison", async () =>
            {
                var changed = await Create(variants[2]);
                await Calculate(changed);
                await Send(client, HttpMethod.Put, $"{Models}/{changed}", Parameters(10000000m, 10000000m, false));
                var stale = await Compare("profit", changed, a);
                Insufficient(stale, 1);
                State(stale.GetProperty("items")[0], "stale", JsonValueKind.Null);
                await Calculate(changed);
                Ready(await Compare("profit", changed, a), 104000000m, 2, changed);
            });

            await test("source TEP update excludes an obsolete snapshot until primary recalculation", async () =>
            {
                var changed = await Create(variants[3]);
                await Calculate(changed);
                await using var db = Context();
                var source = await db.ConceptVariants.SingleAsync(item => item.Id == variants[3].Id);
                source.ResidentialArea += 100m;
                await db.SaveChangesAsync();
                var stale = await Compare("totalRevenue", a, changed);
                Insufficient(stale, 1);
                State(stale.GetProperty("items")[1], "stale", JsonValueKind.Null);
                await Calculate(changed);
                Ready(await Compare("totalRevenue", a, changed), 270000000m, 2, changed);
            });

            await test("comparison reads one statement and leaves rows, snapshots, fingerprints and annual allocations untouched", async () =>
            {
                await using (var db = Context())
                {
                    db.CashFlows.Add(new CashFlow { FinancialModelId = a, PeriodNumber = 1, CostShare = 100m, RevenueShare = 100m });
                    await db.SaveChangesAsync();
                }
                var before = await Snapshot(Context, project.Id);
                string[] observed;
                commands.Start();
                try { await Compare("profit", a, b); }
                finally { observed = commands.Stop(); }
                Check(observed.Length == 1, "Expected one SQL statement for comparison.");
                var statement = observed.Single();
                Check(statement.StartsWith("SELECT", StringComparison.OrdinalIgnoreCase));
                Check(statement.Contains("financial_models") && statement.Contains("concept_variants") && statement.Contains("projects"));
                Check(before == await Snapshot(Context, project.Id));
            });

            if (postgres)
                await test("PostgreSQL comparison sees one committed view during concurrent model and TEP writes", async () =>
                {
                    await using var db = Context();
                    var models = await db.FinancialModels.Include(model => model.ConceptVariant)
                        .Where(model => model.Id == a || model.Id == b).ToDictionaryAsync(model => model.Id);
                    var before = await Compare("profit", a, b);
                    await using var writer = await db.Database.BeginTransactionAsync();
                    models[a].LandCost += 100m;
                    models[b].ConceptVariant.ResidentialArea += 100m;
                    await db.SaveChangesAsync();
                    var concurrent = await Compare("profit", a, b).WaitAsync(TimeSpan.FromSeconds(5));
                    Check(JsonElement.DeepEquals(before, concurrent));
                    await writer.CommitAsync();
                    var after = await Compare("profit", a, b);
                    Insufficient(after, 0);
                    foreach (var item in after.GetProperty("items").EnumerateArray()) State(item, "stale", JsonValueKind.Null);
                });
        }
        finally
        {
            await using var db = Context();
            var owned = await db.Projects.Where(item => item.Id == project.Id || item.Id == otherProject.Id).ToArrayAsync();
            db.Projects.RemoveRange(owned);
            await db.SaveChangesAsync();
        }
    }

    private static string Parameters(decimal land, decimal additional, bool zero) => FormattableString.Invariant($$"""
        {"residentialConstructionCost":{{(zero ? 0 : 100000)}},"commercialConstructionCost":{{(zero ? 0 : 80000)}},"parkingCost":{{(zero ? 0 : 500000)}},
        "residentialSalePrice":{{(zero ? 0 : 200000)}},"commercialSalePrice":{{(zero ? 0 : 150000)}},"parkingSalePrice":{{(zero ? 0 : 1000000)}},
        "landCost":{{land}},"additionalCosts":{{additional}},"projectDuration":3}
        """);

    private static string Request(Guid projectId, Guid[] modelIds, string? criterion) =>
        JsonSerializer.Serialize(new { projectId, modelIds, criterion }, JsonOptions);

    private static async Task<JsonElement> Send(HttpClient client, HttpMethod method, string path, string? body = null, int status = 200,
        bool chunked = false)
    {
        using var request = new HttpRequestMessage(method, path);
        if (body is not null) request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        if (chunked) request.Headers.TransferEncodingChunked = true;
        using var reply = await client.SendAsync(request);
        Check((int)reply.StatusCode == status, $"{method} expected {status}, received {(int)reply.StatusCode}.");
        if (status != 404)
            Check(reply.Content.Headers.ContentType?.MediaType == (status >= 400 ? "application/problem+json" : "application/json"));
        var content = await reply.Content.ReadAsStringAsync();
        if (content.Length == 0) return default;
        using var parsed = JsonDocument.Parse(content);
        return parsed.RootElement.Clone();
    }

    private static async Task Invalid(HttpClient client, string body, string field)
    {
        var response = await Send(client, HttpMethod.Post, CompareRoute, body, 400);
        Check(response.GetProperty("errors").TryGetProperty(field, out _), $"Expected validation response for {field}.");
    }

    private static string[] Keys(JsonElement value) => value.EnumerateObject().Select(property => property.Name)
        .Order(StringComparer.Ordinal).ToArray();

    private static void AssertMetrics(JsonElement item, Guid id, JsonElement calculation, decimal costs, decimal revenue, decimal profit)
    {
        State(item, "current", JsonValueKind.Object);
        Check(item.GetProperty("modelId").GetGuid() == id);
        var metrics = item.GetProperty("metrics");
        Check(metrics.GetProperty("totalCosts").GetDecimal() == costs && metrics.GetProperty("totalRevenue").GetDecimal() == revenue
            && metrics.GetProperty("profit").GetDecimal() == profit && metrics.GetProperty("roi").GetDecimal() == 66.6667m
            && metrics.GetProperty("salesProfitability").GetDecimal() == 40m);
        foreach (var key in Keys(metrics)) Check(JsonElement.DeepEquals(metrics.GetProperty(key), calculation.GetProperty("result").GetProperty(key)));
    }

    private static void State(JsonElement item, string state, JsonValueKind metrics) =>
        Check(item.GetProperty("calculationState").GetString() == state && item.GetProperty("metrics").ValueKind == metrics);

    private static void Ready(JsonElement comparison, decimal best, int count, params Guid[] winners)
    {
        Check(comparison.GetProperty("state").GetString() == "ready" && comparison.GetProperty("comparableCount").GetInt32() == count
            && comparison.GetProperty("bestValue").GetDecimal() == best);
        Check(comparison.GetProperty("winnerModelIds").EnumerateArray().Select(value => value.GetGuid()).SequenceEqual(winners));
    }

    private static void Insufficient(JsonElement comparison, int count) => Check(
        comparison.GetProperty("state").GetString() == "insufficient_comparable_data"
        && comparison.GetProperty("comparableCount").GetInt32() == count && comparison.GetProperty("bestValue").ValueKind == JsonValueKind.Null
        && comparison.GetProperty("winnerModelIds").GetArrayLength() == 0);

    private static async Task<string> Snapshot(Func<FinancialDbContext> context, Guid projectId)
    {
        await using var db = context();
        var project = await db.Projects.AsNoTracking().SingleAsync(item => item.Id == projectId);
        var concepts = await db.ConceptVariants.AsNoTracking().Where(item => item.ProjectId == projectId).OrderBy(item => item.Id).ToArrayAsync();
        var models = await db.FinancialModels.AsNoTracking().Where(item => item.ConceptVariant.ProjectId == projectId).OrderBy(item => item.Id).ToArrayAsync();
        var flows = await db.CashFlows.AsNoTracking().Where(item => item.FinancialModel.ConceptVariant.ProjectId == projectId)
            .OrderBy(item => item.Id).ToArrayAsync();
        return JsonSerializer.Serialize(new { project, concepts, models, flows });
    }

    private static void Check(bool condition, string message = "Comparison API assertion failed.")
    {
        if (!condition) throw new TestFailure(message);
    }

    private sealed class ReadCommands : DbCommandInterceptor
    {
        private List<string>? statements;

        public void Start() => statements = [];
        public string[] Stop()
        {
            var collected = statements!.ToArray();
            statements = null;
            return collected;
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            statements?.Add(command.CommandText.TrimStart());
            return new(result);
        }
    }
}
