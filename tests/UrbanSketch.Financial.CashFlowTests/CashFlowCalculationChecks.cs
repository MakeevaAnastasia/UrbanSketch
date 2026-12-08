using UrbanSketch.Financial.Api.Calculations;
using static CashFlowTestAssertions;

internal static class CashFlowCalculationChecks
{
    private const decimal MaxMoney = 999999999999999999.99m;
    private static readonly CashFlowCalculationService Calculator = new();

    public static void Run(Action<string, Action> test)
    {
        test("control example, all annual values", () => Sequence(
            new CashFlowPeriodResult[]
            {
                new(1, 90000000m, 0m, -90000000m, -90000000m),
                new(2, 60000000m, 50000000m, -10000000m, -100000000m),
                new(3, 0m, 200000000m, 200000000m, 100000000m)
            }, Calculate(150000000m, 250000000m, [new(1, 60m, 0m), new(2, 40m, 20m), new(3, 0m, 80m)])));

        test("single year takes both totals", () => Equal(new(1, 14.52m, 8.19m, -6.33m, -6.33m),
            Calculate(14.52m, 8.19m, [new(1, 100m, 100m)]).Single()));

        test("100 years are supported with exact cents and all years present", () =>
        {
            var input = Enumerable.Range(1, 100).Select(year => new CashFlowAllocationPeriod(year, 1m, 1m)).ToArray();
            var periods = Calculate(0.99m, 150m, input);
            Sequence(Enumerable.Range(1, 100), periods.Select(period => period.PeriodNumber));
            Equal(0.01m, periods[98].PeriodCosts);
            Equal(0m, periods[99].PeriodCosts);
            Invariants(0.99m, 150m, input, periods);
        });

        foreach (var duration in new[] { -1, 0, 101, int.MaxValue })
            test($"unsupported duration {duration} rejected", () => Issue(Calculator.Calculate(1m, 1m, duration, []),
                "projectDuration", "unsupported_duration"));

        test("four fractional places affect which year receives a cent", () =>
        {
            CashFlowAllocationPeriod[] input = [new(1, 33.33330m, 33.3334m), new(2, 33.3333m, 33.3333m), new(3, 33.3334m, 33.3333m)];
            var periods = Calculate(1m, 1m, input);
            Sequence(new[] { 0.33m, 0.33m, 0.34m }, periods.Select(period => period.PeriodCosts));
            Sequence(new[] { 0.34m, 0.33m, 0.33m }, periods.Select(period => period.PeriodRevenue));
        });

        test("one cent, tied remainders and final zero share", () =>
        {
            var periods = Calculate(0.01m, 0.01m, [new(1, 50m, 0m), new(2, 50m, 50m), new(3, 0m, 50m), new(4, 0m, 0m)]);
            Sequence(new[] { 0.01m, 0m, 0m, 0m }, periods.Select(period => period.PeriodCosts));
            Sequence(new[] { 0m, 0.01m, 0m, 0m }, periods.Select(period => period.PeriodRevenue));
        });

        test("two cents split among equal quotas without overallocating", () => Sequence(new[] { 0.01m, 0.01m, 0m, 0m, 0m },
            Calculate(0.02m, 0m, [new(1, 25m, 100m), new(2, 25m, 0m), new(3, 25m, 0m), new(4, 25m, 0m), new(5, 0m, 0m)])
                .Select(period => period.PeriodCosts)));

        foreach (var (cost, revenue) in new[] { (0m, 5m), (5m, 0m), (0m, 0m), (1.51m, 0.77m) })
            test($"zero or loss case: {cost} costs and {revenue} revenue", () =>
            {
                CashFlowAllocationPeriod[] input = [new(1, 10m, 90m), new(2, 90m, 10m)];
                Invariants(cost, revenue, input, Calculate(cost, revenue, input));
            });

        test("money range boundaries and signed cumulative values", () =>
        {
            CashFlowAllocationPeriod[] input = [new(1, 100m, 0m), new(2, 0m, 100m)];
            var periods = Calculate(MaxMoney, MaxMoney, input);
            Equal(-MaxMoney, periods[0].CumulativeCashFlow);
            Equal(MaxMoney, periods[1].NetCashFlow);
            Equal(MaxMoney, Calculate(0m, MaxMoney, input)[1].CumulativeCashFlow);
            Equal(-MaxMoney, Calculate(MaxMoney, 0m, input)[1].CumulativeCashFlow);
            Invariants(MaxMoney, MaxMoney, input, periods);
        });

        test("full monetary range multiplied by four-place fractions still uses exact cents", () =>
        {
            CashFlowAllocationPeriod[] input = [new(1, 99.9999m, 0.0001m), new(2, 0.0001m, 99.9999m)];
            var periods = Calculate(MaxMoney, MaxMoney, input);
            Equal(999998999999999999.99m, periods[0].PeriodCosts);
            Equal(1000000000000.00m, periods[1].PeriodCosts);
            Invariants(MaxMoney, MaxMoney, input, periods);
        });

        test("permuting periods leaves rows and tie-break identical", () =>
        {
            CashFlowAllocationPeriod[] input = [new(1, 25m, 0m), new(2, 25m, 50m), new(3, 25m, 50m), new(4, 25m, 0m)];
            Sequence(Calculate(0.01m, 1.01m, input), Calculate(0.01m, 1.01m, [input[2], input[0], input[3], input[1]]));
        });

        test("missing required shares are reported separately", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 1, [new(1, null, null)]);
            Issue(result, "periods[0].costShare", "required");
            Issue(result, "periods[0].revenueShare", "required");
        });

        test("out-of-range shares are rejected, including decimal extremes", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 2, [new(1, -0.0001m, 100.0001m), new(2, decimal.MaxValue, 0m)]);
            Issue(result, "periods[0].costShare", "shareRange");
            Issue(result, "periods[0].revenueShare", "shareRange");
            Issue(result, "periods[1].costShare", "shareRange");
        });

        test("sub-four-place excess is rejected before summing shares", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 2, [new(1, 99.99999m, 0.00001m), new(2, 0.00001m, 99.99999m)]);
            Issue(result, "periods[0].costShare", "shareScale");
            Issue(result, "periods[0].revenueShare", "shareScale");
        });

        foreach (var costShare in new[] { 99.9999m, 100.0001m })
            test($"cost and revenue totals independently reject sums near 100 ({costShare})", () =>
            {
                var result = Calculator.Calculate(1m, 1m, 2, [new(1, 50m, 50m), new(2, costShare - 50m, costShare - 50m)]);
                Issue(result, "costShareSum", "shareSum");
                Issue(result, "revenueShareSum", "shareSum");
            });

        test("separate sum checks keep the valid column free of errors", () =>
        {
            var result = Calculator.Calculate(1m, 1m, 2, [new(1, 50m, 50m), new(2, 49.9999m, 50m)]);
            Issue(result, "costShareSum", "shareSum");
            Check(result.Errors.All(issue => issue.Field != "revenueShareSum"));
        });

        test("period count and gaps are validated independently", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 3, [new(1, 100m, 100m), new(3, 0m, 0m)]);
            Issue(result, "periods", "periodCount");
            Issue(result, "periods", "missingPeriods");
        });

        test("duplicate period is rejected even with the right count and sums", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 2, [new(1, 100m, 100m), new(1, 0m, 0m)]);
            Issue(result, "periods[1].periodNumber", "duplicatePeriod");
            Issue(result, "periods", "missingPeriods");
        });

        test("periods below 1 or above the duration fail", () =>
        {
            var result = Calculator.Calculate(0m, 0m, 2, [new(0, 100m, 0m), new(3, 0m, 100m)]);
            Issue(result, "periods[0].periodNumber", "periodOutOfRange");
            Issue(result, "periods[1].periodNumber", "periodOutOfRange");
        });

        test("oversized period array fails without allocating a proportional result", () => Issue(
            Calculator.Calculate(1m, 1m, 100, Enumerable.Repeat(new CashFlowAllocationPeriod(1, 1m, 1m), 101).ToArray()),
            "periods", "periodCount"));

        foreach (var invalid in new decimal?[] { null, -0.01m, 0.001m, MaxMoney + 0.01m, decimal.MaxValue, decimal.MinValue })
            test($"invalid money total {invalid?.ToString() ?? "null"} fails without a result", () =>
            {
                var result = Calculator.Calculate(invalid, invalid, 1, [new(1, 100m, 100m)]);
                Issue(result, "totalCosts", invalid.HasValue ? "invalidTotal" : "required");
                Issue(result, "totalRevenue", invalid.HasValue ? "invalidTotal" : "required");
            });

        test("1,000 generated allocations reconcile and stay within integer-cent quota bounds", () =>
        {
            var random = new Random(4104);
            for (var index = 0; index < 1000; index++)
            {
                var duration = random.Next(1, 101);
                var costShares = Shares(random, duration);
                var revenueShares = Shares(random, duration);
                var input = Enumerable.Range(0, duration).Select(year =>
                    new CashFlowAllocationPeriod(year + 1, costShares[year], revenueShares[year])).ToArray();
                var totalCosts = index % 4 == 0 ? MaxMoney : RandomMoney(random);
                var totalRevenue = index % 4 == 1 ? 0.01m : RandomMoney(random);
                var periods = Calculate(totalCosts, totalRevenue, input);
                Invariants(totalCosts, totalRevenue, input, periods);
                Sequence(periods, Calculate(totalCosts, totalRevenue, input.Reverse().ToArray()));
            }
        });
    }

    private static decimal RandomMoney(Random random) => random.NextInt64(1_000_000_000_000_000_000L) + random.Next(100) / 100m;

    private static decimal[] Shares(Random random, int duration)
    {
        var cuts = Enumerable.Range(0, duration - 1).Select(_ => random.Next(1_000_001)).Append(0).Append(1_000_000)
            .Order().ToArray();
        return cuts.Zip(cuts.Skip(1), (left, right) => (right - left) / 10_000m).ToArray();
    }

    private static IReadOnlyList<CashFlowPeriodResult> Calculate(decimal costs, decimal revenue, CashFlowAllocationPeriod[] input)
    {
        var result = Calculator.Calculate(costs, revenue, input.Length, input);
        Check(result.IsSuccessful, string.Join(", ", result.Errors));
        return result.Periods;
    }

    private static void Issue(CashFlowCalculationResult result, string field, string code)
    {
        Check(!result.IsSuccessful && result.Periods.Count == 0);
        Check(result.Errors.Any(issue => issue.Field == field && issue.Code == code), $"Missing {field}: {code}.");
    }

    private static void Invariants(decimal costs, decimal revenue, CashFlowAllocationPeriod[] input,
        IReadOnlyList<CashFlowPeriodResult> periods)
    {
        Equal(costs, periods.Sum(period => period.PeriodCosts));
        Equal(revenue, periods.Sum(period => period.PeriodRevenue));
        Equal(revenue - costs, periods.Sum(period => period.NetCashFlow));
        Equal(revenue - costs, periods[^1].CumulativeCashFlow);
        decimal cumulative = 0m;
        foreach (var (allocation, period) in input.OrderBy(period => period.PeriodNumber).Zip(periods))
        {
            Equal(allocation.PeriodNumber, period.PeriodNumber);
            Equal(period.PeriodRevenue - period.PeriodCosts, period.NetCashFlow);
            cumulative += period.NetCashFlow;
            Equal(cumulative, period.CumulativeCashFlow);
            CheckPeriodAmount(costs, allocation.CostShare!.Value, period.PeriodCosts);
            CheckPeriodAmount(revenue, allocation.RevenueShare!.Value, period.PeriodRevenue);
        }
    }

    private static void CheckPeriodAmount(decimal total, decimal share, decimal actual)
    {
        Check(actual is >= 0m and <= MaxMoney && decimal.Round(actual, 2) == actual);
        var exactQuotaCents = total * share;
        Check(actual * 100m == decimal.Floor(exactQuotaCents) || actual * 100m == decimal.Ceiling(exactQuotaCents));
    }
}
