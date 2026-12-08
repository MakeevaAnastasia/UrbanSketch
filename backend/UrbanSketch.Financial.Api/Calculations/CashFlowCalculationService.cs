namespace UrbanSketch.Financial.Api.Calculations;

public sealed record CashFlowAllocationPeriod(int PeriodNumber, decimal? CostShare, decimal? RevenueShare);

public sealed record CashFlowPeriodResult(
    int PeriodNumber, decimal PeriodCosts, decimal PeriodRevenue, decimal NetCashFlow, decimal CumulativeCashFlow);

public sealed record CashFlowCalculationResult(
    IReadOnlyList<CashFlowPeriodResult> Periods, IReadOnlyList<CalculationIssue> Errors)
{
    public bool IsSuccessful => Errors.Count == 0;
}

public sealed class CashFlowCalculationService
{
    public const int MaxPeriods = 100;
    private const decimal MaxMoney = 999999999999999999.99m;
    private const decimal ShareUnitsPerPercent = 10_000m;
    private const decimal FullShareUnits = 100m * ShareUnitsPerPercent;

    public CashFlowCalculationResult Calculate(decimal? totalCosts, decimal? totalRevenue, int projectDuration,
        IReadOnlyList<CashFlowAllocationPeriod> periods)
    {
        var errors = new List<CalculationIssue>(ValidateAllocation(projectDuration, periods));
        ValidateTotal(totalCosts, "totalCosts", errors);
        ValidateTotal(totalRevenue, "totalRevenue", errors);
        if (errors.Count != 0)
            return new([], errors.AsReadOnly());

        var ordered = periods.OrderBy(period => period.PeriodNumber).ToArray();
        var costs = Distribute(totalCosts!.Value, ordered.Select(period => period.CostShare!.Value).ToArray());
        var revenue = Distribute(totalRevenue!.Value, ordered.Select(period => period.RevenueShare!.Value).ToArray());
        var results = new List<CashFlowPeriodResult>(ordered.Length);
        decimal cumulative = 0;

        for (var index = 0; index < ordered.Length; index++)
        {
            var net = revenue[index] - costs[index];
            cumulative += net;
            // Each cumulative value is bounded by the two validated totals, even with negative flows.
            results.Add(new(ordered[index].PeriodNumber, costs[index], revenue[index], net, cumulative));
        }

        return new(results.AsReadOnly(), []);
    }

    public static IReadOnlyList<CalculationIssue> ValidateAllocation(int projectDuration,
        IReadOnlyList<CashFlowAllocationPeriod> periods)
    {
        ArgumentNullException.ThrowIfNull(periods);
        if (projectDuration is < 1 or > MaxPeriods)
            return [new("projectDuration", "unsupported_duration", $"Для денежных потоков допустим срок от 1 до {MaxPeriods} лет.")];
        if (periods.Count > MaxPeriods)
            return [new("periods", "periodCount", "Количество периодов должно соответствовать сроку проекта.")];

        var errors = new List<CalculationIssue>();
        if (periods.Count != projectDuration)
            errors.Add(new("periods", "periodCount", "Количество периодов должно соответствовать сроку проекта."));

        var seen = new bool[projectDuration];
        decimal costShareSum = 0, revenueShareSum = 0;
        var costSharesValid = true;
        var revenueSharesValid = true;
        for (var index = 0; index < periods.Count; index++)
        {
            var period = periods[index];
            var field = $"periods[{index}]";
            if (period.PeriodNumber < 1 || period.PeriodNumber > projectDuration)
                errors.Add(new($"{field}.periodNumber", "periodOutOfRange", "Год должен находиться в пределах срока проекта."));
            else if (seen[period.PeriodNumber - 1])
                errors.Add(new($"{field}.periodNumber", "duplicatePeriod", "Номер года повторяется."));
            else
                seen[period.PeriodNumber - 1] = true;

            costSharesValid &= AddShare(period.CostShare, $"{field}.costShare", ref costShareSum, errors);
            revenueSharesValid &= AddShare(period.RevenueShare, $"{field}.revenueShare", ref revenueShareSum, errors);
        }

        if (seen.Contains(false))
            errors.Add(new("periods", "missingPeriods", "Распределение должно включать каждый год с 1 по срок проекта."));
        if (costSharesValid && costShareSum != 100m)
            errors.Add(new("costShareSum", "shareSum", "Сумма долей затрат должна равняться 100%."));
        if (revenueSharesValid && revenueShareSum != 100m)
            errors.Add(new("revenueShareSum", "shareSum", "Сумма долей поступлений должна равняться 100%."));

        return errors.AsReadOnly();
    }

    internal static bool IsStorableMoney(decimal value) => value is >= -MaxMoney and <= MaxMoney
        && decimal.Round(value, 2) == value;

    private static void ValidateTotal(decimal? value, string field, List<CalculationIssue> errors)
    {
        if (!value.HasValue)
            errors.Add(new(field, "required", "Укажите общий денежный итог."));
        else if (value.Value < 0 || !IsStorableMoney(value.Value))
            errors.Add(new(field, "invalidTotal", "Ожидается неотрицательная сумма в диапазоне numeric(20,2) с точностью до копейки."));
    }

    private static bool AddShare(decimal? share, string field, ref decimal sum, List<CalculationIssue> errors)
    {
        if (!share.HasValue)
            errors.Add(new(field, "required", "Укажите долю за год."));
        else if (share.Value is < 0m or > 100m)
            errors.Add(new(field, "shareRange", "Доля должна быть от 0 до 100%."));
        else if (decimal.Round(share.Value, 4) != share.Value)
            errors.Add(new(field, "shareScale", "Допустимо до четырёх знаков после запятой."));
        else
        {
            sum += share.Value;
            return true;
        }

        return false;
    }

    private static decimal[] Distribute(decimal total, decimal[] shares)
    {
        var totalCents = decimal.Truncate(total * 100m);
        var cents = new decimal[shares.Length];
        var remainders = new decimal[shares.Length];
        var remainingCents = totalCents;

        for (var index = 0; index < shares.Length; index++)
        {
            // Integral decimal operands keep this product below 10^26 and exact at the storage limit.
            var units = decimal.Truncate(shares[index] * ShareUnitsPerPercent);
            var numerator = totalCents * units;
            remainders[index] = numerator % FullShareUnits;
            cents[index] = (numerator - remainders[index]) / FullShareUnits;
            remainingCents -= cents[index];
        }

        // The input is sorted by year, and the sum of remainders covers exactly the remaining cents.
        var recipients = Enumerable.Range(0, shares.Length)
            .Where(index => remainders[index] > 0)
            .OrderByDescending(index => remainders[index])
            .ThenBy(index => index)
            .Take((int)remainingCents);
        foreach (var index in recipients)
            cents[index]++;

        return Array.ConvertAll(cents, value => value / 100m);
    }
}
