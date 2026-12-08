using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using UrbanSketch.Financial.Api.Calculations;
using UrbanSketch.Financial.Api.Data;

namespace UrbanSketch.Financial.Api.Endpoints;

public static class FinancialCalculationsEndpoints
{
    public static IEndpointRouteBuilder MapFinancialCalculationsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/financial-models/{id:guid}/calculate",CalculateAsync);
        endpoints.MapGet("/api/financial-models/{id:guid}/calculation",GetAsync);
        return endpoints;
    }
    private static IResult Json(CalculationResponse response,int code=200) => Results.Json(response,SavedCalculation.JsonOptions,statusCode:code);

    private static async Task<IResult> GetAsync(Guid id,FinancialDbContext db,CancellationToken ct)
    {
        var model=await db.FinancialModels.AsNoTracking().Include(x=>x.ConceptVariant).SingleOrDefaultAsync(x=>x.Id==id,ct);
        return model==null ? Results.NotFound() : Json(SavedCalculation.Read(model));
    }

    private static async Task<IResult> CalculateAsync(Guid id,HttpRequest request,FinancialDbContext db,FinancialCalculationService calculator,CancellationToken ct)
    {
        // There are no client-supplied calculation parameters, including chunked request bodies.
        if(request.ContentLength is >0 || request.Headers.ContainsKey("Transfer-Encoding"))
            return Results.ValidationProblem(new Dictionary<string,string[]> { ["body"]=["Расчёт принимает только сохранённые параметры; тело запроса не допускается."] });
        IDbContextTransaction? transaction=null;
        try
        {
            transaction=await db.Database.BeginTransactionAsync(ct);
            var model=await FinancialModelWriteLock.LoadAsync(db,id,ct);
            if(model==null) return Results.NotFound();
            var result=calculator.Calculate(model,model.ConceptVariant);
            if(result.Status==CalculationStatus.Incomplete) return Json(new("incomplete",false,result));
            if(result.Status==CalculationStatus.Failed || !result.CanPersistToCurrentSchema) return Json(new("error",false,result),422);
            model.TotalCosts=result.TotalCosts;model.TotalRevenue=result.TotalRevenue;model.Profit=result.Profit;
            model.Roi=result.Roi;model.SalesProfitability=result.SalesProfitability;
            model.CalculationInputHash=CalculationFingerprint.Compute(model,model.ConceptVariant);
            model.CalculationSnapshot=JsonSerializer.Serialize(result,SavedCalculation.JsonOptions);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Json(new("current",true,result));
        }
        catch(Exception ex) when(FinancialModelWriteLock.IsConflict(ex))
        { return Results.Problem(statusCode:409,title:"Конкурентное изменение данных. Повторите расчёт."); }
        finally { if(transaction!=null) await transaction.DisposeAsync(); }
    }
}
