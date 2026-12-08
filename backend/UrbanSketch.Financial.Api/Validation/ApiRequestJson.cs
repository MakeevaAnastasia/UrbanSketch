using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.Features;

namespace UrbanSketch.Financial.Api.Validation;

internal static class ApiRequestJson
{
    private const int MaxBodyBytes = 64 * 1024;
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        AllowDuplicateProperties = false,
        NumberHandling = JsonNumberHandling.Strict
    };

    public static async Task<(T? Value, IResult? Error)> ReadAsync<T>(HttpRequest request, CancellationToken cancellationToken,
        Func<JsonException, IResult>? invalidJson = null) where T : class
    {
        if (request.ContentLength > MaxBodyBytes)
            return (null, TooLarge());
        if (!request.HasJsonContentType())
            return (null, Invalid("body", "Требуется Content-Type: application/json."));

        var bodyLimit = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (bodyLimit is { IsReadOnly: false } && (bodyLimit.MaxRequestBodySize is null or > MaxBodyBytes))
            bodyLimit.MaxRequestBodySize = MaxBodyBytes;

        try
        {
            var value = await request.ReadFromJsonAsync<T>(Options, cancellationToken);
            return value is null ? (null, Invalid("body", "Требуется объект JSON.")) : (value, null);
        }
        catch (BadHttpRequestException error) when (error.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            return (null, TooLarge());
        }
        catch (JsonException error)
        {
            return (null, invalidJson?.Invoke(error) ?? Invalid("body", "Некорректный JSON или состав полей запроса."));
        }
        catch (BadHttpRequestException)
        {
            return (null, Invalid("body", "Не удалось прочитать тело JSON-запроса."));
        }
        catch (InvalidOperationException error) when (error.InnerException is ArgumentException)
        {
            return (null, Invalid("body", "Некорректная кодировка JSON-запроса."));
        }
    }

    public static IResult Invalid(string field, string message) => Results.ValidationProblem(
        new Dictionary<string, string[]> { [field] = [message] });

    private static IResult TooLarge() => Results.Problem(statusCode: 413, title: "Тело запроса превышает 64 КиБ.",
        extensions: new Dictionary<string, object?> { ["code"] = "body_too_large" });
}
