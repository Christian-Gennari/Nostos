using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services.Portability;
using Xunit;
using static Nostos.Backend.Tests.Portability.PortableArchiveTestSupport;

namespace Nostos.Backend.Tests.Portability;

/// <summary>
/// Book details live on the work (#1922): the portable archive carries the
/// work's own detail columns as appended optional fields. A current archive
/// round-trips them; an older archive without the keys imports cleanly with
/// them unset and resolves the book's values from its editions.
/// </summary>
public sealed class PortableWorkDetailsTests
{
    private static readonly string[] WorkDetailFields =
        ["subtitle", "description", "categories", "series", "volumeNumber", "firstPublished"];

    [Fact]
    public async Task Portable_round_trip_preserves_the_works_details_and_the_editions_own_values()
    {
        await using var source = await LocalPortableTestLibrary.CreateAsync();
        await SeedAsync(source);
        using var archive = await ExportAsync(source);

        await using var destination = await LocalPortableTestLibrary.CreateAsync();
        var imported = await destination.Portability().ImportAsync(archive);

        imported.IntegrityVerified.Should().BeTrue();
        destination.Db.ChangeTracker.Clear();

        var work = await destination.Db.Works.AsNoTracking().SingleAsync();
        work.Subtitle.Should().Be("Work subtitle");
        work.Description.Should().Be("Work description");
        work.Categories.Should().Be("Work genre");
        work.Series.Should().Be("Work saga");
        work.VolumeNumber.Should().Be("4");
        work.FirstPublished.Should().Be("1880");

        var book = await destination.Db.Books.AsNoTracking().SingleAsync();
        var dto = book.ToDto(editions: [book]);
        dto.Subtitle.Should().Be("Work subtitle");
        dto.Description.Should().Be("Work description");
        dto.Categories.Should().Be("Work genre");
        dto.Series.Should().Be("Work saga");
        dto.VolumeNumber.Should().Be("4");
        dto.FirstPublished.Should().Be("1880");
        dto.EditionDescription.Should().Be("Edition description");
        dto.EditionSubtitle.Should().Be("Edition subtitle");
    }

    [Fact]
    public async Task An_older_archive_without_work_detail_fields_imports_and_resolves_them_from_the_edition()
    {
        await using var source = await LocalPortableTestLibrary.CreateAsync();
        await SeedAsync(source);
        using var exported = await ExportAsync(source);
        exported.Position = 0;

        var entries = await ReadEntriesAsync(exported);
        MutateJsonEntry(entries, PortableArchiveFormat.DataPath, root =>
        {
            foreach (var work in root["works"]!.AsArray())
            {
                var workObject = work!.AsObject();
                foreach (var field in WorkDetailFields)
                    workObject.Remove(field);
            }
        });
        RehashDataDescriptor(entries);
        using var oldArchive = await BuildArchiveAsync(entries);

        await using var destination = await LocalPortableTestLibrary.CreateAsync();
        var imported = await destination.Portability().ImportAsync(oldArchive);

        imported.IntegrityVerified.Should().BeTrue();
        destination.Db.ChangeTracker.Clear();

        var work = await destination.Db.Works.AsNoTracking().SingleAsync();
        (work.Subtitle, work.Description, work.Categories, work.Series, work.VolumeNumber, work.FirstPublished)
            .Should().Be((null, null, null, null, null, null));

        var book = await destination.Db.Books.AsNoTracking().SingleAsync();
        var dto = book.ToDto(editions: [book]);
        dto.Subtitle.Should().Be("Edition subtitle");
        dto.Description.Should().Be("Edition description");
        dto.Categories.Should().Be("Edition categories");
        dto.Series.Should().Be("Edition saga");
        dto.VolumeNumber.Should().Be("2");
        dto.FirstPublished.Should().BeNull("an edition's published date is not the first publication");
        dto.EditionDescription.Should().BeNull();
        dto.EditionSubtitle.Should().BeNull();
        dto.EditionTitle.Should().BeNull();
    }

    private static async Task SeedAsync(LocalPortableTestLibrary library)
    {
        var work = new WorkModel
        {
            Id = Guid.NewGuid(),
            Title = "Portable Book",
            Author = "Portable Author",
            NormalizedTitle = "PORTABLE BOOK",
            NormalizedAuthor = "PORTABLE AUTHOR",
            CreatedAt = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc),
            Subtitle = "Work subtitle",
            Description = "Work description",
            Categories = "Work genre",
            Series = "Work saga",
            VolumeNumber = "4",
            FirstPublished = "1880",
        };
        var book = new EBookModel
        {
            Id = Guid.NewGuid(),
            WorkId = work.Id,
            Work = work,
            Title = "Portable Book",
            Author = "Portable Author",
            Status = Nostos.Shared.Enums.BookStatus.Ready,
            CreatedAt = new DateTime(2026, 1, 2, 0, 0, 0, DateTimeKind.Utc),
            Metadata = new BookMetadata
            {
                Subtitle = "Edition subtitle",
                Description = "Edition description",
                Categories = "Edition categories",
                Series = "Edition saga",
                VolumeNumber = "2",
                PublishedDate = "1965",
            },
        };
        library.Db.Works.Add(work);
        library.Db.Books.Add(book);
        await library.Db.SaveChangesAsync();
    }

    private static async Task<MemoryStream> ExportAsync(LocalPortableTestLibrary library)
    {
        var archive = new MemoryStream();
        await library.Portability().ExportAsync(archive);
        archive.Position = 0;
        return archive;
    }
}
