using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddDiscoverSettings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "DiscoverSettings",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    UseLibrary = table.Column<bool>(type: "INTEGER", nullable: false),
                    UseNotes = table.Column<bool>(type: "INTEGER", nullable: false),
                    IncludeShelves = table.Column<bool>(type: "INTEGER", nullable: false),
                    InstantOnly = table.Column<bool>(type: "INTEGER", nullable: false),
                    IncludeAudio = table.Column<bool>(type: "INTEGER", nullable: false),
                    ExcludedCollectionIdsJson = table.Column<string>(type: "TEXT", maxLength: 8000, nullable: false, defaultValue: "[]"),
                    DismissedKeysJson = table.Column<string>(type: "TEXT", maxLength: 32000, nullable: false, defaultValue: "[]"),
                    UpdatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DiscoverSettings", x => x.Id);
                    table.CheckConstraint("CK_DiscoverSettings_SingletonId", "\"Id\" = 1");
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DiscoverSettings");
        }
    }
}
