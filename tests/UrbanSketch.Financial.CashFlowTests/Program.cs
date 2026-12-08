var total = 0;
var failures = 0;

void Test(string name, Action run)
{
    total++;
    try
    {
        run();
        Console.WriteLine($"PASS {name}");
    }
    catch (Exception exception)
    {
        failures++;
        Console.WriteLine($"FAIL {name}: {exception.Message}");
    }
}

CashFlowCalculationChecks.Run(Test);
SavedCashFlowChecks.Run(Test);
Console.WriteLine($"Cash flow tests: {total}; failures: {failures}");
return failures == 0 ? 0 : 1;

internal static class CashFlowTestAssertions
{
    public static void Check(bool condition, string message = "Assertion failed.")
    {
        if (!condition)
            throw new InvalidOperationException(message);
    }

    public static void Equal<T>(T expected, T actual) =>
        Check(EqualityComparer<T>.Default.Equals(expected, actual), $"Expected {expected}, got {actual}.");

    public static void Sequence<T>(IEnumerable<T> expected, IEnumerable<T> actual) =>
        Check(expected.SequenceEqual(actual), $"Expected [{string.Join(", ", expected)}], got [{string.Join(", ", actual)}].");
}
