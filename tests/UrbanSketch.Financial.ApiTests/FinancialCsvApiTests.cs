using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UrbanSketch.Financial.Api.Data;
using UrbanSketch.Financial.Api.Models;
using static FinancialCsvTests;

internal static class FinancialCsvApiTests
{
    private static readonly string ModelPath = $"/api/financial-models/{ModelId:D}";
    private static readonly string ExportPath = ModelPath + "/export.csv";

    internal static async Task RunAsync(Func<string, Func<Task>, Task> test, string connection, bool postgres)
    {
        var reads = new ExportReads();
        FinancialDbContext Context(bool observe = false)
        {
            var options = new DbContextOptionsBuilder<FinancialDbContext>();
            if (observe)
                options.AddInterceptors(reads);
            return postgres ? new FinancialDbContext(options.UseNpgsql(connection).Options)
                : new SqliteTestContext(options.UseSqlite(connection).Options);
        }

        var fixture = Model();
        var projectId = fixture.ConceptVariant.Project.Id;
        await using (var seed = Context())
        {
            seed.FinancialModels.Add(fixture);
            await seed.SaveChangesAsync();
        }

        try
        {
            await using var host = await ApiTestHost.StartAsync(connection, contextFactory: () => Context(true));
            var client = host.Client;

            async Task<JsonElement> Send(HttpMethod method, string path, object? body = null)
            {
                using var request = new HttpRequestMessage(method, path);
                if (body is not null)
                    request.Content = JsonContent.Create(body);
                using var response = await client.SendAsync(request);
                Check(response.StatusCode == HttpStatusCode.OK, $"{method} {path}: {(int)response.StatusCode}");
                return await response.Content.ReadFromJsonAsync<JsonElement>();
            }

            Task<JsonElement> Calculate() => Send(HttpMethod.Post, ModelPath + "/calculate");
            var flowsPath = ModelPath + "/cash-flows";
            async Task<Guid> Allocate(Guid? revision)
            {
                var response = await Send(HttpMethod.Put, flowsPath, new
                {
                    expectedAllocationRevision = revision,
                    expectedDurationYears = 3,
                    periods = new[]
                    {
                        new { periodNumber = 1, costShare = 60, revenueShare = 0 },
                        new { periodNumber = 2, costShare = 40, revenueShare = 20 },
                        new { periodNumber = 3, costShare = 0, revenueShare = 80 }
                    }
                });
                return response.GetProperty("allocationRevision").GetGuid();
            }

            async Task<string[][]> Download()
            {
                using var response = await client.GetAsync(ExportPath);
                Check(response.StatusCode == HttpStatusCode.OK, $"Export returned {(int)response.StatusCode}");
                var type = response.Content.Headers.ContentType;
                Check(type?.MediaType == "text/csv" && type.CharSet == "utf-8", "Incorrect content type");
                var disposition = response.Content.Headers.ContentDisposition;
                var fileName = $"urbansketch-{ModelId:D}.csv";
                Check(disposition?.DispositionType == "attachment" && disposition.FileNameStar == fileName
                      && disposition.FileName?.Trim('"') == fileName, "Unsafe or unexpected filename");
                Check(response.Headers.CacheControl?.NoStore == true, "Missing no-store");
                var bytes = await response.Content.ReadAsByteArrayAsync();
                Check(bytes.AsSpan().StartsWith(new byte[] { 0xEF, 0xBB, 0xBF }), "Missing BOM");
                return Parse(bytes);
            }

            async Task ExpectProblem(HttpStatusCode status, string code, string path = "")
            {
                using var response = await client.GetAsync(path.Length == 0 ? ExportPath : path);
                Check(response.StatusCode == status && response.Content.Headers.ContentType?.MediaType == "application/problem+json",
                    $"Expected {(int)status} ProblemDetails");
                Check(response.Headers.CacheControl?.NoStore == true && response.Content.Headers.ContentDisposition is null,
                    "Problem response has wrong headers");
                var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
                Check(problem.GetProperty("code").GetString() == code && problem.GetProperty("status").GetInt32() == (int)status,
                    "Wrong machine-readable problem");
            }

            async Task Update(Action<FinancialModel> change)
            {
                await using var db = Context();
                var model = await db.FinancialModels.Include(x => x.ConceptVariant).SingleAsync(x => x.Id == ModelId);
                change(model);
                await db.SaveChangesAsync();
            }

            async Task SetDuration(int years)
            {
                await Send(HttpMethod.Put, ModelPath, new
                {
                    residentialConstructionCost = fixture.ResidentialConstructionCost,
                    commercialConstructionCost = fixture.CommercialConstructionCost,
                    parkingCost = fixture.ParkingCost,
                    residentialSalePrice = fixture.ResidentialSalePrice,
                    commercialSalePrice = fixture.CommercialSalePrice,
                    parkingSalePrice = fixture.ParkingSalePrice,
                    landCost = fixture.LandCost,
                    additionalCosts = fixture.AdditionalCosts,
                    projectDuration = years
                });
            }

            async Task ExpectFlowState(string expected)
            {
                var rows = await Download();
                Check(Value(rows, "cash_flow_state") == expected && rows.Length == 32, $"Expected no annual results ({expected})");
            }

            await test("CSV HTTP responds 404 for an absent model or malformed route UUID", async () =>
            {
                await ExpectProblem(HttpStatusCode.NotFound, "model_not_found", $"/api/financial-models/{Guid.NewGuid():D}/export.csv");
                using var unmatched = await client.GetAsync("/api/financial-models/invalid/export.csv");
                Check(unmatched.StatusCode == HttpStatusCode.NotFound, "Invalid UUID accepted");
            });
            await test("CSV HTTP requires a saved primary calculation", () =>
                ExpectProblem(HttpStatusCode.Conflict, "calculation_not_calculated"));

            await Calculate();
            await test("CSV HTTP includes main result when no allocation exists", () => ExpectFlowState("not_configured"));
            var revision = await Allocate(null);
            await test("CSV HTTP distinguishes saved allocation without annual results", () => ExpectFlowState("not_calculated"));
            await Send(HttpMethod.Post, flowsPath + "/calculate", new { expectedAllocationRevision = revision });

            await test("CSV HTTP matches all control cells, saved API results and yearly cash flows", async () =>
            {
                var csv = await Download();
                CompareControl(csv);
                var result = (await Send(HttpMethod.Get, ModelPath + "/calculation")).GetProperty("result");
                foreach (var (csvCode, key) in new[]
                         {
                             ("total_costs", "totalCosts"), ("total_revenue", "totalRevenue"),
                             ("profit", "profit"), ("roi", "roi"), ("sales_profitability", "salesProfitability")
                         })
                    Check(DecimalValue(csv, csvCode) == result.GetProperty(key).GetDecimal(), csvCode);
                var flows = await Send(HttpMethod.Get, flowsPath);
                foreach (var period in flows.GetProperty("result").GetProperty("periods").EnumerateArray())
                {
                    var year = period.GetProperty("periodNumber").GetInt32().ToString(System.Globalization.CultureInfo.InvariantCulture);
                    foreach (var (code, key) in new[]
                             {
                                 ("period_costs", "periodCosts"), ("period_revenue", "periodRevenue"),
                                 ("net_cash_flow", "netCashFlow"), ("cumulative_cash_flow", "cumulativeCashFlow")
                             })
                        Check(DecimalValue(csv, code, year) == period.GetProperty(key).GetDecimal(), code + year);
                }
            });
            await test("CSV HTTP reads one SQL statement and leaves rows, snapshots, hashes and revisions untouched", async () =>
            {
                var before = await Snapshot(Context());
                var start = reads.Count;
                await Download();
                Check(reads.Count - start == 1, "Export used multiple database reads");
                var after = await Snapshot(Context());
                Check(before.SequenceEqual(after), "Export changed database rows");
            });
            await test("CSV HTTP uses the model UUID for the header even when user text requires protection", async () =>
            {
                await Update(model => model.ConceptVariant.Name = "\t＝Тест; \"🏠\"\r\nстрока");
                var rows = await Download();
                Check(rows.Length == 50 && Value(rows, "concept") == "Текст: \t＝Тест; \"🏠\"\r\nстрока", "CSV escaped text incorrectly");
                await Update(model => model.ConceptVariant.Name = fixture.ConceptVariant.Name);
            });

            if (postgres)
                await test("CSV PostgreSQL reads one snapshot while an independent writer commits changes", async () =>
                {
                    reads.AfterRead = () => Update(model =>
                    {
                        model.ResidentialSalePrice += 1;
                        model.ConceptVariant.Name = "Committed during export";
                        model.CashFlowCalculationHash = null;
                    });
                    var rows = await Download();
                    CompareControl(rows);
                    await ExpectProblem(HttpStatusCode.Conflict, "calculation_stale");
                    await Update(model =>
                    {
                        model.ResidentialSalePrice = fixture.ResidentialSalePrice;
                        model.ConceptVariant.Name = fixture.ConceptVariant.Name;
                    });
                    await Calculate();
                    await Send(HttpMethod.Post, flowsPath + "/calculate", new { expectedAllocationRevision = revision });
                });

            await test("CSV HTTP blocks stale financial parameters, then permits recalculation without stale annual values", async () =>
            {
                await Update(model => model.ResidentialSalePrice += 1);
                await ExpectProblem(HttpStatusCode.Conflict, "calculation_stale");
                await Calculate();
                await ExpectFlowState("stale");
            });
            await test("CSV HTTP blocks stale results after source TEP changes", async () =>
            {
                await Update(model => model.ConceptVariant.ResidentialArea += 1);
                await ExpectProblem(HttpStatusCode.Conflict, "calculation_stale");
                await Calculate();
                await ExpectFlowState("stale");
            });
            await test("CSV HTTP after a duration change exports current primary results and requires reconfiguration", async () =>
            {
                await SetDuration(4);
                await ExpectProblem(HttpStatusCode.Conflict, "calculation_stale");
                await Calculate();
                await ExpectFlowState("reconfiguration_required");
            });
            await test("CSV HTTP permits current primary results for durations above 100 years", async () =>
            {
                await SetDuration(101);
                await Calculate();
                await ExpectFlowState("unsupported_duration");
            });
            await test("CSV HTTP returns a safe 500 for an invalid saved snapshot", async () =>
            {
                await Update(model => model.CalculationSnapshot = "null");
                using var response = await client.GetAsync(ExportPath);
                Check(response.StatusCode == HttpStatusCode.InternalServerError
                    && response.Content.Headers.ContentType?.MediaType == "application/problem+json"
                    && response.Content.Headers.ContentDisposition is null && response.Headers.CacheControl?.NoStore == true,
                    "Expected safe 500 without CSV");
                var body = await response.Content.ReadAsStringAsync();
                Check(!body.Contains("Invalid stored calculation", StringComparison.Ordinal), "Exception leaked");
            });
        }
        finally
        {
            await using var cleanup = Context();
            await cleanup.Projects.Where(project => project.Id == projectId).ExecuteDeleteAsync();
        }
    }

    private static decimal DecimalValue(string[][] rows, string code, string year = "") =>
        decimal.Parse(Value(rows, code, year), System.Globalization.CultureInfo.GetCultureInfo("ru-RU"));

    private static async Task<string[]> Snapshot(FinancialDbContext context)
    {
        await using var db = context;
        await db.Database.OpenConnectionAsync();
        var rows = new List<string>();
        foreach (var table in new[] { "projects", "concept_variants", "financial_models", "cash_flows" })
        {
            await using var command = db.Database.GetDbConnection().CreateCommand();
            command.CommandText = $"SELECT * FROM {table} ORDER BY id";
            await using var reader = await command.ExecuteReaderAsync();
            while (await reader.ReadAsync())
                rows.Add(table + JsonSerializer.Serialize(Enumerable.Range(0, reader.FieldCount).Select(reader.GetValue)));
        }
        return rows.ToArray();
    }

    private sealed class ExportReads : DbCommandInterceptor
    {
        public int Count { get; private set; }
        public Func<Task>? AfterRead { get; set; }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            DbDataReader result, CancellationToken cancellationToken = default)
        {
            Count++;
            var callback = AfterRead;
            AfterRead = null;
            if (callback is not null)
                await callback();
            return result;
        }
    }
}
