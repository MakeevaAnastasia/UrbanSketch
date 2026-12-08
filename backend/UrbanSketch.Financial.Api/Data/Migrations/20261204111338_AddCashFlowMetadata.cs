using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace UrbanSketch.Financial.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddCashFlowMetadata : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "cash_flow_allocation_revision",
                table: "financial_models",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "cash_flow_calculation_hash",
                table: "financial_models",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "cash_flow_configured_duration",
                table: "financial_models",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "cash_flow_requires_reconfiguration",
                table: "financial_models",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "cash_flow_allocation_revision",
                table: "financial_models");

            migrationBuilder.DropColumn(
                name: "cash_flow_calculation_hash",
                table: "financial_models");

            migrationBuilder.DropColumn(
                name: "cash_flow_configured_duration",
                table: "financial_models");

            migrationBuilder.DropColumn(
                name: "cash_flow_requires_reconfiguration",
                table: "financial_models");
        }
    }
}
