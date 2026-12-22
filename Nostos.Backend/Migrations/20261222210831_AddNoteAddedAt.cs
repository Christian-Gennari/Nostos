using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddNoteAddedAt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Issue #2001. Nullable and not backfilled on purpose: a note
            // without AddedAt is still delivered by its UpdatedAt or CreatedAt
            // until added; new notes record when they entered the library.
            migrationBuilder.AddColumn<DateTime>(
                name: "AddedAt",
                table: "Notes",
                type: "TEXT",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // The column is a sync delivery watermark, not library content;
            // dropping it loses nothing the older schema stored elsewhere.
            migrationBuilder.DropColumn(
                name: "AddedAt",
                table: "Notes");
        }
    }
}
