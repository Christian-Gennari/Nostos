using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddProgressPreJumpPlace : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Progress_PreJumpLocation",
                table: "Books",
                type: "TEXT",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "Progress_PreJumpPercent",
                table: "Books",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "Progress_PreJumpRecordedAt",
                table: "Books",
                type: "TEXT",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "Progress_PreJumpLocation",
                table: "Books");

            migrationBuilder.DropColumn(
                name: "Progress_PreJumpPercent",
                table: "Books");

            migrationBuilder.DropColumn(
                name: "Progress_PreJumpRecordedAt",
                table: "Books");
        }
    }
}
