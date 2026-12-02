using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Nostos.Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddBookSyncAlignments : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "BookSyncAlignments",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    TextBookId = table.Column<Guid>(type: "TEXT", nullable: false),
                    AudioBookId = table.Column<Guid>(type: "TEXT", nullable: false),
                    TextRevision = table.Column<string>(type: "TEXT", maxLength: 512, nullable: false),
                    AudioRevision = table.Column<string>(type: "TEXT", maxLength: 128, nullable: false),
                    GeneratorVersion = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Status = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    TotalChunks = table.Column<int>(type: "INTEGER", nullable: false),
                    CompletedChunks = table.Column<int>(type: "INTEGER", nullable: false),
                    CueCount = table.Column<int>(type: "INTEGER", nullable: false),
                    CoverageRatio = table.Column<double>(type: "REAL", nullable: false),
                    PriorityAudioSeconds = table.Column<double>(type: "REAL", nullable: true),
                    PrioritySpineIndex = table.Column<int>(type: "INTEGER", nullable: true),
                    ArtifactETag = table.Column<string>(type: "TEXT", maxLength: 128, nullable: true),
                    ErrorCode = table.Column<string>(type: "TEXT", maxLength: 100, nullable: true),
                    ErrorMessage = table.Column<string>(type: "TEXT", maxLength: 500, nullable: true),
                    Attempts = table.Column<int>(type: "INTEGER", nullable: false),
                    CreatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    UpdatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    CompletedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BookSyncAlignments", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BookSyncAlignments_Books_AudioBookId",
                        column: x => x.AudioBookId,
                        principalTable: "Books",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_BookSyncAlignments_Books_TextBookId",
                        column: x => x.TextBookId,
                        principalTable: "Books",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BookSyncAlignments_AudioBookId",
                table: "BookSyncAlignments",
                column: "AudioBookId");

            migrationBuilder.CreateIndex(
                name: "IX_BookSyncAlignments_Pair",
                table: "BookSyncAlignments",
                columns: new[] { "TextBookId", "AudioBookId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BookSyncAlignments_Status_UpdatedAt",
                table: "BookSyncAlignments",
                columns: new[] { "Status", "UpdatedAtUtc" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "BookSyncAlignments");
        }
    }
}
