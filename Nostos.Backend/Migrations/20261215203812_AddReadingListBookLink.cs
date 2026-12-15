using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddReadingListBookLink : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "AutoLinkSuppressed",
                table: "ReadingListEntries",
                type: "INTEGER",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "LinkedBookId",
                table: "ReadingListEntries",
                type: "TEXT",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ReadingListEntries_LinkedBookId",
                table: "ReadingListEntries",
                column: "LinkedBookId");

            migrationBuilder.AddForeignKey(
                name: "FK_ReadingListEntries_Books_LinkedBookId",
                table: "ReadingListEntries",
                column: "LinkedBookId",
                principalTable: "Books",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_ReadingListEntries_Books_LinkedBookId",
                table: "ReadingListEntries");

            migrationBuilder.DropIndex(
                name: "IX_ReadingListEntries_LinkedBookId",
                table: "ReadingListEntries");

            migrationBuilder.DropColumn(
                name: "AutoLinkSuppressed",
                table: "ReadingListEntries");

            migrationBuilder.DropColumn(
                name: "LinkedBookId",
                table: "ReadingListEntries");
        }
    }
}
