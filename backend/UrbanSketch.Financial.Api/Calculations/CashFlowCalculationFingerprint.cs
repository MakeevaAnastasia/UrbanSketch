using System.Security.Cryptography;
using System.Text;

namespace UrbanSketch.Financial.Api.Calculations;

public static class CashFlowCalculationFingerprint
{
    public const string AlgorithmVersion = "cash-flow-v1-largest-remainder";

    public static string Compute(string financialCalculationHash, decimal totalCosts, decimal totalRevenue,
        int projectDuration, Guid allocationRevision, IEnumerable<CashFlowAllocationPeriod> periods,
        string algorithmVersion = AlgorithmVersion)
    {
        var header = FormattableString.Invariant(
            $"{algorithmVersion}|{financialCalculationHash}|{totalCosts:G29}|{totalRevenue:G29}|{projectDuration}|{allocationRevision:D}");
        var rows = periods.OrderBy(period => period.PeriodNumber).Select(period => FormattableString.Invariant(
            $"{period.PeriodNumber}:{period.CostShare:G29}:{period.RevenueShare:G29}"));
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(header + "|" + string.Join("|", rows))));
    }
}
