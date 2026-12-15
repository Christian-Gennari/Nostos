using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddRuelleTombstones : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "RuelleTombstones",
                columns: table => new
                {
                    OwnerKey = table.Column<string>(type: "TEXT", maxLength: 200, nullable: false),
                    EntityKind = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                    EntityId = table.Column<Guid>(type: "TEXT", nullable: false),
                    BookId = table.Column<Guid>(type: "TEXT", nullable: true),
                    Label = table.Column<string>(type: "TEXT", maxLength: 512, nullable: true),
                    DeletedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RuelleTombstones", x => new { x.OwnerKey, x.EntityKind, x.EntityId });
                });

            migrationBuilder.CreateIndex(
                name: "IX_RuelleTombstones_OwnerKey_DeletedAtUtc",
                table: "RuelleTombstones",
                columns: new[] { "OwnerKey", "DeletedAtUtc" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "RuelleTombstones");
        }
    }
}
