using System.Text.Json;
using System.Text.RegularExpressions;

namespace UrbanSketch.Financial.Api.Validation;

internal sealed class CashFlowShareJsonConverter() : ExactNumericJsonConverter(7, 4,
    "Доля должна быть числом с точностью до четырёх знаков после запятой.");

internal static partial class CashFlowRequestJson
{
    public static Task<(T? Value, IResult? Error)> ReadAsync<T>(HttpRequest request, CancellationToken cancellationToken)
        where T : class => ApiRequestJson.ReadAsync<T>(request, cancellationToken, InvalidJson);

    public static IResult Invalid(string field, string message) => ApiRequestJson.Invalid(field, message);

    private static IResult InvalidJson(JsonException error) => error.Path is { } path && PeriodField().IsMatch(path)
        ? Invalid(path[2..], path.EndsWith(".periodNumber", StringComparison.Ordinal)
            ? "Номер периода должен быть целым числом." : "Проверьте тип значения, диапазон и точность доли.")
        : Invalid("body", "Некорректный JSON или состав полей запроса.");

    [GeneratedRegex(@"\A\$\.periods\[[0-9]+\]\.(?:costShare|revenueShare|periodNumber)\z")]
    private static partial Regex PeriodField();
}
