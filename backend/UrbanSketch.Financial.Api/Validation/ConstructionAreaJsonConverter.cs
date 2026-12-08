namespace UrbanSketch.Financial.Api.Validation;

internal sealed class ConstructionAreaJsonConverter() : ExactNumericJsonConverter(18, 2,
    "Площадь должна быть точным числом numeric(18,2).");
